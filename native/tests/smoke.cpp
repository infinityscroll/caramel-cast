// SPDX-License-Identifier: Apache-2.0
#include "../src/caramel.hpp"
#include <algorithm>
#include <cmath>
#include <iostream>
#include <stdexcept>

int main(int argc, char **argv) try {
    if (argc < 2) throw std::invalid_argument("Provide a weights directory");
    auto ids = caramel::encode(argv[1], "Go!<p:200>Hello ... <p:500> how  are\tyou?");
    const std::vector<int> expected{1,  4395,  73,   73442, 21045, 59320, 72, 72,
                                    72, 73443, 1980, 1502,  1449,  74,    101};
    if (ids != expected) throw std::runtime_error("Tokenizer drift");
    caramel::Options opts;
    if (argc >= 3 && argv[2][0])
        opts.card = std::make_shared<caramel::VoiceCard>(caramel::read_card(argv[2]));
    caramel::Model engine(argv[1]);
    int chunks = 0;
    float peak = 0;
    auto sink = [&](const float *samples, size_t n) {
        ++chunks;
        if (n != caramel::samples_per_patch) throw std::runtime_error("Wrong sample count");
        for (size_t i = 0; i < n; ++i) {
            if (!std::isfinite(samples[i]) || std::abs(samples[i]) > 1)
                throw std::runtime_error("Invalid audio");
            peak = std::max(peak, std::abs(samples[i]));
        }
        return chunks < 6;
    };
    if (engine.speak("The last train leaves at midnight. Don't be late.", opts, sink) || chunks != 6)
        throw std::runtime_error("Cancellation failed");
    if (peak < 1.e-5f) throw std::runtime_error("Only silence");
    std::cout << "Tokenizer and stream passed, peak " << peak << '\n';
} catch (const std::exception &e) {
    std::cerr << e.what() << '\n';
    return 1;
}
