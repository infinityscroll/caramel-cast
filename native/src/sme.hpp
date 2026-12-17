// SPDX-License-Identifier: Apache-2.0
// Optional ARM Scalable Matrix Extension path. Keep the rest of the binary
// at a generic target so older Apple CPUs stay on the CBLAS path.
#pragma once
#include <arm_sme.h>
#include <sys/sysctl.h>
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <vector>

namespace caramel {
inline bool have_sme() {
    static const bool available = [] {
        if (std::getenv("CARAMEL_NO_SME")) return false;
        int supported = 0;
        size_t size = sizeof(supported);
        if (sysctlbyname("hw.optional.arm.SME_B16F32", &supported, &size, nullptr, 0) != 0 || !supported)
            return false;
        int bytes = 0;
        return sysctlbyname("hw.optional.arm.sme_max_svl_b", &bytes, &size, nullptr, 0) == 0 &&
               bytes == 64;
    }();
    return available;
}

// Prepack [N,K] into [N/32,K/2,32,2]. This is a transpose of BF16 pairs,
// exactly the layout consumed by the outer-product instruction.
inline void pack_sme(std::vector<uint16_t> &w, int n, int k) {
    std::vector<uint16_t> tmp(32 * k);
    for (int i = 0; i < n; i += 32) {
        uint16_t *src = w.data() + i * k;
        for (int j = 0; j < k; j += 2)
            for (int r = 0; r < 32; ++r) {
                tmp[j * 32 + 2 * r] = src[r * k + j];
                tmp[j * 32 + 2 * r + 1] = src[r * k + j + 1];
            }
        std::copy(tmp.begin(), tmp.end(), src);
    }
}

__arm_locally_streaming __arm_new("za")
    __attribute__((target("sme,sme2"))) inline void multiply_sme(float *result, const uint16_t *x,
                                                                 const uint16_t *w, int rows, int n,
                                                                 int k) {
    auto all = svptrue_b16();
    auto full = svptrue_b32();
    for (int j = 0; j < n; j += 32) {
        svzero_za();
        auto a = x;
        auto b = w + j * k;
        if (rows <= 16) {
            for (int l = 0; l < k; l += 2) {
                auto a0 = svreinterpret_bf16_u16(svld1_u16(all, a));
                auto b0 = svreinterpret_bf16_u16(svld1_u16(all, b));
                auto b1 = svreinterpret_bf16_u16(svld1_u16(all, b + 32));
                svmopa_za32_bf16_m(0, all, all, a0, b0);
                svmopa_za32_bf16_m(1, all, all, a0, b1);
                a += 32;
                b += 64;
            }
        } else {
            for (int l = 0; l < k; l += 2) {
                auto a0 = svreinterpret_bf16_u16(svld1_u16(all, a));
                auto a1 = svreinterpret_bf16_u16(svld1_u16(all, a + 32));
                auto b0 = svreinterpret_bf16_u16(svld1_u16(all, b));
                auto b1 = svreinterpret_bf16_u16(svld1_u16(all, b + 32));
                svmopa_za32_bf16_m(0, all, all, a0, b0);
                svmopa_za32_bf16_m(1, all, all, a0, b1);
                svmopa_za32_bf16_m(2, all, all, a1, b0);
                svmopa_za32_bf16_m(3, all, all, a1, b1);
                a += 64;
                b += 64;
            }
        }
        for (int r = 0; r < 16 && r < rows; ++r) {
            svst1_hor_za32(0, r, full, result + r * n + j);
            svst1_hor_za32(1, r, full, result + r * n + j + 16);
        }
        for (int r = 16; r < rows; ++r) {
            svst1_hor_za32(2, r - 16, full, result + r * n + j);
            svst1_hor_za32(3, r - 16, full, result + r * n + j + 16);
        }
    }
}

inline void gemm_sme(float *out, const float *x, const uint16_t *w, int m, int n, int k) {
    thread_local std::vector<uint16_t> packed;
    packed.resize(32 * k);
    for (int start = 0; start < m; start += 32) {
        int rows = std::min(32, m - start);
        int width = rows <= 16 ? 16 : 32;
        for (int j = 0; j < k; j += 2) {
            for (int r = 0; r < rows; ++r) {
                uint32_t a, b;
                std::memcpy(&a, x + (start + r) * k + j, 4);
                std::memcpy(&b, x + (start + r) * k + j + 1, 4);
                packed[j * width + 2 * r] = uint16_t((a + 0x7fff + ((a >> 16) & 1)) >> 16);
                packed[j * width + 2 * r + 1] = uint16_t((b + 0x7fff + ((b >> 16) & 1)) >> 16);
            }
        }
        multiply_sme(out + start * n, packed.data(), w, rows, n, k);
    }
}
} // namespace caramel
