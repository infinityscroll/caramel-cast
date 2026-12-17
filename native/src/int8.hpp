// SPDX-License-Identifier: Apache-2.0
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include <stdexcept>
#if defined(__ARM_FEATURE_DOTPROD)
#include <arm_neon.h>
#endif
#if defined(__AVX2__)
#include <immintrin.h>
#endif

namespace caramel {
inline float quantize(const float *src, int8_t *dst, int k) {
    float peaks[8] = {};
    for (int c = 0; c < k; c += 8)
        for (int j = 0; j < 8; ++j) peaks[j] = std::max(peaks[j], std::abs(src[c + j]));
    float max_abs = std::max(1.e-12f, *std::max_element(peaks, peaks + 8));
    if (!std::isfinite(max_abs)) throw std::runtime_error("Non-finite quantization input");
    float multiplier = 127.f / max_abs;
    for (int c = 0; c < k; ++c)
        dst[c] = int8_t(std::nearbyint(std::isfinite(src[c]) ? src[c] * multiplier : 0.f));
    return 1.f / multiplier;
}

struct Int8 {
    std::vector<int8_t> packed;
    std::vector<float> scales;
    // Output channels grouped by 32, then the input by 4. Each DP4 computes
    // products on consecutive input channels for independent output lanes.
    void pack(const uint16_t *src, int n, int k) {
        packed.resize(n * k);
        scales.resize(n);
        std::vector<int8_t> row(k);
        std::vector<float> buffer(k);
        for (int j = 0; j < n; ++j) {
            for (int c = 0; c < k; ++c) {
                uint32_t bits = uint32_t(src[j * k + c]) << 16;
                std::memcpy(buffer.data() + c, &bits, 4);
            }
            scales[j] = quantize(buffer.data(), row.data(), k);
            int8_t *out = packed.data() + (j / 32) * 32 * k + (j % 32) * 4;
            for (int c = 0; c < k; c += 4) std::memcpy(out + c * 32, row.data() + c, 4);
        }
    }
};

#ifdef CARAMEL_SME
__arm_locally_streaming __arm_new("za")
    __attribute__((target("sme,sme2"))) inline void qtile(int32_t *output, const int8_t *a,
                                                          const int8_t *b, int m, int n, int k) {
    const auto bytes = svptrue_b8();
    const auto words = svptrue_b32();
    for (int j = 0; j < n; j += 32) {
        svzero_za();
        const int8_t *x = a;
        const int8_t *w = b + j * k;
        for (int c = 0; c < k; c += 4) {
            auto x0 = svld1_s8(bytes, x);
            auto x1 = svld1_s8(bytes, x + 64);
            auto w0 = svld1_s8(bytes, w);
            auto w1 = svld1_s8(bytes, w + 64);
            svmopa_za32_s8_m(0, bytes, bytes, x0, w0);
            svmopa_za32_s8_m(1, bytes, bytes, x0, w1);
            svmopa_za32_s8_m(2, bytes, bytes, x1, w0);
            svmopa_za32_s8_m(3, bytes, bytes, x1, w1);
            x += 128;
            w += 128;
        }
        for (int r = 0; r < 16 && r < m; ++r) {
            svst1_hor_za32(0, r, words, output + r * n + j);
            svst1_hor_za32(1, r, words, output + r * n + j + 16);
        }
        for (int r = 16; r < m; ++r) {
            svst1_hor_za32(2, r - 16, words, output + r * n + j);
            svst1_hor_za32(3, r - 16, words, output + r * n + j + 16);
        }
    }
}
#endif

// ARM NEON, AVX2, and scalar versions share the same checkpoint packing.
template <int M>
inline void qtile_portable(int32_t *out, const int8_t *x, const int8_t *w, int n, int k) {
#if defined(__ARM_FEATURE_DOTPROD)
    for (int tile = 0; tile < 32; tile += 16) {
        int32x4_t acc[M][4];
        for (auto &row : acc)
            for (auto &v : row) v = vdupq_n_s32(0);
        for (int c = 0; c < k; c += 4) {
            const int8_t *p = w + c * 32 + tile * 4;
            int8x16x4_t coeff = vld1q_s8_x4(p);
            for (int i = 0; i < M; ++i) {
                int32_t word;
                std::memcpy(&word, x + i * k + c, 4);
                auto a = vreinterpretq_s8_s32(vdupq_n_s32(word));
                for (int j = 0; j < 4; ++j) acc[i][j] = vdotq_s32(acc[i][j], coeff.val[j], a);
            }
        }
        for (int i = 0; i < M; ++i)
            for (int j = 0; j < 4; ++j) vst1q_s32(out + i * n + tile + j * 4, acc[i][j]);
    }
#elif defined(__AVX2__)
    for (int tile = 0; tile < 32; tile += 16) {
        __m256i acc[M][2];
        for (auto &row : acc)
            for (auto &v : row) v = _mm256_setzero_si256();
        for (int c = 0; c < k; c += 4) {
            const int8_t *p = w + c * 32 + tile * 4;
            __m256i coeff[2] = {_mm256_loadu_si256(reinterpret_cast<const __m256i *>(p)),
                                _mm256_loadu_si256(reinterpret_cast<const __m256i *>(p + 32))};
            for (int i = 0; i < M; ++i) {
                int32_t word;
                std::memcpy(&word, x + i * k + c, 4);
                auto a = _mm256_set1_epi32(word);
                for (int j = 0; j < 2; ++j) {
                    // Signed byte pairs use [-127, 127]. Their sum fits in int16.
                    auto pair =
                        _mm256_maddubs_epi16(_mm256_abs_epi8(coeff[j]), _mm256_sign_epi8(a, coeff[j]));
                    acc[i][j] =
                        _mm256_add_epi32(acc[i][j], _mm256_madd_epi16(pair, _mm256_set1_epi16(1)));
                }
            }
        }
        for (int i = 0; i < M; ++i)
            for (int j = 0; j < 2; ++j)
                _mm256_storeu_si256(reinterpret_cast<__m256i *>(out + i * n + tile + j * 8), acc[i][j]);
    }
#else
    for (int i = 0; i < M; ++i) {
        std::fill_n(out + i * n, 32, 0);
        for (int c = 0; c < k; c += 4)
            for (int j = 0; j < 32; ++j)
                for (int lane = 0; lane < 4; ++lane)
                    out[i * n + j] += x[i * k + c + lane] * w[c * 32 + j * 4 + lane];
    }
#endif
}

inline void qmatmul(float *out, const float *x, const Int8 &w, int m, int n, int k) {
    thread_local std::vector<int8_t> a;
    thread_local std::vector<int32_t> result;
    thread_local std::vector<float> scales;
    a.resize(m * k);
    result.resize(m * n);
    scales.resize(m);
    for (int i = 0; i < m; ++i) scales[i] = quantize(x + i * k, a.data() + i * k, k);
#ifdef CARAMEL_SME
    if (have_sme()) {
        thread_local std::vector<int8_t> packed;
        packed.resize(32 * k);
        for (int start = 0; start < m; start += 32) {
            int rows = std::min(32, m - start);
            for (int c = 0; c < k; c += 4)
                for (int i = 0; i < rows; ++i)
                    std::memcpy(packed.data() + c * 32 + i * 4, a.data() + (start + i) * k + c, 4);
            qtile(result.data() + start * n, packed.data(), w.packed.data(), rows, n, k);
        }
    } else
#endif
    {
        const auto *src = a.data();
        auto *dst = result.data();
#ifdef _OPENMP
#pragma omp parallel for schedule(static) if (n * k > 262144)
#endif
        for (int j = 0; j < n; j += 32) {
            int i = 0;
            for (; i + 4 <= m; i += 4)
                qtile_portable<4>(dst + i * n + j, src + i * k, w.packed.data() + j * k, n, k);
            for (; i < m; ++i)
                qtile_portable<1>(dst + i * n + j, src + i * k, w.packed.data() + j * k, n, k);
        }
    }
    for (int i = 0; i < m; ++i)
        for (int j = 0; j < n; ++j) out[i * n + j] = float(result[i * n + j]) * scales[i] * w.scales[j];
}
} // namespace caramel
