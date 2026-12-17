// SPDX-License-Identifier: Apache-2.0
// Port of the Caramel-2 single-take pipeline by Cloudy (see NOTICE).
#include "caramel.hpp"
#include "card.hpp"
#include "noise.hpp"
#include "vocoder.hpp"
#include <map>

namespace caramel {
namespace {
const string flow = "feat_decoder.estimator.";
const std::map<string, string> tones = {
    {"normal", ""},
    {"thinking", "thoughtful and warm, speaking clearly with little pauses"},
    {"happy", "warm, smiling, cheerful tone"},
    {"excited", "joyful, warm and animated, speaking clearly at an easy pace"},
    {"serious", "serious, lower pitched, slow and restrained"},
    {"shout", "shouting loudly, projecting the voice over a long distance"}};

struct Step {
    Matrix embedding;
    float delta;
    float guidance;
};

Matrix time_embedding(const Weights &w, const string &network, float time) {
    Matrix x(1, 1024);
    const float decay = -std::log(10000.f) / 511;
    for (int j = 0; j < 512; ++j) {
        float angle = 1000.f * time * std::exp(j * decay);
        x[0][j] = bf_round(std::sin(angle));
        x[0][j + 512] = bf_round(std::cos(angle));
    }
    x = linear(w, flow + network + ".linear_1", x, 1024);
    silu(x);
    return linear(w, flow + network + ".linear_2", x, 1024);
}

std::vector<Step> schedule(const Weights &w, int steps) {
    require(steps >= 2 && steps <= 64, "Use 2 to 64 steps");
    const auto dt0 = time_embedding(w, "delta_time_mlp", 0);
    const int skip = std::max(1, (steps + 1) / 25);
    static constexpr double pi = 3.14159265358979323846;
    auto at = [steps](int i) {
        float t = float(steps - i) / steps;
        return t + ((std::cos(float(pi / 2) * t) - 1.f) + t);
    };
    std::vector<Step> table;
    for (int j = skip; j < steps; ++j) {
        auto emb = time_embedding(w, "time_mlp", at(j));
        emb += dt0;
        double u = double(j - skip) / std::max(1, steps - skip - 1);
        float weight = float(1.25 + .55 * (1 - std::cos(pi * u)) / 2);
        table.push_back({std::move(emb), at(j) - at(j + 1), weight});
    }
    return table;
}

struct Conversation {
    CacheList base, residual;
    Matrix language, detail;
    int cap;
    Conversation(const Weights &voices, const Options &opts, int tokens) {
        const auto &name = opts.voice;
        int ref_len;
        if (opts.card) {
            validate_latents(opts.card->latents);
            ref_len = int(opts.card->latents.size() / 256) + 2;
        } else {
            const auto &first = voices[name + ".bk"];
            require(first.shape.size() == 5, "Invalid reference cache");
            ref_len = first.shape.at(3);
        }
        int prefix = ref_len + tokens;
        cap = std::min({4096, 6 * (tokens - 1) + 10, 8192 - prefix - 1});
        require(cap > 0, "The prompt exceeds the model context");
        for (int i = 0; i < 14; ++i) {
            if (opts.card) {
                base.emplace_back(prefix + cap);
                if (i < 4) residual.emplace_back(prefix + cap);
                continue;
            }
            base.emplace_back(voices, name + ".b", 14, i, prefix + cap);
            if (i < 4) {
                residual.emplace_back(voices, name + ".r", 4, i, prefix + cap);
                require(residual.back().position == ref_len, "Inconsistent voice cache lengths");
            }
        }
    }
};
} // namespace

VoiceCard read_card(const fs::path &file) {
    std::ifstream input(file, std::ios::binary | std::ios::ate);
    require(bool(input), "Cannot open " + utf8_path(file));
    const auto bytes = static_cast<uint64_t>(input.tellg());
    require(bytes >= 100 && bytes <= max_take_bytes, "Invalid voice card size");
    std::vector<uint8_t> data(bytes);
    input.seekg(0);
    input.read(reinterpret_cast<char *>(data.data()), bytes);
    require(bool(input), "Cannot read voice card");
    return parse_card(data, true);
}

std::vector<int> encode(const fs::path &weights, const string &text) {
    return BPE(weights / "tokenizer.json")(text);
}

struct Model::Impl {
    BPE tokenizer;
    Rotary rope;
    Weights voices, decoder, w;
    Impl(const fs::path &dir, const fs::path &voice_path, bool int8)
        : tokenizer(dir / "tokenizer.json"), rope(read_json(dir / "config.json")
                                                      .at("backbone")
                                                      .at("rope_short_factor")
                                                      .get<std::vector<float>>()),
          voices(voice_path.empty() ? dir / "voices.safetensors" : voice_path),
          decoder(dir / "vocoder.safetensors"), w(dir / "model.safetensors", true, int8) {}

    void prefill(Conversation &state, const std::vector<int> &ids) const {
        int n = int(ids.size());
        Matrix x(n, 2048);
        w.embed(x[0], ids);
        auto base = stack(w, "base_lm", std::move(x), 14, &rope, &state.base);
        state.language = base.slice(n - 1, 1);
        auto joined = concat(base, Matrix(n, 2048));
        auto fused = linear(w, "fusion_concat_proj", joined, 2048);
        state.detail =
            stack(w, "residual_lm", std::move(fused), 4, nullptr, &state.residual).slice(n - 1, 1);
    }

    // The positive and negative guidance paths share a 22-row matrix. Attention
    // operates on each 11-row path independently. Only rows 7..10 predict audio.
    Matrix predict(const Conversation &state, const Matrix &last, Matrix x,
                   const std::vector<Step> &steps) const {
        auto lm = linear(w, "lm_to_dit_proj", state.language, 1024);
        auto res = linear(w, "res_to_dit_proj", state.detail, 1024);
        auto cond = linear(w, flow + "cond_proj", last, 1024);
        Matrix seq(22, 1024);
        std::copy_n(lm[0], 1024, seq[0]);
        std::copy_n(res[0], 1024, seq[1]);
        for (int offset : {0, 11}) std::copy_n(cond[0], 4096, seq[offset + 3]);
        for (const auto &step : steps) {
            auto xp = linear(w, flow + "in_proj", x, 1024);
            for (int offset : {0, 11}) {
                std::copy_n(step.embedding[0], 1024, seq[offset + 2]);
                std::copy_n(xp[0], 4096, seq[offset + 7]);
            }
            auto hidden = stack(w, flow + "decoder", seq, 12, &rope, nullptr, 2);
            auto pos = linear(w, flow + "out_proj", hidden.slice(7, 4), 64);
            auto neg = linear(w, flow + "out_proj", hidden.slice(18, 4), 64);
            float ratio = dot(pos[0], neg[0], 256) / (dot(neg[0], neg[0], 256) + 1.e-8f);
            for (int j = 0; j < 256; ++j) {
                float base = neg.data[j] * ratio;
                float guided = base + step.guidance * (pos.data[j] - base);
                x.data[j] -= step.delta * guided;
            }
        }
        return x;
    }

    bool done(const Conversation &state) const {
        auto z = linear(w, "stop_proj", state.language, 2048);
        silu(z);
        auto scores = linear(w, "stop_head", z, 2);
        return scores.data[1] > scores.data[0];
    }

    // Encode 4×64 patches in parallel, with independent 5-token attention.
    Matrix audio_features(const Matrix &patches) const {
        int n = patches.rows / 4;
        auto input = linear(w, "feat_encoder.in_proj", patches, 1024);
        Matrix tokens(5 * n, 1024);
        const auto &special = w["feat_encoder.special_token"];
        for (int i = 0; i < n; ++i) {
            special.read(tokens[i * 5], 0, 1024);
            std::copy_n(input[i * 4], 4096, tokens[i * 5 + 1]);
        }
        auto features = stack(w, "feat_encoder.encoder", std::move(tokens), 12, &rope, nullptr, n);
        Matrix cls(n, 1024);
        for (int i = 0; i < n; ++i) std::copy_n(features[i * 5], 1024, cls[i]);
        return linear(w, "enc_to_lm_proj", cls, 2048);
    }

    Matrix quantize_audio(const Matrix &base) const {
        auto z = linear(w, "fsq_layer.in_proj", base, 512);
        for (float &value : z.data) value = std::nearbyint(std::tanh(value) * 9.f) / 9.f;
        return linear(w, "fsq_layer.out_proj", z, 2048);
    }

    // A Caramel Cast card carries latent patches, never serialized code or a
    // hardware-specific cache. Rebuild its base and residual KV once per prompt.
    void condition(Conversation &state, const VoiceCard &card) const {
        int n = int(card.latents.size() / 256);
        Matrix patches(4 * n, 64);
        patches.data = card.latents;
        auto audio = audio_features(patches);
        Matrix ref(n + 2, 2048), padded(n + 2, 2048);
        w.embed(ref[0], {103});
        std::copy(audio.data.begin(), audio.data.end(), ref[1]);
        w.embed(ref[n + 1], {104});
        auto hidden = stack(w, "base_lm", std::move(ref), 14, &rope, &state.base);
        // Boundary embeddings remain ordinary text. Only audio is quantized.
        auto mid = quantize_audio(hidden.slice(1, n));
        std::copy(mid.data.begin(), mid.data.end(), hidden[1]);
        std::copy(audio.data.begin(), audio.data.end(), padded[1]);
        auto fused = linear(w, "fusion_concat_proj", concat(hidden, padded), 2048);
        stack(w, "residual_lm", std::move(fused), 4, nullptr, &state.residual);
    }

    void advance(Conversation &state, const Matrix &patch) const {
        auto emb = audio_features(patch);
        auto base = stack(w, "base_lm", emb, 14, &rope, &state.base);
        state.language = quantize_audio(base);
        auto fused = linear(w, "fusion_concat_proj", concat(state.language, emb), 2048);
        state.detail = stack(w, "residual_lm", std::move(fused), 4, nullptr, &state.residual);
    }

    bool speak(const string &text, const Options &opts, const Sink &sink) const {
        require(bool(sink), "Provide an audio callback");
        require(opts.max_patches > 0 && opts.max_patches <= 4096, "Invalid patch limit");
        require(text.find_first_not_of(" \r\n\t\f\v") != string::npos, "Input cannot be empty");
        auto it = tones.find(opts.tone);
        require(it != tones.end(), "Invalid tone " + opts.tone);
        auto prompt = it->second.empty() ? text : "(" + it->second + ")" + text;
        auto ids = tokenizer(prompt);
        Conversation state(voices, opts, int(ids.size()));
        if (opts.card) condition(state, *opts.card);
        auto steps = schedule(w, opts.steps);
        prefill(state, ids);
        Vocoder vocoder(decoder);
        Noise noise(opts.seed, state.cap);
        Matrix last(4, 64);
        int limit = std::min(state.cap, opts.max_patches);
        for (int i = 0; i < limit; ++i) {
            last = predict(state, last, noise.patch(i), steps);
            auto samples = vocoder.decode(last);
            require(samples.size() == samples_per_patch, "Unexpected waveform size");
            if (!std::all_of(samples.begin(), samples.end(), [](float v) { return std::isfinite(v); }))
                throw std::runtime_error("Non-finite sample");
            if (!sink(samples.data(), samples.size())) return false;
            if (i >= 3 && done(state)) return true;
            if (i + 1 < limit) advance(state, last);
        }
        return false;
    }
};

Model::Model(const fs::path &weights, fs::path voices, bool int8)
    : impl_(std::make_unique<Impl>(weights, voices, int8)) {}
Model::~Model() = default;
bool Model::speak(const string &text, const Options &options, const Sink &sink) const {
    return impl_->speak(text, options, sink);
}
} // namespace caramel
