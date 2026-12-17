// SPDX-License-Identifier: Apache-2.0
#include "../src/encoder.hpp"
#include <iostream>

using namespace caramel;
using namespace caramel::recording;

namespace {
// PCM16 stereo plus an odd-sized metadata chunk before data.
Bytes fixture(int n) {
    Bytes b(54 + 4 * n);
    auto write = [&](int pos, uint32_t x) {
        for (int i = 0; i < 4; ++i) b[pos + i] = uint8_t(x >> (8 * i));
    };
    std::memcpy(b.data(), "RIFF", 4);
    write(4, uint32_t(b.size() - 8));
    std::memcpy(b.data() + 8, "WAVEfmt ", 8);
    write(16, 16);
    write(20, 1 | (2u << 16));
    write(24, 16000);
    write(28, 64000);
    write(32, 4 | (16u << 16));
    std::memcpy(b.data() + 36, "JUNK", 4);
    write(40, 1);
    std::memcpy(b.data() + 46, "data", 4);
    write(50, n * 4);
    for (int i = 0; i < n; ++i) write(54 + 4 * i, 0xe0004000u);
    return b;
}
void reject(const Bytes &b) {
    try {
        (void)decode(b);
    } catch (const std::exception &) {
        return;
    }
    throw std::runtime_error("Malformed WAV was accepted");
}

void audio() {
    Float ramp(19);
    for (int i = 0; i < 19; ++i) ramp[i] = float(i + 1) / 20;
    // scipy.signal.resample_poly with up=160, down=441.
    const Float ref = {.049223412f, .18560739f, .33170059f, .45342350f,
                       .61848229f,  .71178693f, .92783773f};
    auto y = resample(ramp, 44100, 16000);
    require(y.size() == ref.size(), "Wrong resampling length");
    for (size_t i = 0; i < y.size(); ++i) require(std::abs(y[i] - ref[i]) < 1e-6f, "Resampler drift");
    auto pcm = decode(fixture(32000));
    require(pcm.size() == 32000 && pcm.front() == .125f && pcm.back() == .125f, "Wrong downmix");
    require(decode(fixture(192000)).size() == 192000, "Upper bound failed");
    reject(fixture(31999));
    reject(fixture(192001));
    for (int index : {0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 40, 46, 50}) {
        auto b = fixture(32000);
        b[index] ^= 0x80;
        reject(b);
    }
    auto b = fixture(32000);
    std::fill(b.begin() + 54, b.end(), 0);
    reject(b);
    // Reinterpret each stereo frame as one float32 sample.
    b[20] = 3;
    b[22] = 1;
    b[34] = 32;
    for (size_t i = 54; i < b.size(); i += 4) b[i + 3] = 0x3f;
    require(decode(b)[42] == .5f, "Wrong floating sample");
    b.back() = 0x7f;
    b[b.size() - 2] = 0xc0;
    reject(b);
    // Test the end padding, odd-length name, BF16 ties and the preview.
    Float latents(13 * 256, .25f);
    latents[0] = 1.00390625f;
    latents[1] = 1.01171875f;
    auto data = pack("Ada", latents, pcm);
    auto card = parse_card(data);
    require(card.recording && card.name == "Ada" && card.latents.size() == latents.size() &&
                card.latents[0] == 1.f && card.latents[1] == 1.015625f,
            "Card packing drift");
    size_t end = 44 + pcm.size() * 6, chunk = 44 + 13 * samples_per_patch * 2;
    require(std::all_of(data.begin() + end, data.begin() + chunk, [](uint8_t x) { return !x; }),
            "Missing preview padding");
}

void filters() {
    Matrix x(80, 2);
    for (int i = 0; i < x.rows; ++i) {
        x[i][0] = i * .125f;
        x[i][1] = -i * .25f;
    }
    auto w = normalize({3, 4, 0, 0, 0, 0, 4, 3}, {5, 10}, 2, 2);
    require(w.data == Float{3, 0, 4, 0, 0, 8, 0, 6}, "Weight normalization or layout drift");
    auto y = depthwise(x, w, {1, 2}, 3);
    for (int i = 0; i < x.rows; ++i) {
        float a = i < 3 ? 0 : x[i - 3][0];
        require(y[i][0] == 1 + 3 * (i < 9 ? 0 : x[i - 9][0]) + 4 * a &&
                    y[i][1] == 2 + 8 * (i < 6 ? 0 : x[i - 6][1]) + 6 * x[i][1],
                "Dilated depthwise drift");
    }
    for (int stride : {1, 2, 5, 8}) {
        int width = stride == 1 ? 7 : stride * 2;
        Matrix weights(3, 2 * width);
        for (size_t i = 0; i < weights.data.size(); ++i) weights.data[i] = float(int(i % 7) - 3);
        auto z = dense(x, weights, {1, 2, 3}, stride);
        for (int i = 0; i < z.rows; ++i)
            for (int j = 0; j < 3; ++j) {
                float value = float(j + 1);
                for (int k = 0; k < width; ++k) {
                    int source = (i + 1) * stride - width + k;
                    if (source >= 0)
                        for (int c = 0; c < 2; ++c) value += x[source][c] * weights[j][2 * k + c];
                }
                require(z[i][j] == value, "Dense causal convolution drift");
            }
    }
}
} // namespace

int main() try {
    audio();
    filters();
    std::cout << "Passed WAV checks, resampling, card packing and AudioVAE convolutions\n";
} catch (const std::exception &e) {
    std::cerr << e.what() << '\n';
    return 1;
}
