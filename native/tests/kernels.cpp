// SPDX-License-Identifier: Apache-2.0
#include "../src/noise.hpp"
#include <algorithm>
#include <iostream>
#include <random>
using namespace caramel;
int main() {
    // MLX 0.32.5 BF16 noise for 215 patches at seed 697.
    const uint16_t reference[] = {16295, 16199, 48671, 49115, 49033, 49164, 48919, 48519, 48742, 16011};
    auto patch = Noise(697, 215).patch(0);
    for (int i = 0; i < 10; ++i) {
        uint32_t bits;
        std::memcpy(&bits, &patch.data[i], 4);
        if (bits != uint32_t(reference[i]) << 16) return 1;
    }
    std::mt19937 rng(3721);
    std::normal_distribution<float> normal;
    for (int k : {64, 128, 1024, 4096})
        for (int m : {1, 4, 5, 16, 22, 32, 33}) {
            constexpr int n = 64;
            Weight w;
            Matrix x(m, k);
            w.bf.resize(n * k);
            for (auto &v : x.data) v = normal(rng);
            for (auto &v : w.bf) {
                float f = normal(rng);
                uint32_t bits;
                std::memcpy(&bits, &f, 4);
                v = uint16_t(bits >> 16);
            }
            Float decoded(n * k);
            expand(decoded.data(), w.bf.data(), n * k);
            std::vector<int8_t> quantized(n * k), a(m * k);
            Float scale(n), sx(m);
            for (int j = 0; j < n; ++j)
                scale[j] = quantize(decoded.data() + j * k, quantized.data() + j * k, k);
            for (int i = 0; i < m; ++i) sx[i] = quantize(x[i], a.data() + i * k, k);
            Weight wq;
            wq.int8.pack(w.bf.data(), n, k);
            auto q = project(x, wq, n);
            for (int i = 0; i < m; ++i)
                for (int j = 0; j < n; ++j) {
                    int32_t expected = 0;
                    for (int c = 0; c < k; ++c) expected += a[i * k + c] * quantized[j * k + c];
                    float v = float(expected) * sx[i] * scale[j];
                    if (v != q[i][j]) {
                        std::cerr << "Q8 mismatch " << m << " " << k << " " << i << " " << j << " " << v
                                  << " vs " << q[i][j] << '\n';
                        return 1;
                    }
                }
#ifdef CARAMEL_SME
            if (have_sme()) {
                pack_sme(w.bf, n, k);
                w.packed = true;
                auto y = project(x, w, n);
                for (float &a : x.data) {
                    uint32_t bits;
                    std::memcpy(&bits, &a, 4);
                    bits = (bits + 0x7fff + ((bits >> 16) & 1)) & 0xffff0000U;
                    std::memcpy(&a, &bits, 4);
                }
                for (int i = 0; i < m; ++i)
                    for (int j = 0; j < n; ++j) {
                        auto expected = dot(x[i], decoded.data() + j * k, k);
                        if (std::abs(expected - y[i][j]) > 0.001f) {
                            std::cerr << "BF16 mismatch " << m << " " << k << " " << i << " " << j << " "
                                      << expected << " vs " << y[i][j] << '\n';
                            return 1;
                        }
                    }
            }
#endif
        }
    // Nonuniform tail rows, padded output strides and odd inner dimensions
    // occur in the vocoder and strided encoder. Check the FP32 product
    // against a double-precision reference with guard columns on each row.
    for (int m : {1, 2, 3, 4, 5, 22, 35})
        for (int k : {7, 12, 32, 256, 1024})
            for (int n : {3, 4, 16}) {
                const int stride = n + 5;
                Matrix x(m, k), w(n, k), y(m, stride);
                for (auto &v : x.data) v = normal(rng);
                for (auto &v : w.data) v = normal(rng);
                std::fill(y.data.begin(), y.data.end(), 9.0f);
                matmul(y[0] + 1, x[0], w[0], m, n, k, stride);
                for (int i = 0; i < m; ++i)
                    for (int j = 0; j < stride; ++j) {
                        if (j == 0 || j > n) {
                            if (y[i][j] != 9.0f) return 1;
                            continue;
                        }
                        double expected = 0;
                        for (int d = 0; d < k; ++d) expected += double(x[i][d]) * w[j - 1][d];
                        if (!std::isfinite(y[i][j]) || std::abs(y[i][j] - expected) > 0.002) {
                            std::cerr << "Float product mismatch " << m << " " << n << " " << k << '\n';
                            return 1;
                        }
                    }
            }
    // Exercise panel boundaries and the active float backend, including
    // padded output stride on the second panel of a BF16 projection.
    for (int n : {127, 128, 165}) {
        constexpr int m = 3, k = 2048;
        Matrix x(m, k);
        Weight w;
        w.bf.resize(n * k);
        for (auto &v : x.data) v = normal(rng);
        for (auto &v : w.bf) {
            float f = normal(rng);
            uint32_t bits;
            std::memcpy(&bits, &f, 4);
            v = uint16_t(bits >> 16);
        }
        Float decoded(n * k);
        expand(decoded.data(), w.bf.data(), decoded.size());
        auto y = project(x, w, n);
        for (int i = 0; i < m; ++i)
            for (int j = 0; j < n; ++j) {
                double expected = 0;
                for (int t = 0; t < k; ++t) expected += double(x[i][t]) * decoded[j * k + t];
                if (!std::isfinite(y[i][j]) || std::abs(y[i][j] - expected) > 0.002) {
                    std::cerr << "Float panel mismatch at n=" << n << '\n';
                    return 1;
                }
            }
    }
    std::cout << "Passed 28 INT8 shapes, 105 float products and 3 panel widths\n";
}
