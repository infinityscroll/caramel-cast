// SPDX-License-Identifier: Apache-2.0
#include "../src/checkpoint.hpp"
#include <array>
#include <iostream>

int main(int argc, char **argv) try {
    if (argc != 2) throw std::invalid_argument("Pass the original model.safetensors file");
    caramel::Checkpoint input(std::filesystem::u8path(argv[1]));
    if (input.size() != 2201743416ULL) throw std::runtime_error("Wrong checkpoint length");
    // Known bytes on either side of 2 GiB and at EOF in the pinned BF16 file.
    const auto check = [&](std::uint64_t offset, std::array<std::uint8_t, 8> expected) {
        std::array<std::uint8_t, 8> actual{};
        input.seek(offset);
        input.read(actual.data(), actual.size());
        if (actual != expected) throw std::runtime_error("Wrong checkpoint bytes");
    };
    check(input.size() - 8, {0xc4, 0xba, 0x75, 0x3b, 0x9a, 0x3c, 0xa4, 0x3c});
    check(1ULL << 31, {0x15, 0xbd, 0xb4, 0x3c, 0xb7, 0x3b, 0x0a, 0x3c});
    check((1ULL << 31) - 4, {0xcc, 0xbc, 0xe4, 0xbc, 0x15, 0xbd, 0xb4, 0x3c});
    input.seek(input.size());
    try {
        std::uint8_t value;
        input.read(&value, 1);
        throw std::logic_error("Read past EOF");
    } catch (const std::runtime_error &) {
        // A short read must report an error.
    }
    std::cout << "Checkpoint length, 2 GiB seeks and EOF passed\n";
} catch (const std::exception &e) {
    std::cerr << e.what() << '\n';
    return 1;
}
