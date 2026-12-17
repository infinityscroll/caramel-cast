// SPDX-License-Identifier: Apache-2.0
// A CPU implementation of Cloudy’s Caramel-2. See NOTICE.
#pragma once
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace caramel {
struct VoiceCard {
    std::string name;
    std::vector<float> latents;
    bool recording = false;
};
VoiceCard read_card(const std::filesystem::path &file);

// Creates a reusable voice from 2–12 seconds of authorized WAV audio.
// Requires only the pinned AudioVAE, never overwrites the output.
void create_card(const std::filesystem::path &wav, const std::filesystem::path &encoder,
                 const std::string &name, const std::filesystem::path &output);

struct Options {
    std::shared_ptr<const VoiceCard> card;
    std::string voice = "caramel-2-female";
    std::string tone = "normal";
    int steps = 7;
    std::uint32_t seed = 697;
    int max_patches = 4096;
};

// Return false from the callback to stop. The buffer is valid during the callback.
using Sink = std::function<bool(const float *, std::size_t)>;
constexpr int sample_rate = 48000;
constexpr int samples_per_patch = 7680;
std::vector<int> encode(const std::filesystem::path &weights, const std::string &text);

class Model {
    struct Impl;
    std::unique_ptr<Impl> impl_;

  public:
    explicit Model(const std::filesystem::path &weights, std::filesystem::path voices = {},
                   bool int8 = false);
    ~Model();
    // Returns true for normal completion and false on cancellation or length limit.
    bool speak(const std::string &text, const Options &options, const Sink &sink) const;
};
} // namespace caramel
