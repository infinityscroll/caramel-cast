// SPDX-License-Identifier: Apache-2.0
#include "caramel.hpp"
#include <algorithm>
#include <charconv>
#include <chrono>
#include <cmath>
#include <fstream>
#include <iostream>
#include <stdexcept>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#ifndef NOMINMAX
#define NOMINMAX
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

namespace {
using Clock = std::chrono::steady_clock;
using std::string;
static constexpr const char *usage =
    "caramel [options] \"Hello from the CPU.\"\n"
    "  --weights DIRECTORY    Original Caramel-2 Hugging Face files (default weights)\n"
    "  --voice NAME           female, male or a custom cache name (default female)\n"
    "  --create WAV           Make a voice card from 2 to 12 seconds of authorized speech\n"
    "  --name NAME            Display name for the new voice card\n"
    "  --permission           Confirm permission to reuse this voice (required with --create)\n"
    "  --encoder FILE         AudioVAE for creation (default weights/audiovae.safetensors)\n"
    "  --card FILE            Use the voice in a .cast.wav or .take.wav file\n"
    "  --inspect FILE         Check a voice card without loading the model\n"
    "  --voices FILE          Use a separate voices.safetensors file\n"
    "  --tone NAME            normal, thinking, happy, excited, serious or shout\n"
    "  --steps N              2 to 64 (default 7, try 16 for quality)\n"
    "  --seed N               Sampling seed (default 697)\n"
    "  --max-patches N        Limit 160 ms patches (default 4096)\n"
    "  --int8                 Experimental 8-bit weights and activation quantization\n"
    "  --tokens               Print token IDs, including BOS and audio start, then exit\n"
    "  -o FILE                Write mono PCM16 WAV (default speech.wav)\n"
    "  --raw                  Stream mono s16le at 48000 Hz to stdout instead\n"
    "  --help                 Show this message\n";

#ifdef _WIN32
// Use the wide Windows entry point so prompts and paths survive non-UTF-8
// system locales. Redirected output remains UTF-8 or raw binary PCM.
string argument(const wchar_t *value) {
    const int bytes =
        WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value, -1, nullptr, 0, nullptr, nullptr);
    if (bytes <= 0) throw std::invalid_argument("Invalid Unicode argument");
    string utf8(bytes, '\0');
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value, -1, utf8.data(), bytes, nullptr,
                             nullptr))
        throw std::invalid_argument("Could not encode argument");
    utf8.pop_back();
    return utf8;
}
#else
string argument(const char *value) {
    return value;
}
#endif

template <typename T> T number(const string &arg) {
    T value{};
    auto result = std::from_chars(arg.data(), arg.data() + arg.size(), value);
    if (result.ec != std::errc{} || result.ptr != arg.data() + arg.size())
        throw std::invalid_argument("Invalid integer " + arg);
    return value;
}

class Pcm {
    std::ofstream file;
    std::ostream *out;
    uint32_t bytes = 0;
    void header() {
        auto word = [this](uint32_t n) { file.write(reinterpret_cast<char *>(&n), 4); };
        file.write("RIFF", 4);
        word(bytes + 36);
        file.write("WAVEfmt ", 8);
        word(16);
        word(1 | (1u << 16));
        word(caramel::sample_rate);
        word(caramel::sample_rate * 2);
        word(2 | (16u << 16));
        file.write("data", 4);
        word(bytes);
    }

  public:
    explicit Pcm(const string &path) {
        if (path.empty()) {
#ifdef _WIN32
            _setmode(_fileno(stdout), _O_BINARY);
#endif
            out = &std::cout;
        } else {
            file.open(std::filesystem::u8path(path), std::ios::binary);
            if (!file) throw std::runtime_error("Cannot create " + path);
            out = &file;
            header();
        }
    }
    void write(const float *x, size_t count) {
        std::vector<int16_t> pcm(count);
        for (size_t i = 0; i < count; ++i)
            pcm[i] = static_cast<int16_t>(std::lround(std::clamp(x[i], -1.f, 1.f) * 32767.f));
        out->write(reinterpret_cast<const char *>(pcm.data()), count * 2);
        out->flush();
        if (!*out) throw std::runtime_error("Failed writing audio");
        bytes += uint32_t(2 * count);
    }
    void finish() {
        if (file.is_open()) {
            file.seekp(0);
            header();
            file.close();
            if (!file) throw std::runtime_error("Failed finishing WAV");
        }
    }
};

double seconds(Clock::time_point start) {
    return std::chrono::duration<double>(Clock::now() - start).count();
}
} // namespace

#ifdef _WIN32
int wmain(int argc, wchar_t **argv) try {
#else
int main(int argc, char **argv) try {
#endif
    using std::filesystem::u8path;
    caramel::Options opts;
    string text, weights = "weights", voices, output;
    string card, recording, name, encoder;
    bool permission = false, synthesis = false;
    bool tokens = false, raw = false, int8 = false, inspect = false, voice_set = false;
    for (int i = 1; i < argc; ++i) {
        string arg = argument(argv[i]);
        auto value = [&]() -> string {
            if (i + 1 >= argc || !argv[i + 1][0])
                throw std::invalid_argument("Missing value for " + arg);
            return argument(argv[++i]);
        };
        if (arg == "--help" || arg == "-h") {
            std::cout << usage;
            return 0;
        }
        if (arg == "--steps" || arg == "--seed" || arg == "--tone" || arg == "--max-patches")
            synthesis = true;
        if (arg == "--weights")
            weights = value();
        else if (arg == "--create")
            recording = value();
        else if (arg == "--name")
            name = value();
        else if (arg == "--permission")
            permission = true;
        else if (arg == "--encoder")
            encoder = value();
        else if (arg == "--voices")
            voices = value();
        else if (arg == "--voice" || arg == "-v") {
            opts.voice = value();
            voice_set = true;
        } else if (arg == "--card")
            card = value();
        else if (arg == "--inspect") {
            card = value();
            inspect = true;
        } else if (arg == "--steps")
            opts.steps = number<int>(value());
        else if (arg == "--seed")
            opts.seed = number<uint32_t>(value());
        else if (arg == "--tone")
            opts.tone = value();
        else if (arg == "--max-patches")
            opts.max_patches = number<int>(value());
        else if (arg == "--tokens")
            tokens = true;
        else if (arg == "-o" || arg == "--output")
            output = value();
        else if (arg == "--int8")
            int8 = true;
        else if (arg == "--raw")
            raw = true;
        else if (!arg.empty() && arg[0] == '-')
            throw std::invalid_argument("Unknown flag " + arg);
        else if (!text.empty())
            throw std::invalid_argument("Quote your text as one argument");
        else
            text = arg;
    }
    if (!recording.empty()) {
        if (!permission)
            throw std::invalid_argument(
                "Use --permission only if you have permission to create and reuse this voice");
        if (output.empty() || name.empty())
            throw std::invalid_argument(
                "Use --create clip.wav --name River --permission -o river.cast.wav");
        if (!text.empty() || !card.empty() || voice_set || !voices.empty() || tokens || raw || int8 ||
            synthesis)
            throw std::invalid_argument("Use --create separately from synthesis and inspection");
        const auto file = encoder.empty() ? u8path(weights) / "audiovae.safetensors" : u8path(encoder);
        caramel::create_card(u8path(recording), file, name, u8path(output));
        std::cerr << "Created " << output << ". This file contains a reusable voice.\n";
        return 0;
    }
    if (!name.empty() || !encoder.empty() || permission)
        throw std::invalid_argument("--name, --permission and --encoder require --create");
    if (!card.empty()) {
        if (voice_set || !voices.empty()) throw std::invalid_argument("Choose --card or --voice");
        opts.card = std::make_shared<caramel::VoiceCard>(caramel::read_card(u8path(card)));
        if (inspect) {
            std::cout << opts.card->name << " (" << (opts.card->recording ? "recording" : "design")
                      << ", " << opts.card->latents.size() / 256 * 0.16 << " s)\n";
            return 0;
        }
    }
    if (text.empty()) {
        std::cerr << usage;
        return 1;
    }
    if (tokens) {
        auto ids = caramel::encode(u8path(weights), text);
        for (size_t i = 0; i < ids.size(); ++i) std::cout << (i ? ", " : "[") << ids[i];
        std::cout << "]\n";
        return 0;
    }
    if (raw && !output.empty()) throw std::invalid_argument("Choose either -o or --raw");
    if (!raw && output.empty()) output = "speech.wav";
    if (!raw && std::filesystem::exists(u8path(output)))
        throw std::invalid_argument("Output exists. Choose a new file with -o.");
    if (opts.voice == "female" || opts.voice == "male") opts.voice = "caramel-2-" + opts.voice;
    auto load = Clock::now();
    caramel::Model model(u8path(weights), u8path(voices), int8);
    std::cerr << "Loaded in " << seconds(load) << " s\n";
    std::unique_ptr<Pcm> audio;
    size_t total = 0;
    auto start = Clock::now();
    bool done = model.speak(text, opts, [&](const float *p, size_t count) {
        if (!total) {
            std::cerr << "First audio in " << seconds(start) * 1000 << " ms\n";
            audio = std::make_unique<Pcm>(output);
        }
        audio->write(p, count);
        total += count;
        return true;
    });
    if (!audio) throw std::runtime_error("No audio returned");
    audio->finish();
    double elapsed = seconds(start), duration = double(total) / caramel::sample_rate;
    std::cerr << duration << " s of audio in " << elapsed << " s (RTF " << elapsed / duration << ")\n";
    if (!done) std::cerr << "Stopped at patch limit\n";
    return done ? 0 : 2;
} catch (const std::exception &e) {
    std::cerr << "caramel: " << e.what() << "\n";
    return 1;
}
