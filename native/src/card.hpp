// SPDX-License-Identifier: Apache-2.0
// Caramel Cast v1. A normal PCM preview followed by the C2V1 conditioning chunk.
#pragma once
#include "assets.hpp"
#include "checksum.hpp"

namespace caramel {
inline void validate_label(const string &name) {
    // Check UTF-8 before decoding code points, including surrogate pairs and
    // overlong encodings. The label is for display only and never used as a path.
    (void)json(name).dump();
    constexpr int excluded[][2] = {
        {0x00, 0x1f},       {0x7f, 0x9f},       {0xad, 0xad},       {0x600, 0x605},
        {0x61c, 0x61c},     {0x6dd, 0x6dd},     {0x70f, 0x70f},     {0x890, 0x891},
        {0x8e2, 0x8e2},     {0x180e, 0x180e},   {0x200b, 0x200f},   {0x202a, 0x202e},
        {0x2060, 0x2064},   {0x2066, 0x206f},   {0xd800, 0xdfff},   {0xfeff, 0xfeff},
        {0xfff9, 0xfffb},   {0x110bd, 0x110bd}, {0x110cd, 0x110cd}, {0x13430, 0x1343f},
        {0x1bca0, 0x1bca3}, {0x1d173, 0x1d17a}, {0xe0001, 0xe0001}, {0xe0020, 0xe007f}};
    int count = 0;
    for (size_t i = 0; i < name.size();) {
        uint8_t first = name[i++];
        int code = first;
        if (first >= 128) {
            int remaining = first < 224 ? 1 : first < 240 ? 2 : 3;
            code &= 0x3f >> remaining;
            while (remaining--) code = (code << 6) | (name.at(i++) & 63);
        }
        bool space = code == ' ' || code == 0xa0 || code == 0x1680 ||
                     (code >= 0x2000 && code <= 0x200a) || code == 0x2028 || code == 0x2029 ||
                     code == 0x202f || code == 0x205f || code == 0x3000;
        bool illegal = code == '/' || code == '\\' || (space && (!count || i == name.size()));
        for (const auto &pair : excluded)
            if (code >= pair[0] && code <= pair[1]) illegal = true;
        require(!illegal, "Invalid voice card label");
        ++count;
    }
    require(count >= 1 && count <= 36, "Voice card labels must have 1 to 36 characters");
}
inline void validate_latents(const Float &data) {
    require(data.size() % 256 == 0 && data.size() >= 4 * 256 && data.size() <= 100 * 256,
            "Voice cards require between 4 and 100 patches");
    double energy = 0;
    for (float x : data) {
        if (!std::isfinite(x) || std::abs(x) > 256) throw std::runtime_error("Invalid voice data");
        energy += double(x) * x;
    }
    require(energy >= 1.e-6, "Empty voice data");
}
constexpr size_t max_take_bytes = 44 + 2 * 40 * sample_rate + 20 + 65536 + 1600000 + 32;

// Accept one editable take as a container for a voice. Never interpret its
// script, settings or audio as instructions and never recurse into a take.
inline VoiceCard parse_card(const std::vector<uint8_t> &b, bool allow_take = false) {
    const size_t n = b.size();
    const char *bad = "Expected an original Caramel .cast.wav or .take.wav file";
    require(n >= 100 && n <= (allow_take ? max_take_bytes : 1600000), bad);
    auto word = [&](size_t i) -> uint32_t { return b[i] | (uint32_t(b[i + 1]) << 8); };
    auto dword = [&](size_t i) { return word(i) | (word(i + 2) << 16); };
    auto tag = [&](size_t i, const char *name) { return !std::memcmp(b.data() + i, name, 4); };
    require(tag(0, "RIFF") && dword(4) == n - 8 && tag(8, "WAVE") && tag(12, "fmt ") &&
                dword(16) == 16 && word(20) == 1 && word(22) == 1 && dword(24) == sample_rate &&
                dword(28) == 2 * sample_rate && word(32) == 2 && word(34) == 16 && tag(36, "data"),
            bad);
    const size_t length = dword(40);
    require(length <= n - 100, bad);
    const size_t c = 44 + length;
    if (allow_take && tag(c, "tAKE")) {
        const size_t script = dword(c + 12), size = dword(c + 16);
        const size_t card = c + 20 + script + script % 2;
        require(tag(c + 8, "C2T1") && dword(c + 4) == n - c - 8 && length > 0 &&
                    length <= 2 * 40 * sample_rate && length % (2 * samples_per_patch) == 0 &&
                    script > 0 && script <= 65536 && size >= 100 && size <= 1600000 &&
                    card + size + 32 == n && (!(script % 2) || !b[card - 1]),
                "Invalid editable WAV");
        const auto digest = sha256(b.data(), n - 32);
        require(std::equal(digest.begin(), digest.end(), b.end() - 32),
                "Editable WAV checksum mismatch");
        return parse_card(std::vector<uint8_t>(b.begin() + card, b.end() - 32));
    }
    require(n <= 1600000, bad);
    require(tag(c, "cAST") && dword(c + 4) == n - c - 8 && tag(c + 8, "C2V1"), bad);
    const size_t count = word(c + 12), name_size = word(c + 14), origin = dword(c + 16);
    const size_t start = c + 24 + name_size + name_size % 2;
    require(count >= 4 && count <= 100 && length == count * samples_per_patch * 2 && name_size >= 1 &&
                name_size <= 144 && origin <= 1 && dword(c + 20) == 0 && start + count * 512 + 32 == n &&
                (!(name_size % 2) || !b[start - 1]),
            bad);
    const auto hash = sha256(b.data(), n - 32);
    require(std::equal(hash.begin(), hash.end(), b.end() - 32), "Voice card checksum mismatch");
    VoiceCard result;
    result.name.assign(reinterpret_cast<const char *>(b.data() + c + 24), name_size);
    validate_label(result.name);
    result.recording = origin == 1;
    result.latents.resize(count * 256);
    for (size_t i = 0; i < result.latents.size(); ++i) {
        uint32_t bits = word(start + 2 * i) << 16;
        std::memcpy(&result.latents[i], &bits, 4);
    }
    validate_latents(result.latents);
    return result;
}
} // namespace caramel
