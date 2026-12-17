# Caramel Cast on a CPU

Turn a short WAV into a playable `voice.cast.wav` with the C++17 CLI. Give the same binary a card and a new line. It reconstructs the speaker, runs [Cloudy’s Caramel-2](https://github.com/naklecha/caramel-2) on the CPU and returns 48 kHz speech. Both stock voices work too. Creation and synthesis run locally without Python, a GPU or a web server.

## Build

Run these commands from `native/`. You need CMake 3.20+ and a 64-bit little-endian target with a C++17 toolchain. All source dependencies are included. Creating a card needs the 377 MB AudioVAE. Speaking needs the 2.4 GB Caramel-2 files and a few GB of available memory. Each mode can run independently.

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release --parallel
ctest --test-dir build -C Release --output-on-failure
```

On Windows, open an x64 Visual Studio developer shell and use the same CMake commands. For a Visual Studio generator, add `-A x64` to the first command to target x64 explicitly. The executable is `.\build\Release\caramel.exe`. With Unix Makefiles or Ninja it is `./build/caramel`.

| Target | Status |
| --- | --- |
| macOS arm64 | Card creation, import and speech tested on an Apple M5. Accelerate is enabled by default. Compatible systems can use runtime-checked ARM SME kernels. |
| Linux arm64 | Creation, inspection and speech synthesis passed in an Alpine VM on Apple silicon. [Timings and reproducible inputs](../bench/cpu.md). |
| Linux x64 | The static musl binary created and inspected a card under QEMU user emulation on Linux. Kernel, tokenizer and file tests ran under emulation. The [GitHub Linux runner](https://github.com/infinityscroll/caramel-cast/actions/runs/50021219469) also built the source, passed the offline tests and inspected the example card. Native x86-64 speech remains unverified. |
| Windows x64 | Zig 0.14.1, GNU ABI. Under Wine and QEMU the CLI created a card, opened the editable Saturn WAV, read a Unicode path and tokenized an English line. Numerical tests and a read beyond 2 GiB passed. A build of the same speech engine just before adding editable WAV import also rendered “Good morning.” The [native Windows CI job](https://github.com/infinityscroll/caramel-cast/actions/runs/50021219469) built with MSVC, passed the offline tests and inspected the Ada card. Full speech on native Windows remains unverified. |

The portable Linux and Windows builds use Zig 0.14.1, baseline CPU instructions and no OpenMP runtime or OpenBLAS. They favor compatibility. Generating speech can take considerably longer than the duration of the output.

On a CPU with AVX2 and FMA, add `-DCARAMEL_AVX2=ON` when configuring for x86-64. This creates a binary that **requires** those instructions. OpenMP is used when available. For faster float matrix products on Windows or Linux you can install OpenBLAS and configure with `-DCARAMEL_OPENBLAS=ON`.

## Make a card

Use a clear, single-speaker WAV of **2–12 seconds**. Confirm `--permission` only when you have permission to create and reuse this voice. Anyone with the card can play the recording and generate new speech with it.

```sh
cmake -DENCODER_ONLY=ON -P cmake/fetch.cmake
./build/caramel --create clip.wav --name River --permission -o river.cast.wav
./build/caramel --inspect river.cast.wav
```

On Windows, replace `./build/caramel` with `.\build\Release\caramel.exe` when using a Visual Studio generator. If you have the full pinned file, skip the download and pass `--encoder path/to/audiovae.safetensors`. The default is `audiovae.safetensors` under `--weights`. The loader verifies all 376,889,948 bytes on every import from a recording. It rejects partial or altered files. Choose a fresh output name ending in `.cast.wav`.

The reader accepts uncompressed RIFF WAV with 1–8 channels at 8–192 kHz. It supports PCM8/16/24/32 and IEEE float32/64. It mixes to mono, uses a Kaiser-windowed low-pass filter for resampling, and feeds 16 kHz PCM to the AudioVAE mean encoder. The card contains a 48 kHz preview of the reference, padded to the next 160 ms boundary, and the matching BF16 features.

## Use a card

Keep the original `.cast.wav` or `.take.wav` intact. An audio editor may discard the embedded voice chunk. Inspecting either works without weights. For example, `./build/caramel --inspect ../docs/saturn.take.wav` reports the 5.12-second Captain recording. Use the same file with `--card` to speak new words. The CLI verifies both container checksums and extracts only the speaker. It ignores the saved script and browser settings.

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

Link the `caramel_core` target with CMake. For an authorized WAV, call `caramel::create_card("clip.wav", "weights/audiovae.safetensors", "River", "river.cast.wav")`. Creation works without constructing a speech model. The example below keeps one model loaded. The callback receives 48 kHz mono floats and can return `false` to cancel at a patch boundary.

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

The default tests run offline without weights. They cover recording bounds, WAV parsing, resampling against a SciPy reference, AudioVAE filter normalization and causal convolutions, card serialization, Unicode labels, malformed inputs, the noise seed, 28 INT8 shapes, 105 float products, three projection widths and CLI behavior. The kernel tests inherit the same CPU backends as the library. To exercise the full model and callback cancellation, configure with `-DCARAMEL_TEST_WEIGHTS=/absolute/path/to/weights` and optionally `-DCARAMEL_TEST_CARD=/absolute/path/to/voice.cast.wav`, then repeat the build and CTest commands.

With the pinned model on disk you can also run `./build/caramel-checkpoint weights/model.safetensors`. It checks the 2,201,743,416-byte file length, seeks across 2 GiB and checks the final eight bytes and short reads. The file is never rewritten. This catches 32-bit offsets in Windows standard libraries before a full render.

To test actual card creation, inspection and overwrite refusal, configure with `-DCARAMEL_TEST_ENCODER=/path/to/audiovae.safetensors` and `-DCARAMEL_TEST_WAV=/path/to/authorized.wav`. Rerun the build and CTest commands. A separate comparison using synthetic Ada, Oak and Rue recordings on an Apple M5 gave cosine similarity above 0.999996 between the native and MLX BF16 latent vectors for all three cards. Preview samples differed by at most one PCM16 unit. These checks measure numerical agreement on the three inputs. They do not measure voice similarity on new speech.

For a build without Accelerate, SME or OpenMP, set `-DCARAMEL_ACCELERATE=OFF -DCARAMEL_SME=OFF -DCARAMEL_OPENMP=OFF`. The default offline tests and a full-model Ada card smoke test passed on an Apple M5. The unaccelerated build separately passed the offline tests.

## Cross-compile the portable CLIs

From `native/` on a Unix host with CMake and Zig 0.14.1 on PATH, run any of the following. Each command creates an independent Release build in `build/<platform>/`. The target uses baseline CPU features. A second argument overrides the build directory.

```sh
sh cmake/cross.sh windows-x86_64
sh cmake/cross.sh linux-x86_64
sh cmake/cross.sh linux-arm64
```

Run the built programs on a matching system. The script compiles the tests and never downloads checkpoints. For a faster build tuned to the local processor, see the native CMake options above.

## Package a CLI

From `native/` in the full checkout, bundle a release executable with the synthetic Ada card, offline guide, model fetch script, licenses and SHA-256 checksums. The archive excludes model weights.

```sh
cmake -DBINARY=build/caramel -DPLATFORM=macos-arm64 -DDIR=kits -P cmake/package.cmake
```

Choose `macos-arm64`, `linux-arm64`, `linux-x86_64` or `windows-x86_64` and point `BINARY` at the actual executable. Use a fresh directory. For a Zig cross-build, add `-DZIG_DIR=/path/to/zig` to include the C and C++ runtime notices. Add a quoted `-DSTATUS=...` to document runtime requirements and which tests ran on this binary. Include any additional dependency notices required by your build.

The recording encoder implements [OpenBMB's AudioVAE](https://github.com/OpenBMB/VoxCPM/blob/300e4260b509066151d623dc9c0aa922cf82232b/src/voxcpm/model/audiovae/audio_vae_v2.py) using [hahihula's safetensors conversion](https://huggingface.co/hahihula/VoxCPM2-audiovae-safetensors).

The model and pipeline come from [Cloudy](https://cloudy.so), distilled from [OpenBMB VoxCPM2](https://github.com/OpenBMB/VoxCPM). This directory contains an independent CPU implementation with Caramel Cast conditioning. See [NOTICE](NOTICE) and [Apache-2.0](LICENSE). The random number layout follows [Apple MLX](https://github.com/ml-explore/mlx/tree/v0.32.5) ([MIT](LICENSE.mlx)). JSON parsing uses [nlohmann/json v3.12.0](https://github.com/nlohmann/json/releases/tag/v3.12.0) ([MIT](include/nlohmann/LICENSE.MIT)). Model weights are downloaded separately.
