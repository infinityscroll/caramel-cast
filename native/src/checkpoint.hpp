// SPDX-License-Identifier: Apache-2.0
#pragma once
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <string>

namespace caramel {
// The original acoustic file is 2,201,743,416 bytes. Some Windows C++
// libraries implement filebuf with fseek/ftell, whose long offsets wrap
// before the last tensor. Keep an explicitly 64-bit cursor on the same
// handle for verification, random access and lazy embedding reads.
class Checkpoint {
    std::unique_ptr<std::FILE, decltype(&std::fclose)> file_{nullptr, &std::fclose};
    std::uint64_t size_ = 0;

  public:
    explicit Checkpoint(const std::filesystem::path &path) {
#ifdef _WIN32
        std::FILE *raw = nullptr;
        _wfopen_s(&raw, path.c_str(), L"rb");
        file_.reset(raw);
#else
        file_.reset(std::fopen(path.c_str(), "rb"));
#endif
        if (!file_) {
            const auto text = path.u8string();
            throw std::runtime_error("Cannot open " + std::string(text.begin(), text.end()));
        }
#ifdef _WIN32
        auto end = _fseeki64(file_.get(), 0, SEEK_END) ? -1 : _ftelli64(file_.get());
#else
        static_assert(sizeof(off_t) >= 8, "Use a toolchain with large file support");
        auto end = ::fseeko(file_.get(), 0, SEEK_END) ? -1 : ::ftello(file_.get());
#endif
        if (end < 0) throw std::runtime_error("Cannot determine checkpoint size");
        size_ = static_cast<std::uint64_t>(end);
        seek(0);
    }

    std::uint64_t size() const { return size_; }

    void seek(std::uint64_t offset) {
        if (offset > size_) throw std::runtime_error("Offset beyond checkpoint");
#ifdef _WIN32
        int status = _fseeki64(file_.get(), static_cast<std::int64_t>(offset), SEEK_SET);
#else
        int status = ::fseeko(file_.get(), static_cast<off_t>(offset), SEEK_SET);
#endif
        if (status) throw std::runtime_error("Failed seeking checkpoint");
    }

    void read(void *dst, std::size_t bytes) {
        if (std::fread(dst, 1, bytes, file_.get()) != bytes)
            throw std::runtime_error("Failed reading checkpoint");
    }
};
} // namespace caramel
