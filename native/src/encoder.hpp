// SPDX-License-Identifier: Apache-2.0
// CPU implementation of the OpenBMB VoxCPM2 AudioVAE mean encoder.
#pragma once
#include "math.hpp"
#include "recording.hpp"

namespace caramel::recording {
// Apply weight normalization and transpose each PyTorch [channel, tap]
// filter to the row-major [tap, channel] layout used by our CPU kernels.
inline Matrix normalize(const Float &v, const Float &g, int channels, int width) {
    int size = channels * width;
    require(v.size() == g.size() * size, "Invalid AudioVAE filter shape");
    Matrix w(int(g.size()), size);
    for (int out = 0; out < w.rows; ++out) {
        const float *row = v.data() + out * size;
        float norm = std::sqrt(dot(row, row, size));
        require(norm > 0, "Invalid AudioVAE filter norm");
        for (int c = 0; c < channels; ++c)
            for (int j = 0; j < width; ++j)
                w[out][j * channels + c] = row[c * width + j] * g[out] / norm;
    }
    return w;
}

inline Matrix depthwise(const Matrix &x, const Matrix &w, const Float &bias, int dilation) {
    const int c = x.cols;
    require(w.rows == c && bias.size() == size_t(c), "Invalid depthwise convolution");
    // Transpose the seven taps once so neighboring channels vectorize.
    Matrix taps(w.cols, c);
    for (int i = 0; i < c; ++i)
        for (int j = 0; j < w.cols; ++j) taps[j][i] = w[i][j];
    Matrix y(x.rows, c);
    for (int t = 0; t < x.rows; ++t) {
        std::copy(bias.begin(), bias.end(), y[t]);
        for (int j = 0; j < w.cols; ++j) {
            const int source = t - (w.cols - 1 - j) * dilation;
            if (source < 0) continue;
            for (int i = 0; i < c; ++i) y[t][i] += x[source][i] * taps[j][i];
        }
    }
    return y;
}

// Dense causal convolution. Each strided group of non-overlapping windows
// is a matrix product, avoiding an im2col copy and preserving BLAS strides.
inline Matrix dense(const Matrix &input, const Matrix &w, const Float &bias, int stride) {
    const int c = input.cols, n = w.rows, width = w.cols / c;
    require(w.cols == width * c && width >= stride && width % stride == 0 && input.rows % stride == 0 &&
                bias.size() == size_t(n),
            "Invalid AudioVAE convolution");
    const int pad = width - stride, groups = width / stride;
    Matrix padded;
    if (pad) {
        padded = Matrix(input.rows + pad, c);
        std::copy(input.data.begin(), input.data.end(), padded[pad]);
    }
    const auto &x = pad ? padded : input;
    Matrix y(input.rows / stride, n);
    for (int i = 0; i < groups && i < y.rows; ++i)
        matmul(y[i], x[i * stride], w[0], (y.rows - i + groups - 1) / groups, n, w.cols, n * groups);
    for (int t = 0; t < y.rows; ++t)
        for (int j = 0; j < n; ++j) y[t][j] += bias[j];
    return y;
}

inline Float encode_audio(const Weights &weights, const Float &pcm) {
    auto conv = [&](const Matrix &x, const string &name, int stride = 1, int dilation = 1) {
        const auto &v = weights[name + ".weight_v"];
        require(v.shape.size() == 3, "Invalid AudioVAE filter rank");
        int n = v.shape[0], c = v.shape[1], k = v.shape[2];
        auto w = normalize(v.fp, weights.fp(name + ".weight_g", n), c, k);
        const auto &bias = weights.fp(name + ".bias", n);
        if (c == 1 && x.cols > 1) return depthwise(x, w, bias, dilation);
        require(c == x.cols, "Invalid AudioVAE channels");
        return dense(x, w, bias, stride);
    };
    auto activate = [&](Matrix &x, const string &name) {
        snake(x, weights.fp(name + ".alpha", x.cols));
    };
    Matrix x(int((pcm.size() + block - 1) / block) * block, 1);
    std::copy(pcm.begin(), pcm.end(), x.data.begin());
    x = conv(x, "encoder.block.0");
    int stage = 0;
    for (int stride : {2, 5, 8, 8}) {
        const string prefix = "encoder.block." + std::to_string(++stage) + ".block.";
        int unit = 0;
        for (int dilation : {1, 3, 9}) {
            string key = prefix + std::to_string(unit++) + ".block.";
            Matrix h = x;
            activate(h, key + "0");
            h = conv(h, key + "1", 1, dilation);
            activate(h, key + "2");
            x += conv(h, key + "3");
        }
        activate(x, prefix + "3");
        x = conv(x, prefix + "4", stride);
    }
    return conv(x, "encoder.fc_mu").data;
}
} // namespace caramel::recording
