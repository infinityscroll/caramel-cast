// SPDX-License-Identifier: Apache-2.0
#pragma once
#include "caramel.hpp"
#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <fstream>
#include <iterator>
#include <stdexcept>
#include <unordered_map>
#include <vector>
#ifdef CARAMEL_SME
#include "sme.hpp"
#endif
#include "int8.hpp"

namespace caramel {
namespace fs = std::filesystem;
using json = nlohmann::json;
using Float = std::vector<float>;
using std::string;

inline void require(bool ok, const string &why) {
    if (!ok) throw std::runtime_error(why);
}

// A narrow path.string() uses the active code page on Windows and can throw
// even for a successfully opened file whose name contains non-ASCII text.
inline string utf8_path(const fs::path &path) {
    auto text = path.u8string();
    return string(text.begin(), text.end());
}

inline json read_json(const fs::path &path) {
    std::ifstream file(path, std::ios::binary);
    require(bool(file), "Cannot open " + utf8_path(path));
    return json::parse(file);
}

inline void expand(float *dst, const uint16_t *src, size_t n) {
    for (size_t i = 0; i < n; ++i) {
        uint32_t bits = uint32_t(src[i]) << 16;
        std::memcpy(dst + i, &bits, 4);
    }
}

struct Weight {
    std::vector<int> shape;
    std::vector<uint16_t> bf;
    Float fp;
    bool packed = false;
    Int8 int8;
    size_t size() const { return fp.size() + bf.size() + int8.packed.size(); }
    void read(float *dest, size_t offset, size_t n) const {
        require(!packed && int8.packed.empty(), "Expected plain tensor");
        require(offset <= size() && n <= size() - offset, "Weight range error");
        if (!fp.empty())
            std::copy_n(fp.data() + offset, n, dest);
        else
            expand(dest, bf.data() + offset, n);
    }
};

class Weights {
    std::unordered_map<string, Weight> weights;
    fs::path embed_file;
    uint64_t embed_offset = 0;

  public:
    explicit Weights(const fs::path &path, bool acoustic = false, bool quantized = false)
        : Weights(std::ifstream(path, std::ios::binary | std::ios::ate), path, acoustic, quantized) {}
    // The AudioVAE loader supplies a verified file positioned at EOF and
    // selects only the encoder tensors, leaving the unused decoder on disk.
    Weights(std::ifstream in, const fs::path &path, bool acoustic, bool quantized,
            const string &prefix = {}) {
        require(bool(in), "Cannot open " + utf8_path(path));
        const auto bytes = static_cast<uint64_t>(in.tellg());
        require(bytes >= 8 && bytes < (4ull << 30), "Invalid file size for " + utf8_path(path));
        in.seekg(0);
        uint64_t length;
        in.read(reinterpret_cast<char *>(&length), 8);
        require(in && length < (1u << 23) && 8 + length <= bytes, "Bad safetensors header");
        string header(length, ' ');
        in.read(header.data(), length);
        auto fields = json::parse(header);
        uint64_t total = 0;
        for (const auto &[key, value] : fields.items()) {
            if (key == "__metadata__" || key.compare(0, prefix.size(), prefix) != 0) continue;
            auto &w = weights[key];
            w.shape = value.at("shape").get<std::vector<int>>();
            require(!w.shape.empty() && w.shape.size() <= 5, "Bad tensor rank: " + key);
            uint64_t n = 1;
            for (int d : w.shape) {
                require(d > 0 && d <= 1000000 && n * d <= (1u << 28), "Bad dimension: " + key);
                n *= d;
            }
            const bool bf16 = value.at("dtype") == "BF16";
            require(bf16 || value.at("dtype") == "F32", "Unsupported dtype: " + key);
            const auto &offsets = value.at("data_offsets");
            const uint64_t from = offsets.at(0), to = offsets.at(1);
            const uint64_t nbytes = n * (bf16 ? 2 : 4);
            total += nbytes;
            require(from < to && to - from == nbytes && to <= bytes - 8 - length && total <= bytes,
                    "Invalid or truncated tensor: " + key);
            // Each utterance touches only a few rows of the 301 MB text table.
            // Keep its location, and bring in only those rows during prefill.
            if (acoustic && key == "base_lm.embed_tokens.weight") {
                require(bf16 && w.shape == std::vector<int>({73448, 2048}),
                        "Unexpected token embedding");
                embed_file = fs::absolute(path);
                embed_offset = 8 + length + from;
                continue;
            }
            in.seekg(8 + length + from);
            if (bf16) {
                w.bf.resize(n);
                in.read(reinterpret_cast<char *>(w.bf.data()), nbytes);
                if (n < 65536) {
                    w.fp.resize(n);
                    expand(w.fp.data(), w.bf.data(), n);
                    std::vector<uint16_t>().swap(w.bf);
                }
                if (acoustic && !w.bf.empty() && w.shape.size() == 2 && w.shape[0] % 32 == 0 &&
                    w.shape[1] % 8 == 0 && w.shape[1] <= 4096) {
                    if (quantized) {
                        w.int8.pack(w.bf.data(), w.shape[0], w.shape[1]);
                        std::vector<uint16_t>().swap(w.bf);
                    }
#ifdef CARAMEL_SME
                    else if (have_sme()) {
                        pack_sme(w.bf, w.shape[0], w.shape[1]);
                        w.packed = true;
                    }
#endif
                }
            } else {
                w.fp.resize(n);
                in.read(reinterpret_cast<char *>(w.fp.data()), nbytes);
            }
            require(bool(in), "Failed reading " + key);
        }
    }
    void embed(float *dst, const std::vector<int> &ids) const {
        std::ifstream in(embed_file, std::ios::binary);
        require(bool(in), "Cannot read token embedding");
        std::array<uint16_t, 2048> buf;
        for (int id : ids) {
            require(id >= 0 && id < 73448, "Token outside vocabulary");
            in.seekg(embed_offset + uint64_t(id) * 4096);
            in.read(reinterpret_cast<char *>(buf.data()), 4096);
            require(bool(in), "Unexpected end of token embedding");
            expand(dst, buf.data(), 2048);
            dst += 2048;
        }
    }
    const Weight &operator[](const string &name) const {
        auto it = weights.find(name);
        require(it != weights.end(), "Missing tensor " + name);
        return it->second;
    }
    bool has(const string &name) const { return weights.count(name) != 0; }
    const Float &fp(const string &name, size_t size) const {
        const auto &w = (*this)[name];
        require(w.fp.size() == size, "Unexpected tensor size: " + name);
        return w.fp;
    }
};

class BPE {
    std::unordered_map<string, int> vocab, ranks;
    std::vector<string> specials;
    const string space = "\xe2\x96\x81";

    static size_t next_len(unsigned char c) { return c < 128 ? 1 : c < 224 ? 2 : c < 240 ? 3 : 4; }
    void chunk(std::vector<int> &out, const string &part) const {
        if (part.empty()) return;
        std::vector<string> tokens{space};
        for (size_t pos = 0; pos < part.size();) {
            string ch = part.substr(pos, next_len(part[pos]));
            pos += ch.size();
            if (ch == " ") ch = space;
            if (vocab.count(ch))
                tokens.push_back(ch);
            else
                for (unsigned char c : ch) {
                    const char *hex = "0123456789ABCDEF";
                    string byte = "<0x00>";
                    byte[3] = hex[c >> 4];
                    byte[4] = hex[c & 15];
                    tokens.push_back(byte);
                }
        }
        // Caramel's short English prompts need at most a few hundred symbols.
        while (tokens.size() > 1) {
            int best = INT32_MAX;
            size_t merge_at = 0;
            for (size_t i = 1; i < tokens.size(); ++i) {
                auto it = ranks.find(tokens[i - 1] + " " + tokens[i]);
                if (it != ranks.end() && it->second < best) {
                    best = it->second;
                    merge_at = i;
                }
            }
            if (!merge_at) break;
            tokens[merge_at - 1] += tokens[merge_at];
            tokens.erase(tokens.begin() + merge_at);
        }
        for (const auto &piece : tokens) out.push_back(vocab.at(piece));
    }
    void span(std::vector<int> &out, string s) const {
        if (!s.empty() && s.back() == ' ') s.pop_back();
        if (!s.empty() && s.front() == ' ') s.erase(s.begin());
        size_t pos = 0;
        while (pos < s.size()) {
            size_t index = string::npos;
            string match;
            for (const auto &tag : specials) {
                size_t i = s.find(tag, pos);
                if (i < index) {
                    index = i;
                    match = tag;
                }
            }
            chunk(out, s.substr(pos, index - pos));
            if (index == string::npos) return;
            out.push_back(vocab.at(match));
            pos = index + match.size();
        }
    }

  public:
    explicit BPE(const fs::path &path) {
        auto doc = read_json(path);
        const auto &model = doc.at("model");
        vocab = model.at("vocab").get<decltype(vocab)>();
        int rank = 0;
        for (const auto &rule : model.at("merges")) ranks.emplace(rule.get<string>(), rank++);
        for (const auto &tok : doc.at("added_tokens")) {
            auto piece = tok.at("content").get<string>();
            specials.push_back(piece);
            vocab[piece] = tok.at("id").get<int>();
        }
    }
    std::vector<int> operator()(const string &input) const {
        require(input.size() <= 2048, "Split long text into shorter sentences");
        std::vector<int> ids{1};
        const std::array<string, 3> pauses{"<p:200>", "<p:500>", "<p:900>"};
        string s;
        for (size_t i = 0; i < input.size();) {
            bool matched = false;
            for (size_t j = 0; j < pauses.size(); ++j) {
                if (input.compare(i, pauses[j].size(), pauses[j]) == 0) {
                    span(ids, s);
                    s.clear();
                    ids.push_back(73442 + int(j));
                    i += pauses[j].size();
                    matched = true;
                    break;
                }
            }
            if (matched) continue;
            auto bytes = next_len(static_cast<unsigned char>(input[i]));
            string symbol = input.substr(i, bytes);
            i += bytes;
            // Python reference collapses Unicode whitespace before BPE.
            static const string spaces[] = {"\u0085", "\u00a0", "\u1680", "\u2000", "\u2001",
                                            "\u2002", "\u2003", "\u2004", "\u2005", "\u2006",
                                            "\u2007", "\u2008", "\u2009", "\u200a", "\u2028",
                                            "\u2029", "\u202f", "\u205f", "\u3000"};
            const unsigned char c = symbol[0];
            bool space =
                bytes == 1 ? ((c >= 9 && c <= 13) || (c >= 28 && c <= 32))
                           : std::find(std::begin(spaces), std::end(spaces), symbol) != std::end(spaces);
            if (space) {
                if (!s.empty() && s.back() != ' ') s += ' ';
            } else
                s += symbol;
        }
        span(ids, s);
        require(ids.size() > 1, "Input cannot be empty");
        ids.push_back(101);
        return ids;
    }
};
} // namespace caramel
