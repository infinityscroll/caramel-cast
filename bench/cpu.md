# Portable CPU measurements

With the same card, line, seed and steps, the register-blocked matrix product reduced render time from **168.0 to 49.7 seconds** on Captain. Ada went from **77.5 to 26.9 seconds**. This is a useful improvement on the portable CPU path. Both renders still ran far below real time.

| Input | Steps | Audio | Before | Blocked | Time ratio | First PCM before → blocked |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Captain](../docs/captain.cast.wav) | 10 | 3.52 s | 168.031 s | 49.6561 s | 3.38× | 17.809 → 4.290 s |
| [Ada](../public/voices/ada.cast.wav) | 7 | 2.24 s | 77.4526 s | 26.8628 s | 2.88× | 13.956 → 5.267 s |

## What changed

The [portable float kernel](../native/src/math.hpp) reuses input and weight vectors for several independent dot products. AArch64 computes a 4 × 4 tile and x86-64 computes 2 × 4. A one-row version handles leftover rows. Unusual widths still use the scalar loop. The change applies to compatible Clang and GCC builds without an external BLAS. Apple Accelerate and OpenBLAS continue to use their own matrix multiplication. The [numerical checks](../native/tests/kernels.cpp) include 105 float shapes, guarded output strides and double-precision references.

## How to read the figures

- One timing per cell on one Apple M5 host. The ARM64 Linux guest ran the Alpine 6.18.60 kernel with 2 vCPUs and 6 GiB of RAM. It ran AArch64 code directly under virtualization. Each CLI used one CPU thread. Other work was running on the host. These results measure two short utterances and provide no confidence intervals.
- Both builds used Zig 0.14.1, target `aarch64-linux-musl`, `-mcpu=baseline -O3 -DNDEBUG -ffp-contract=fast`, no OpenMP and no external BLAS. Both read the [original BF16 files](../models.json). The baseline was `5b544074e64a04e0da9a22e5ab066096cba4b1de`. The initial comparison isolated the matrix change. Captain ran baseline first. Ada ran optimized first.
- Elapsed time starts after model loading and includes conditioning on the WAV, generating the line and writing the result. First PCM is the first 160 ms callback. The ratio is baseline elapsed time divided by optimized elapsed time. The [WebGPU and MLX benchmarks](README.md) use warm engines and more prompts.
- The new order of floating-point additions changes samples. Local Whisper base.en returned the same words on both sides of each comparison, with “twenty” written as “20”. This check says little about timbre. A subsequent build with 64-bit checkpoint reads reproduced both optimized WAVs byte for byte. That separate run in a 1-vCPU VM took 49.58 s and 23.05 s.
- An additional 7-step test used an Ada card produced by the x86-64 CPU encoder from the [synthetic clip](../docs/examples.md), SHA-256 `01cad0c507d70531445177af7daaaa1a717c61541ead11ab16129b94e1537c2d`. Times were 85.6679 s and 24.8518 s for 2.24 s of speech. Different floating-point backends can produce slightly different cards from the same recording.

## Cross-platform checks

The ARM64 Linux release CLI opened [the editable WAV](../docs/saturn.take.wav), extracted the Captain card and produced the same 3.52-second WAV as the optimized measurement. Both the Linux and Windows x86-64 CLIs created the Ada card with digest `01cad0…` above, and extracted the Captain from the editable file. These checks used QEMU user emulation in the ARM guest, plus Wine for Windows.

After fixing the Windows file reader to use 64-bit offsets, an x64 Windows build loaded the original model and synthesized “Good morning.” from the x86 Ada card under Wine and QEMU. That speech test preceded the addition of the editable file reader. The line used seven steps and seed 123. The process exited successfully, wrote 76,800 samples and local Whisper base.en returned both words. There is an audible vocalization before the words, also present with the same inputs on macOS. This is a functional check under emulation. Native Windows performance and Linux x86-64 synthesis remain untested.

## Repeat the comparison

From the repository root on a Unix host with Zig 0.14.1 and CMake, extract a separate copy of the old sources and use the same toolchain for both builds. Use a new output directory. The commands below require a Git checkout with the baseline commit.

```sh
mkdir -p bench-output/before
git archive 5b54407 native | tar -x -C bench-output/before
cp native/cmake/cross.sh bench-output/before/native/cmake/
sh bench-output/before/native/cmake/cross.sh linux-arm64 bench-output/before-build
sh native/cmake/cross.sh linux-arm64 bench-output/after-build
```

Run the two binaries on ARM64 Linux, with the repository, `bench-output` and the five verified speech files under `weights`. The last two commands use the same cards as the table. Run with a quiet machine and repeat with fresh paths for a distribution.

```sh
for build in before after; do
  cli="bench-output/$build-build/caramel"
  "$cli" --weights weights --card docs/captain.cast.wav --steps 10 --seed 123 \
    -o "bench-output/$build-captain.wav" "If you look to your left, you'll see the rings of Saturn."
  "$cli" --weights weights --card public/voices/ada.cast.wav --steps 7 --seed 123 \
    -o "bench-output/$build-ada.wav" "The train leaves in twenty minutes."
done
```
