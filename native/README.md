# Caramel Cast on a CPU

Give the C++17 CLI a playable `voice.cast.wav` and a new line. It reconstructs the speaker, runs [Cloudy’s Caramel-2](https://github.com/naklecha/caramel-2) on the CPU and returns 48 kHz speech. The same binary handles both stock voices. Inference runs offline without Python, a GPU, a web server or a conversion step.

## Build

Run these commands from `native/`. You need CMake 3.20+ and a 64-bit little-endian target with a C++17 toolchain. All source dependencies are included. Allow 2.4 GB for model files and a few GB of free memory for inference.

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release --parallel
ctest --test-dir build -C Release --output-on-failure
```

On Windows, open an x64 Visual Studio developer shell and use the same CMake commands. For a Visual Studio generator, add `-A x64` to the first command to target x64 explicitly. The executable is `.\build\Release\caramel.exe`. With Unix Makefiles or Ninja it is `./build/caramel`.

| Target | Status |
| --- | --- |
| macOS arm64 | Speech and card import tested on an Apple M5. Accelerate is enabled by default. Compatible systems can use runtime-checked ARM SME kernels. |
| Windows x64 | Cross-compiled the CLI, library and test executables with Zig 0.14.1 using the GNU ABI. MSVC compilation and native Windows execution remain unverified. |
| Linux x64 | Cross-compiled the CLI, library and test executables with Zig 0.14.1 using musl. The baseline CLI, card handling, tokenizer and numerical tests ran under [Blink emulation](https://github.com/jart/blink/tree/6a207578f0bf27f74ddc41ec86f014fab472eeb2). Native Linux speech generation remains unverified. |

Both cross-builds covered baseline x86-64 and AVX2/FMA. They used the standalone CPU implementation without an OpenMP runtime or OpenBLAS.

On a CPU with AVX2 and FMA, add `-DCARAMEL_AVX2=ON` when configuring for x86-64. This creates a binary that **requires** those instructions. OpenMP is used when available. For faster float matrix products on Windows or Linux you can install OpenBLAS and configure with `-DCARAMEL_OPENBLAS=ON`.

## Use a card

Keep the original `.cast.wav` intact. An audio editor may discard the embedded voice chunk. Inspecting a card works without weights.

```sh
./build/caramel --inspect voice.cast.wav

# Fetch and verify the five original checkpoint files once, about 2.4 GB.
# Skip this if you already have them. Use --weights to point to that directory.
cmake -DDIR=weights -P cmake/fetch.cmake

./build/caramel --weights weights --card voice.cast.wav --steps 10 --seed 123 \
  -o new-line.wav "Someone left a small blue envelope on the kitchen table."
```

With the Visual Studio generator, use this PowerShell command after fetching weights. The Windows CLI accepts Unicode arguments through the wide-character entry point.

```powershell
.\build\Release\caramel.exe --card voice.cast.wav --steps 10 -o line.wav "I found your note."
```

Only use voices you created or have permission to use. Treat a card as reusable voice data. A checksum detects accidental changes and does not establish ownership or consent.

## Stock voices and streaming

```sh
./build/caramel --voice male --tone happy -o surprise.wav "Wait, hold on... you actually got the apartment?"
./build/caramel --int8 --voice female -o train.wav "The last train leaves at midnight. Don't be late."

# Optional live playback with ffplay. Diagnostics stay on stderr.
./build/caramel --raw "Hey. <p:500> Is this thing on?" | ffplay -nodisp -autoexit -f s16le -ar 48000 -ch_layout mono -
```

- `--raw` writes little-endian signed 16-bit mono PCM in 7,680-sample chunks. `-o FILE` writes a WAV. By default the output is `speech.wav`. Choose a new filename for each take.
- `--tone` accepts `normal`, `thinking`, `happy`, `excited`, `serious` or `shout`. Use `<p:200>`, `<p:500>` and `<p:900>` for suggested pauses. Short English lines work best.
- `--steps` defaults to 7 for streaming. Try 10 or 16 for quality. `--seed` defaults to 697.
- `--int8` optionally quantizes large acoustic projections and activations to 8 bits in memory. The original checkpoint stays intact. This lowers memory use and can change pronunciation. Default precision is preferable when fidelity matters.
- `--voices custom.safetensors --voice cast` reads a precomputed speaker with `cast.bk`, `cast.bv`, `cast.rk` and `cast.rv`. Use the Python export command to create this format.
- `--max-patches` sets a hard cap in units of 160 ms. Exit status 2 means the limit was reached and the audio may be truncated. Errors return 1.
- This implementation renders a single take directly from the streaming vocoder. It omits candidate ranking, loudness mastering and Opus processing. The timing report separates model load from inference. First audio includes card conditioning, if any. RTF is wall seconds per second of output. Throughput depends on CPU and load.

## Embed it

Link the `caramel_core` target with CMake. The example below keeps one model loaded. The callback receives 48 kHz mono floats and can return `false` to cancel at a patch boundary.

```cpp
#include "caramel.hpp"

void read_line(caramel::Model &model, const std::string &line, const caramel::Sink &play) {
    caramel::Options options;
    options.card = std::make_shared<caramel::VoiceCard>(caramel::read_card("voice.cast.wav"));
    options.steps = 10;
    model.speak(line, options, play);
}

// Create once with caramel::Model model("weights");
// Keep the checkpoint files accessible while the model is in use.
```

The native reader validates the canonical C2V1 RIFF layout, SHA-256, UTF-8 label and bounded BF16 patch data before conditioning. It encodes each patch, adds reference tokens 103 and 104, then rebuilds the base and residual attention caches for the prompt. The preview audio is never sent to an external service. Ordinary WAVs contain no conditioning data and are rejected.

## Verify

The default tests run offline without weights. They cover the card format, Unicode name boundaries, malformed inputs, the noise seed, 28 matrix shapes, three float projection widths and CLI behavior. The kernel tests inherit the same CPU backends as the library. To exercise the full model and callback cancellation, configure with `-DCARAMEL_TEST_WEIGHTS=/absolute/path/to/weights` and optionally `-DCARAMEL_TEST_CARD=/absolute/path/to/voice.cast.wav`, then repeat the build and CTest commands.

For a build without Accelerate, SME or OpenMP, set `-DCARAMEL_ACCELERATE=OFF -DCARAMEL_SME=OFF -DCARAMEL_OPENMP=OFF`. The default offline tests and a full-model Ada card smoke test passed on an Apple M5. The unaccelerated build separately passed the offline tests.

The model and pipeline come from [Cloudy](https://cloudy.so), distilled from [OpenBMB VoxCPM2](https://github.com/OpenBMB/VoxCPM). This directory contains an independent CPU implementation with Caramel Cast conditioning. See [NOTICE](NOTICE) and [Apache-2.0](LICENSE). The random number layout follows [Apple MLX](https://github.com/ml-explore/mlx/tree/v0.32.5) ([MIT](LICENSE.mlx)). JSON parsing uses [nlohmann/json v3.12.0](https://github.com/nlohmann/json/releases/tag/v3.12.0) ([MIT](include/nlohmann/LICENSE.MIT)). Model weights are downloaded separately.
