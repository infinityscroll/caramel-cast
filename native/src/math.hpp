// SPDX-License-Identifier: Apache-2.0
#pragma once
#include "assets.hpp"
#if defined(CARAMEL_ACCELERATE)
#define ACCELERATE_NEW_LAPACK
#include <Accelerate/Accelerate.h>
#elif defined(CARAMEL_BLAS)
#include <cblas.h>
#endif

namespace caramel {
// Row major. Batches of sequences use consecutive runs of rows.
struct Matrix {
    int rows = 0, cols = 0;
    Float data;
    Matrix() = default;
    Matrix(int rows, int cols) : rows(rows), cols(cols), data(size_t(rows) * cols) {}
    float *operator[](int i) { return data.data() + size_t(i) * cols; }
    const float *operator[](int i) const { return data.data() + size_t(i) * cols; }
    Matrix slice(int start, int n) const {
        require(start >= 0 && n > 0 && start + n <= rows, "Row range error");
        Matrix y(n, cols);
        std::copy_n((*this)[start], y.data.size(), y[0]);
        return y;
    }
    Matrix &operator+=(const Matrix &b) {
        require(rows == b.rows && cols == b.cols, "Residual shape mismatch");
        for (size_t i = 0; i < data.size(); ++i) data[i] += b.data[i];
        return *this;
    }
};

// Periodic activation shared by the AudioVAE encoder and streaming vocoder.
// A fixed row batch keeps temporary storage independent of recording length.
inline void snake(Matrix &x, const Float &a) {
    int batch = std::max(1, 16384 / x.cols);
    thread_local Float scratch;
    for (int start = 0; start < x.rows; start += batch) {
        int count = std::min(batch, x.rows - start);
        const int n = count * x.cols;
        scratch.resize(n);
        for (int i = 0; i < count; ++i)
            for (int j = 0; j < x.cols; ++j) scratch[i * x.cols + j] = x[start + i][j] * a[j];
#if defined(CARAMEL_ACCELERATE)
        vvsinf(scratch.data(), scratch.data(), &n);
#else
        for (auto &v : scratch) v = std::sin(v);
#endif
        for (int i = 0; i < count; ++i)
            for (int j = 0; j < x.cols; ++j) {
                float s = scratch[i * x.cols + j];
                x[start + i][j] += s * s / (a[j] + 1.e-9f);
            }
    }
}

inline float dot(const float *a, const float *b, int width) {
#if defined(__clang__)
#pragma clang fp reassociate(on)
#endif
    float sum = 0;
    int i = 0;
#if defined(__AVX2__)
    __m256 acc[4] = {};
    for (; i + 32 <= width; i += 32)
        for (int j = 0; j < 4; ++j) {
            auto lhs = _mm256_loadu_ps(a + i + 8 * j);
            auto rhs = _mm256_loadu_ps(b + i + 8 * j);
            acc[j] = _mm256_add_ps(acc[j], _mm256_mul_ps(lhs, rhs));
        }
    auto total = _mm256_add_ps(_mm256_add_ps(acc[0], acc[1]), _mm256_add_ps(acc[2], acc[3]));
    float partial[8];
    _mm256_storeu_ps(partial, total);
    for (float v : partial) sum += v;
#endif
    for (; i < width; ++i) sum += a[i] * b[i];
    return sum;
}

inline Matrix concat(const Matrix &a, const Matrix &b) {
    require(a.rows == b.rows, "Cannot concatenate different row counts");
    Matrix result(a.rows, a.cols + b.cols);
    for (int i = 0; i < a.rows; ++i) {
        std::copy_n(a[i], a.cols, result[i]);
        std::copy_n(b[i], b.cols, result[i] + a.cols);
    }
    return result;
}

#if !defined(CARAMEL_ACCELERATE) && !defined(CARAMEL_BLAS) && (defined(__clang__) || defined(__GNUC__)) && \
    (defined(__aarch64__) || defined(__SSE2__))
// Short flow and reference batches reuse four contiguous weight rows.
// Accumulate a small block in registers, then reduce once per output.
// memcpy permits unaligned loads without aliasing the original floats.
namespace blocks {
#if defined(__AVX2__)
constexpr int lanes = 8;
#else
constexpr int lanes = 4;
#endif
#if defined(__aarch64__)
constexpr int rows = 4;
#else
constexpr int rows = 2; // Leave registers for operands on x86-64.
#endif
using Vec = float __attribute__((vector_size(lanes * sizeof(float))));

template <int R>
inline void product(float *out, const float *x, const float *w, int k, int stride) {
    Vec sum[R][4] = {};
    for (int t = 0; t < k; t += lanes) {
        Vec a[R], b[4];
        for (int i = 0; i < R; ++i) std::memcpy(a + i, x + i * k + t, sizeof(Vec));
        for (int j = 0; j < 4; ++j) std::memcpy(b + j, w + j * k + t, sizeof(Vec));
        for (int i = 0; i < R; ++i)
            for (int j = 0; j < 4; ++j) sum[i][j] += a[i] * b[j];
    }
    for (int i = 0; i < R; ++i)
        for (int j = 0; j < 4; ++j) {
            auto v = sum[i][j];
            if constexpr (lanes == 8)
                for (int q = 0; q < 4; ++q) v[q] += v[q + 4];
            out[i * stride + j] = (v[0] + v[1]) + (v[2] + v[3]);
        }
}
} // namespace blocks
#endif

inline void matmul(float *out, const float *x, const float *w, int m, int n, int k, int stride) {
#if defined(CARAMEL_ACCELERATE) || defined(CARAMEL_BLAS)
    cblas_sgemm(CblasRowMajor, CblasNoTrans, CblasTrans, m, n, k, 1.0f, x, k, w, k, 0.0f, out, stride);
#else
#if (defined(__clang__) || defined(__GNUC__)) && (defined(__aarch64__) || defined(__SSE2__))
    if (n % 4 == 0 && k % blocks::lanes == 0) {
#ifdef _OPENMP
#pragma omp parallel for schedule(static) if (n * k > 131072 || m * n > 16384)
#endif
        for (int j = 0; j < n; j += 4) {
            int i = 0;
            for (; i + blocks::rows <= m; i += blocks::rows)
                blocks::product<blocks::rows>(out + i * stride + j, x + i * k, w + j * k, k, stride);
            for (; i < m; ++i)
                blocks::product<1>(out + i * stride + j, x + i * k, w + j * k, k, stride);
        }
        return;
    }
#endif
    // Odd widths and platforms without compiler vector types.
#ifdef _OPENMP
#pragma omp parallel for schedule(static) if (n * k > 131072 || m * n > 16384)
#endif
    for (int j = 0; j < n; ++j)
        for (int i = 0; i < m; ++i) out[i * stride + j] = dot(x + i * k, w + j * k, k);
#endif
}

inline Matrix project(const Matrix &x, const Weight &w, int output, const Float *bias = nullptr) {
    require(w.size() == size_t(output) * x.cols, "Linear shape mismatch");
    if (bias) require(bias->size() == size_t(output), "Bias shape mismatch");
    Matrix y(x.rows, output);
    if (!w.int8.packed.empty()) {
        qmatmul(y[0], x[0], w.int8, x.rows, output, x.cols);
    } else
#ifdef CARAMEL_SME
        if (w.packed) {
        gemm_sme(y[0], x[0], w.bf.data(), x.rows, output, x.cols);
    } else
#endif
        if (w.bf.empty()) {
        matmul(y[0], x[0], w.fp.data(), x.rows, output, x.cols, output);
    } else {
        // Expand just one panel at a time. Most weights never leave bfloat16 in RAM.
        constexpr int panel = 128;
        thread_local Float scratch;
        scratch.resize(panel * x.cols);
        for (int offset = 0; offset < output; offset += panel) {
            const int count = std::min(panel, output - offset);
            expand(scratch.data(), w.bf.data() + offset * x.cols, count * x.cols);
            matmul(y[0] + offset, x[0], scratch.data(), x.rows, count, x.cols, output);
        }
    }
    if (bias)
        for (int i = 0; i < x.rows; ++i)
            for (int j = 0; j < output; ++j) y[i][j] += (*bias)[j];
    return y;
}

inline Matrix linear(const Weights &weights, const string &name, const Matrix &x, int output) {
    const auto &w = weights[name + ".weight"];
    require(w.shape == std::vector<int>({output, x.cols}), "Unexpected shape: " + name);
    const auto *bias = weights.has(name + ".bias") ? &weights.fp(name + ".bias", output) : nullptr;
    return project(x, w, output, bias);
}

inline Matrix rms(const Matrix &x, const Float &w) {
    require(w.size() == size_t(x.cols), "RMS width mismatch");
    Matrix y(x.rows, x.cols);
    for (int r = 0; r < x.rows; ++r) {
        const float scale = 1.f / std::sqrt(dot(x[r], x[r], x.cols) / x.cols + 1.e-5f);
        for (int c = 0; c < x.cols; ++c) y[r][c] = x[r][c] * scale * w[c];
    }
    return y;
}

inline void silu(Matrix &x) {
#if defined(CARAMEL_ACCELERATE)
    const int n = int(x.data.size());
    thread_local Float temp;
    temp.resize(n);
    for (int i = 0; i < n; ++i) temp[i] = -x.data[i];
    vvexpf(temp.data(), temp.data(), &n);
    for (int i = 0; i < n; ++i) x.data[i] /= 1.f + temp[i];
#else
    for (auto &v : x.data) v /= 1.f + std::exp(-v);
#endif
}

struct Rotary {
    Matrix cosines;
    Matrix sines;
    explicit Rotary(const std::vector<float> &factor) : cosines(8192, 64), sines(8192, 64) {
        require(factor.size() == 64, "Expected 64 RoPE scaling factors");
        for (int i = 0; i < 64; ++i) {
            float frequency = 1.f / std::pow(10000.f, i / 64.f);
            for (int pos = 0; pos < 8192; ++pos) {
                float angle = pos * (1.f / factor[i]) * frequency;
                cosines[pos][i] = std::cos(angle);
                sines[pos][i] = std::sin(angle);
            }
        }
    }
    void apply(float *x, int position) const {
        const float *c = cosines[position], *s = sines[position];
        for (int d = 0; d < 64; ++d) {
            float a = x[d], b = x[d + 64];
            x[d] = a * c[d] - b * s[d];
            x[d + 64] = a * s[d] + b * c[d];
        }
    }
};

// K/V are [position, 2 heads, 128] on CPU. Reference weights are [layer, 1, 2, position, 128].
struct Cache {
    Matrix keys, values;
    int position;
    explicit Cache(int capacity) : keys(capacity, 256), values(capacity, 256), position(0) {}
    Cache(const Weights &voices, const string &name, int layers, int layer, int capacity)
        : keys(capacity, 256), values(capacity, 256), position(0) {
        auto read = [&](const Weight &w, Matrix &dest) {
            require(w.shape.size() == 5, "Invalid voice cache rank");
            const int n = w.shape[3];
            require(w.shape == std::vector<int>({layers, 1, 2, n, 128}) && n <= capacity &&
                        (position == 0 || position == n),
                    "Invalid voice cache shape");
            position = n;
            for (int h = 0; h < 2; ++h)
                for (int p = 0; p < n; ++p)
                    w.read(dest[p] + h * 128, ((layer * 2 + h) * n + p) * 128, 128);
        };
        read(voices[name + "k"], keys);
        read(voices[name + "v"], values);
    }
};
using CacheList = std::vector<Cache>;

inline Matrix attention(Matrix &q, Matrix &k, const Matrix &v, const Rotary *rope, Cache *cache,
                        int sequence_length) {
    const int past = cache ? cache->position : 0;
    require(past + sequence_length <= 8192 && q.rows % sequence_length == 0, "Invalid sequence length");
    if (cache) require(sequence_length == q.rows && past + q.rows <= cache->keys.rows, "KV cache full");
    if (rope)
        for (int i = 0; i < q.rows; ++i) {
            int pos = past + i % sequence_length;
            for (int h = 0; h < 16; ++h) rope->apply(q[i] + h * 128, pos);
            for (int h = 0; h < 2; ++h) rope->apply(k[i] + h * 128, pos);
        }
    if (cache) {
        std::copy(k.data.begin(), k.data.end(), cache->keys[past]);
        std::copy(v.data.begin(), v.data.end(), cache->values[past]);
        cache->position += q.rows;
    }
    const Matrix &keys = cache ? cache->keys : k;
    const Matrix &values = cache ? cache->values : v;
    Float logits(past + sequence_length);
    Matrix out(q.rows, q.cols);
    for (int row = 0; row < q.rows; ++row) {
        const int base = cache ? 0 : (row / sequence_length) * sequence_length;
        const int n = cache ? past + row + 1 : sequence_length;
        for (int h = 0; h < 16; ++h) {
            const int kv = (h / 8) * 128;
            const float *query = q[row] + h * 128;
            float max_score = -1.0e30f;
            for (int t = 0; t < n; ++t) {
                logits[t] = dot(query, keys[base + t] + kv, 128) * 0.088388347648f;
                max_score = std::max(max_score, logits[t]);
            }
            float sum = 0.f;
            for (int t = 0; t < n; ++t) sum += logits[t] = std::exp(logits[t] - max_score);
            float *dst = out[row] + h * 128;
            for (int t = 0; t < n; ++t) {
                const float weight = logits[t] / sum;
                const float *src = values[base + t] + kv;
                for (int d = 0; d < 128; ++d) dst[d] += weight * src[d];
            }
        }
    }
    return out;
}

inline Matrix stack(const Weights &w, const string &name, Matrix x, int layers, const Rotary *rope,
                    CacheList *cache = nullptr, int batch = 1) {
    int hidden = x.cols;
    int ff = hidden == 1024 ? 4096 : 3072;
    for (int i = 0; i < layers; ++i) {
        const auto layer = name + ".layers." + std::to_string(i) + ".";
        const auto attn = layer + "self_attn.";
        auto norm = rms(x, w.fp(layer + "input_layernorm.weight", hidden));
        auto q = linear(w, attn + "q_proj", norm, 2048);
        auto k = linear(w, attn + "k_proj", norm, 256);
        auto v = linear(w, attn + "v_proj", norm, 256);
        auto z = attention(q, k, v, rope, cache ? &cache->at(i) : nullptr, x.rows / batch);
        x += linear(w, attn + "o_proj", z, hidden);
        norm = rms(x, w.fp(layer + "post_attention_layernorm.weight", hidden));
        auto gate = linear(w, layer + "mlp.gate_proj", norm, ff);
        auto up = linear(w, layer + "mlp.up_proj", norm, ff);
        silu(gate);
        for (size_t j = 0; j < gate.data.size(); ++j) gate.data[j] *= up.data[j];
        x += linear(w, layer + "mlp.down_proj", gate, hidden);
    }
    return rms(x, w.fp(name + ".norm.weight", hidden));
}
} // namespace caramel
