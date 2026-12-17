// SPDX-License-Identifier: Apache-2.0
#include "../src/card.hpp"
#include <iostream>
using namespace caramel;

using Bytes = std::vector<uint8_t>;
static constexpr size_t audio = 4 * samples_per_patch * 2;
static constexpr size_t chunk = 44 + audio;

void word(Bytes &data, size_t pos, uint32_t value) {
    for (int i = 0; i < 4; ++i) data[pos + i] = uint8_t(value >> (8 * i));
}
void sign_card(Bytes &data) {
    auto digest = sha256(data.data(), data.size() - 32);
    std::copy(digest.begin(), digest.end(), data.end() - 32);
}
Bytes card(const std::string &name) {
    size_t start = chunk + 24 + name.size() + name.size() % 2;
    Bytes data(start + 4 * 512 + 32);
    std::memcpy(data.data(), "RIFF", 4);
    word(data, 4, uint32_t(data.size() - 8));
    std::memcpy(data.data() + 8, "WAVEfmt ", 8);
    word(data, 16, 16);
    word(data, 20, 0x00010001);
    word(data, 24, sample_rate);
    word(data, 28, 2 * sample_rate);
    word(data, 32, 0x00100002);
    std::memcpy(data.data() + 36, "data", 4);
    word(data, 40, uint32_t(audio));
    std::memcpy(data.data() + chunk, "cAST", 4);
    word(data, chunk + 4, uint32_t(data.size() - chunk - 8));
    std::memcpy(data.data() + chunk + 8, "C2V1", 4);
    word(data, chunk + 12, 4 + (uint32_t(name.size()) << 16));
    std::memcpy(data.data() + chunk + 24, name.data(), name.size());
    word(data, start, 0xc0003f80); // BF16: 1, -2
    sign_card(data);
    return data;
}
Bytes take(const Bytes &voice) {
    auto data = card("Test");
    constexpr size_t start = chunk + 20 + 4;
    data.resize(start + voice.size() + 32);
    word(data, 4, uint32_t(data.size() - 8));
    std::memcpy(data.data() + chunk, "tAKE", 4);
    word(data, chunk + 4, uint32_t(data.size() - chunk - 8));
    std::memcpy(data.data() + chunk + 8, "C2T1", 4);
    word(data, chunk + 12, 3);
    word(data, chunk + 16, uint32_t(voice.size()));
    // Native code deliberately skips the script.
    std::memcpy(data.data() + chunk + 20, "{} ", 4);
    std::copy(voice.begin(), voice.end(), data.begin() + start);
    sign_card(data);
    return data;
}

void invalid(const Bytes &data, bool allow_take = false) {
    try {
        (void)parse_card(data, allow_take);
    } catch (const std::exception &) {
        return;
    }
    throw std::runtime_error("Accepted a malformed voice card");
}
int main() try {
    constexpr uint8_t abc[] = {'a', 'b', 'c'};
    constexpr std::array<uint8_t, 32> known = {
        0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d, 0xae, 0x22, 0x23,
        0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10, 0xff, 0x61, 0xf2, 0x00, 0x15, 0xad};
    require(sha256(abc, 3) == known, "SHA-256 test failed");
    for (auto name : {"Oak", "Zo\xc3\xab", "\xe7\xbe\xa9", "Echo \xf0\x9f\x8e\x9b"}) {
        auto data = card(name);
        auto parsed = parse_card(data);
        require(parsed.name == name && parsed.latents.size() == 1024 && !parsed.recording &&
                    parsed.latents[0] == 1.f && parsed.latents[1] == -2.f,
                "Incorrect parsed fields");
        data[chunk + 16] = 1;
        sign_card(data);
        require(parse_card(data).recording, "Wrong origin");
        data[48] ^= 1;
        invalid(data);
        data.pop_back();
        invalid(data);
    }
    for (auto label : {"", "a/a", "a\\a", " x", "x ", "a\tb", "\xed\xa0\x80", "\xc0\xa0",
                       "a\xe2\x80\x8b", "a\xe3\x80\x80", "x\x80"})
        invalid(card(label));
    // Count Unicode scalars rather than UTF-8 bytes or UTF-16 code units.
    std::string max_label;
    for (int i = 0; i < 36; ++i) max_label += "\xf0\x9f\x8e\x9b";
    require(parse_card(card(max_label)).name == max_label, "Expected 36 four-byte characters");
    invalid(card(max_label + "x"));
    invalid(card(std::string(37, 'x')));
    invalid(card(std::string("A\0B", 3)));
    // Cross-reader name boundaries. Format controls (Cf) are forbidden
    // even in the middle of a label, while interior spaces are allowed.
    for (auto marker : {"\xef\xbb\xbf", "\xe2\x80\xae", "\xd8\x80", "\xf0\x93\x90\xbf",
                        "\xf3\xa0\x80\xa0", "\xc2\x85"}) {
        invalid(card(std::string("a") + marker + "b"));
        invalid(card(std::string(marker) + "x"));
    }
    for (auto space : {" ", "\xc2\xa0", "\xe2\x80\x83", "\xe2\x80\xaf", "\xe3\x80\x80"}) {
        invalid(card(std::string(space) + "x"));
        invalid(card(std::string("x") + space));
        auto label = std::string("x") + space + "y";
        require(parse_card(card(label)).name == label, "Interior space changed");
    }
    for (size_t pos : std::vector<size_t>{
             0,         4,         8,          12,         16,         20,         22,
             24,        28,        32,         34,         36,         40,         chunk,
             chunk + 4, chunk + 8, chunk + 12, chunk + 14, chunk + 16, chunk + 20, chunk + 27}) {
        auto b = card("Oak");
        b[pos] ^= 0x80;
        sign_card(b);
        invalid(b);
    }
    for (uint32_t bits : {0u, 0x7fc0u, 0x7f80u, 0x4381u}) {
        auto b = card("Oak");
        word(b, chunk + 28, bits);
        sign_card(b);
        invalid(b);
    }
    auto saved = take(card("Oak"));
    require(parse_card(saved, true).name == "Oak", "Wrong voice in editable WAV");
    invalid(saved);             // Strict card decoder.
    invalid(take(saved), true); // No nested takes.
    for (size_t offset : std::vector<size_t>{4, 40, chunk, chunk + 4, chunk + 8, chunk + 12,
                                             chunk + 16, chunk + 23, chunk + 24, saved.size() - 33}) {
        auto broken = saved;
        broken[offset] ^= 32;
        sign_card(broken);
        invalid(broken, true);
    }
    saved[1024] ^= 1;
    invalid(saved, true);
    invalid(Bytes(1600001));
    invalid(Bytes(99));
    std::cout << "Validated C2V1, C2T1, SHA-256, UTF-8, lengths, flags, padding and BF16 ranges\n";
} catch (const std::exception &e) {
    std::cerr << e.what() << '\n';
    return 1;
}
