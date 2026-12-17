// SPDX-License-Identifier: Apache-2.0
#pragma once
#include "card.hpp"
#include <numeric>

namespace caramel::recording {
using Bytes = std::vector<uint8_t>;
constexpr int rate = 16000;
constexpr int block = 2560;

// Zero-phase polyphase FIR with the same Kaiser window (beta = 5) and
// cutoff as scipy.signal.resample_poly. Compute only the nonzero input taps.
inline Float resample(const Float &x, int input_rate, int output_rate) {
    if (input_rate == output_rate) return x;
    const int divisor = std::gcd(input_rate, output_rate);
    const int up = output_rate / divisor, down = input_rate / divisor;
    const int width = std::max(up, down), half = 10 * width;
    auto tap = [&](int j) {
        if (!j) return 1.0;
        double u = double(j) / half, theta = 3.141592653589793 * j / width;
        // I0(5 sqrt(1 - u²)) / I0(5). The series converges rapidly on [0, 5].
        double sum = 1, term = 1;
        for (int k = 1; k <= 18; ++k) {
            term *= 6.25 * (1 - u * u) / (k * k);
            sum += term;
        }
        return (std::sin(theta) / theta) * (sum / 27.23987182360445);
    };
    std::vector<double> taps(half + 1);
    double scale = 0;
    for (int i = 0; i <= half; ++i) {
        taps[i] = tap(i);
        scale += taps[i] * (i ? 2 : 1);
    }
    Float filter(half + 1);
    for (int i = 0; i <= half; ++i) filter[i] = float(taps[i] / scale) * up;
    Float y((x.size() * up + down - 1) / down);
    for (size_t t = 0; t < y.size(); ++t) {
        int64_t center = int64_t(t) * down;
        int first = std::max(0, int((center - half + up - 1) / up));
        int last = std::min(int(x.size()) - 1, int((center + half) / up));
        float sum = 0;
        for (int j = first; j <= last; ++j)
            sum += x[j] * filter[std::abs(int(center - int64_t(j) * up))];
        y[t] = sum;
    }
    return y;
}

inline void validate(const Float &audio) {
    double energy = 0;
    float peak = 0;
    for (float x : audio) {
        energy += double(x) * x;
        peak = std::max(peak, std::abs(x));
    }
    require(std::isfinite(energy) && energy >= 1e-7 * audio.size() && peak >= .002f,
            "Recording is empty, too quiet or contains invalid samples");
}

// Little-endian RIFF. Walk the chunks instead of assuming a 44-byte WAV header.
inline Float decode(const Bytes &b) {
    const char *bad = "Invalid or truncated WAV recording";
    auto tag = [&](size_t i, const char *s) { return std::memcmp(b.data() + i, s, 4) == 0; };
    auto word = [&](size_t i) { return b[i] | (int(b[i + 1]) << 8); };
    auto dword = [&](size_t i) { return uint32_t(word(i)) | (uint32_t(word(i + 2)) << 16); };
    require(b.size() >= 44 && tag(0, "RIFF") && tag(8, "WAVE") && dword(4) == b.size() - 8, bad);
    size_t fmt = 0, data = 0, size = 0;
    for (size_t i = 12; i < b.size();) {
        require(b.size() - i >= 8, bad);
        size_t len = dword(i + 4), pos = i + 8;
        require(len <= b.size() - pos, bad);
        if (tag(i, "fmt ")) {
            require(!fmt && len >= 16, bad);
            fmt = pos;
            if (word(fmt) == 0xfffe) {
                constexpr uint8_t guid[] = {0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113};
                require(len >= 40 && word(fmt + 16) >= 22 && word(fmt + 18) <= word(fmt + 14) &&
                            !std::memcmp(b.data() + fmt + 26, guid, sizeof(guid)),
                        bad);
            }
        } else if (tag(i, "data")) {
            require(!data, bad);
            data = pos;
            size = len;
        }
        i = pos + len + (len % 2);
    }
    require(fmt && data, bad);
    int code = word(fmt) == 0xfffe ? word(fmt + 24) : word(fmt);
    int channels = word(fmt + 2), bits = word(fmt + 14), bytes = bits / 8;
    uint32_t sr = dword(fmt + 4);
    require((code == 1 && (bits == 8 || bits == 16 || bits == 24 || bits == 32)) ||
                (code == 3 && (bits == 32 || bits == 64)),
            "Use uncompressed PCM or floating-point WAV");
    require(sr >= 8000 && sr <= 192000 && channels >= 1 && channels <= 8,
            "Use 1 to 8 channels and an 8 to 192 kHz sample rate");
    int frame = bytes * channels;
    require(word(fmt + 12) == frame && dword(fmt + 8) == sr * frame && size % frame == 0, bad);
    size_t count = size / frame;
    require(count >= 2 * sr && count <= 12 * sr, "Use 2 to 12 seconds of clean speech from one speaker");
    Float pcm(count);
    const uint8_t *p = b.data() + data;
    for (float &sample : pcm) {
        double sum = 0;
        for (int ch = 0; ch < channels; ++ch, p += bytes) {
            if (code == 1) {
                // Left-align signed PCM in a 32-bit word. Only 8-bit WAV is unsigned.
                uint32_t value = 0;
                for (int j = 0; j < bytes; ++j) value |= uint32_t(p[j]) << (32 - bits + 8 * j);
                if (bits == 8) value ^= 0x80000000u;
                int32_t integer;
                std::memcpy(&integer, &value, 4);
                sum += integer / 2147483648.0;
            } else if (bits == 32) {
                float x;
                std::memcpy(&x, p, 4);
                sum += x;
            } else {
                double x;
                std::memcpy(&x, p, 8);
                sum += x;
            }
        }
        sample = float(sum / channels);
    }
    validate(pcm);
    if (sr == rate) return pcm;
    auto mono = resample(pcm, int(sr), rate);
    validate(mono);
    return mono;
}

inline Float read(const fs::path &path) {
    std::ifstream input(path, std::ios::binary | std::ios::ate);
    require(bool(input), "Cannot open " + utf8_path(path));
    auto size = uint64_t(input.tellg());
    // 12 seconds × 192 kHz × 8 channels × 8 bytes, plus room for metadata.
    require(size >= 44 && size <= (150u << 20), "Invalid WAV size");
    Bytes bytes(size);
    input.seekg(0);
    input.read(reinterpret_cast<char *>(bytes.data()), size);
    require(bool(input), "Cannot read recording");
    return decode(bytes);
}

inline Bytes pack(const string &name, const Float &latents, const Float &pcm) {
    validate_label(name);
    validate_latents(latents);
    size_t count = latents.size() / 256;
    require((pcm.size() + block - 1) / block == count, "Recording and latent lengths differ");
    size_t length = count * samples_per_patch * 2;
    size_t chunk = 44 + length;
    size_t start = chunk + 24 + name.size() + name.size() % 2;
    Bytes result(start + count * 512 + 32);
    auto put = [&](size_t pos, uint32_t x, size_t bytes = 4) {
        for (size_t i = 0; i < bytes; ++i) result[pos + i] = uint8_t(x >> (8 * i));
    };
    std::memcpy(result.data(), "RIFF", 4);
    put(4, uint32_t(result.size() - 8));
    std::memcpy(result.data() + 8, "WAVEfmt ", 8);
    put(16, 16);
    put(20, 1 | (1u << 16));
    put(24, sample_rate);
    put(28, 2 * sample_rate);
    put(32, 2 | (16u << 16));
    std::memcpy(result.data() + 36, "data", 4);
    put(40, uint32_t(length));
    auto preview = resample(pcm, rate, sample_rate);
    for (size_t i = 0; i < preview.size(); ++i) {
        double x = std::floor(double(preview[i]) * 32768 + .5);
        if (!std::isfinite(x)) throw std::runtime_error("Invalid preview");
        put(44 + 2 * i, uint16_t(int(std::clamp(x, -32768., 32767.))), 2);
    }
    std::memcpy(result.data() + chunk, "cAST", 4);
    put(chunk + 4, uint32_t(result.size() - chunk - 8));
    std::memcpy(result.data() + chunk + 8, "C2V1", 4);
    put(chunk + 12, uint32_t(count) | uint32_t(name.size()) << 16);
    put(chunk + 16, 1); // recording
    std::memcpy(result.data() + chunk + 24, name.data(), name.size());
    for (size_t i = 0; i < latents.size(); ++i) {
        uint32_t v;
        std::memcpy(&v, &latents[i], 4);
        put(start + 2 * i, (v + 0x7fff + ((v >> 16) & 1)) >> 16, 2);
    }
    auto hash = sha256(result.data(), result.size() - 32);
    std::copy(hash.begin(), hash.end(), result.end() - 32);
    return result;
}
} // namespace caramel::recording
