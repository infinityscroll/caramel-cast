// SPDX-License-Identifier: Apache-2.0
#pragma once
#include "math.hpp"

namespace caramel {
// PRNG layout based on MLX (Copyright © 2023 Apple Inc., MIT, LICENSE.mlx).
// Threefry2x32-20 with the same split-key and counter layout as MLX random.
// The quantiles use erfc plus Newton iteration, independent of Metal's erfinv.
inline std::array<uint32_t, 2> threefry(uint32_t k0, uint32_t k1, uint32_t x, uint32_t y) {
    constexpr int rotate[] = {13, 15, 26, 6, 17, 29, 16, 24};
    const uint32_t keys[] = {k0, k1, 0x1bd11bdaU ^ k0 ^ k1};
    x += k0;
    y += k1;
    for (unsigned r = 0; r < 20; ++r) {
        x += y;
        int s = rotate[r % 8];
        y = ((y << s) | (y >> (32 - s))) ^ x;
        if ((r & 3) == 3) {
            unsigned round = 1 + (r >> 2);
            x += keys[round % 3];
            y += keys[(round + 1) % 3] + round;
        }
    }
    return {x, y};
}
inline float bf_round(float x) {
    uint32_t bits;
    std::memcpy(&bits, &x, 4);
    bits = (bits + 0x7fff + ((bits >> 16) & 1u)) & 0xffff0000U;
    std::memcpy(&x, &bits, 4);
    return x;
}
inline float normal(uint32_t bits) {
    const float u = std::min(float(bits) * 0x1p-32f, 0x1.fffffep-1f) * 2.f - 0x1.fffffep-1f;
    const double p = 1. - std::abs(double(u));
    // Invert erfc for probabilities down to 2^-24. The positive initial
    // estimate is below the root, so each Newton update approaches from below.
    double t = std::sqrt(-std::log(p));
    double z = std::max(0., t - 0.5);
    for (int i = 0; i < 6; ++i) z += 0.886226925452758 * (std::erfc(z) - p) * std::exp(z * z);
    return bf_round(bf_round(float(std::copysign(z, u))) * 1.4140625f);
}
class Noise {
    uint32_t k0, k1, half;

  public:
    Noise(uint32_t seed, int cap)
        : k0(threefry(0, seed, 0, 2)[1]), k1(threefry(0, seed, 1, 3)[1]), half(uint32_t(cap) * 128) {}
    Matrix patch(int index) const {
        Matrix result(4, 64);
        uint32_t offset = uint32_t(index) * 256;
        for (uint32_t i = 0; i < 256; ++i) {
            uint32_t counter = (offset + i) % half;
            auto pair = threefry(k0, k1, counter, half + counter);
            result.data[i] = normal(pair[(offset + i) >= half]);
        }
        return result;
    }
};
} // namespace caramel
