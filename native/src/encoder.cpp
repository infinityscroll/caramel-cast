// SPDX-License-Identifier: Apache-2.0
#include "encoder.hpp"
#include <cstdio>

namespace caramel {
namespace {
Weights read_encoder(const fs::path &file) {
    constexpr size_t size = 376889948;
    constexpr const char *digest = "36486f05e5c841139f9a3c6b33d7d84d61e2b85f7ce154bd668a7bc6b5eebdf5";
    std::ifstream in(file, std::ios::binary | std::ios::ate);
    require(bool(in), "Cannot open AudioVAE " + utf8_path(file));
    require(uint64_t(in.tellg()) == size, "Expected the full pinned AudioVAE safetensors file");
    in.seekg(0);
    auto hash = sha256_stream(size, [&](uint8_t *dst, size_t bytes) {
        in.read(reinterpret_cast<char *>(dst), bytes);
        require(bool(in), "Could not read AudioVAE");
    });
    string hex;
    for (uint8_t b : hash) {
        hex += "0123456789abcdef"[b >> 4];
        hex += "0123456789abcdef"[b & 15];
    }
    require(hex == digest, "AudioVAE checksum mismatch");
    return Weights(std::move(in), file, false, false, "encoder.");
}

void save_exclusive(const fs::path &path, const recording::Bytes &data) {
    // Recheck exclusivity atomically when opening, even if the output was
    // created by another process during encoding.
#ifdef _WIN32
    std::FILE *file = nullptr;
    _wfopen_s(&file, path.c_str(), L"wbx");
#else
    auto file = std::fopen(path.c_str(), "wbx");
#endif
    require(file != nullptr, "Cannot create a new file at " + utf8_path(path));
    size_t written = std::fwrite(data.data(), 1, data.size(), file);
    if (std::fclose(file) || written != data.size()) {
        std::error_code ec;
        fs::remove(path, ec);
        throw std::runtime_error("Failed writing voice card");
    }
}
} // namespace

void create_card(const fs::path &wav, const fs::path &encoder, const string &name,
                 const fs::path &output) {
    validate_label(name);
    string filename = utf8_path(output.filename());
    for (auto &c : filename)
        if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
    require(filename.size() >= 9 && filename.compare(filename.size() - 9, 9, ".cast.wav") == 0,
            "Choose an output ending in .cast.wav");
    require(!fs::exists(output), "Output exists. Choose a new file with -o.");
    const auto mono = recording::read(wav);
    const auto latents = recording::encode_audio(read_encoder(encoder), mono);
    save_exclusive(output, recording::pack(name, latents, mono));
}
} // namespace caramel
