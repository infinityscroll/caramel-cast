// SPDX-License-Identifier: Apache-2.0
#pragma once
#include "math.hpp"

namespace caramel {
// Streaming causal decoder. Left padding and transpose-convolution overlap are
// kept per layer, so memory use is independent of the length of the utterance.
class Vocoder {
    const Weights &w;
    std::unordered_map<string, Float> state;

    void snake(Matrix &x, const string &name) const {
        const auto &a = w.fp(name, x.cols);
        thread_local Float scratch;
        const int n = int(x.data.size());
        scratch.resize(n);
        for (int i = 0; i < x.rows; ++i)
            for (int j = 0; j < x.cols; ++j) scratch[i * x.cols + j] = x[i][j] * a[j];
#if defined(CARAMEL_ACCELERATE)
        vvsinf(scratch.data(), scratch.data(), &n);
#else
        for (auto &v : scratch) v = std::sin(v);
#endif
        for (int i = 0; i < x.rows; ++i)
            for (int j = 0; j < x.cols; ++j) {
                float s = scratch[i * x.cols + j];
                x[i][j] += s * s / (a[j] + 1.e-9f);
            }
    }
    Matrix conv(const Matrix &x, const string &kernel, const string &bias, int dilation,
                bool last = false) {
        const int cols = x.cols;
        const auto &filters = w.fp(kernel, 7 * cols);
        const auto &b = w.fp(bias, last ? 1 : cols);
        int pad = 6 * dilation;
        auto &buf = state[kernel];
        if (buf.empty()) buf.resize(pad * cols);
        buf.insert(buf.end(), x.data.begin(), x.data.end());
        Matrix y(x.rows, last ? 1 : cols);
        if (last) {
            for (int t = 0; t < x.rows; ++t)
                y[t][0] = b[0] + dot(buf.data() + t * cols, filters.data(), 7 * cols);
        } else {
            for (int t = 0; t < x.rows; ++t)
                for (int i = 0; i < cols; ++i) {
                    float result = b[i];
                    for (int j = 0; j < 7; ++j)
                        result += buf[(t + j * dilation) * cols + i] * filters[i * 7 + j];
                    y[t][i] = result;
                }
        }
        buf.erase(buf.begin(), buf.end() - pad * cols);
        return y;
    }
    Matrix upsample(Matrix x, const string &name, int stride) {
        const int out = x.cols / 2;
        const auto &scale = w.fp(name + "sr_scale", x.cols);
        const auto &bias = w.fp(name + "sr_bias", x.cols);
        for (int i = 0; i < x.rows; ++i)
            for (int j = 0; j < x.cols; ++j) x[i][j] = x[i][j] * scale[j] + bias[j];
        snake(x, name + "up_a");
        // [out, 2*stride, in] × x. Every filter contributes to two adjacent strides.
        Matrix result = project(x, w[name + "up_w"], out * 2 * stride);
        const auto &b = w.fp(name + "up_b", out);
        auto &tail = state[name + "up"];
        if (tail.empty()) tail.resize(out * stride);
        Matrix y(x.rows * stride, out);
        for (int i = 0; i < x.rows; ++i) {
            for (int j = 0; j < out; ++j) {
                const float *z = result[i] + j * 2 * stride;
                for (int k = 0; k < stride; ++k) {
                    y[i * stride + k][j] = z[k] + tail[k * out + j] + b[j];
                    tail[k * out + j] = z[stride + k];
                }
            }
        }
        return y;
    }

  public:
    explicit Vocoder(const Weights &weights) : w(weights) {}
    Float decode(const Matrix &patches) {
        auto x = conv(patches, "in0.w", "in0.b", 1);
        x = project(x, w["in1.w"], 2048, &w.fp("in1.b", 2048));
        constexpr int strides[] = {8, 6, 5, 2, 2, 2};
        for (int block = 0; block < 6; ++block) {
            const string name = "b" + std::to_string(block) + ".";
            x = upsample(std::move(x), name, strides[block]);
            int unit = 0;
            for (int dilation : {1, 3, 9}) {
                const string prefix = name + "r" + std::to_string(unit++) + ".";
                Matrix y = x;
                snake(y, prefix + "a0");
                y = conv(y, prefix + "w1", prefix + "b1", dilation);
                snake(y, prefix + "a2");
                x += project(y, w[prefix + "w3"], x.cols, &w.fp(prefix + "b3", x.cols));
            }
        }
        snake(x, "out.a");
        auto samples = conv(x, "out.w", "out.b", 1, true).data;
        for (auto &v : samples) v = std::tanh(v);
        return samples;
    }
};
} // namespace caramel
