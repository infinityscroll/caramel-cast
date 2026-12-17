# Caramel voice cards v1

A `.cast.wav` plays the reference recording in a normal WAV player. A compatible synthesizer can also read the speaker features at the end. The format is designed for short, single-speaker references. It includes no decoder, code, executable prompt, file path or model weights.

**Sharing this file shares a reusable voice.** The reference waveform is audible. Features can drive new speech. The digest covers the whole file for integrity. It provides no authentication, access control, proof of origin, or evidence that a person granted permission. Always ask first. A plain take export omits the extra chunk. Audio itself can still be used as a reference by other tools.

## Wire layout

All scalars are little-endian. The length limit is 1,600,000 bytes. The parser accepts a single canonical layout. This is a strict subset of WAVE so a reader can reject malformed files before allocating inference buffers. The filename extension is a hint only.

| Offset | Type | Value |
| ---: | --- | --- |
| 0 | 4 ASCII | `RIFF` |
| 4 | u32 | File length minus 8 |
| 8 | 8 ASCII | `WAVEfmt `, including the space |
| 16 | u32 | 16 |
| 20 | u16 × 2 | Linear PCM 1, mono 1 |
| 24 | u32 × 2 | 48,000 samples/s, 96,000 bytes/s |
| 32 | u16 × 2 | Block alignment 2, 16 bits |
| 36 | 4 ASCII | `data` |
| 40 | u32 | D = N × 7,680 × 2 |
| 44 | i16[] | N × 7,680 preview samples |

The final chunk begins at C = 44 + D. Offset in the table below is relative to C.

| Offset | Type | Value |
| ---: | --- | --- |
| 0 | 4 ASCII | `cAST` |
| 4 | u32 | Length of remaining body, excluding these first 8 bytes |
| 8 | 4 ASCII | `C2V1` |
| 12 | u16 | N = 4–100 patches, each 160 ms |
| 14 | u16 | B = 1–144 bytes in the UTF-8 label |
| 16 | u32 | 0 for a designed latent reference, 1 for features encoded from a clip. The clip may itself be synthetic. |
| 20 | u32 | Reserved, must be 0 |
| 24 | B bytes | 1–36 Unicode scalar values. Reject leading or trailing whitespace, slashes, backslashes, and Unicode categories Cc, Cf and Cs. |
| 24 + B | 0 or 1 byte | If B is odd, insert exactly one zero byte |
| P = 24 + B + (B mod 2) | BF16[] | N × 4 × 64, row major with channel fastest |
| P + N × 512 | 32 bytes | SHA-256 of all preceding bytes, including finalized length fields |

No trailing data is allowed. Reject nonfinite latent values, magnitudes above 256 and summed squares below 10⁻⁶. Encode features using round-to-nearest, ties-to-even from IEEE binary32. Convert floating PCM by flooring `sample × 32768 + 0.5` and saturating to [-32768, 32767]. Read by dividing by 32768. Preserve the original RIFF stream when copying a card. Editing or transcoding can remove the chunk or invalidate its checksum.

The recording UI accepts **2–12 seconds**. It downmixes and resamples to 16 kHz mono, then pads the end to a 2,560-sample boundary. Each block maps to four 64-channel AudioVAE frames and 7,680 preview samples at 48 kHz. Each second costs 96,000 PCM bytes plus 3,200 bytes of speaker features. The entire [Ada example](../public/voices/ada.cast.wav) is 523,880 bytes for 5.28 seconds.

## Turning features into speech

[Caramel-2](https://github.com/naklecha/caramel-2) ships stock speaker caches. Cast reconstructs an equivalent layout for a new speaker using the [VoxCPM2 conditioning path](https://github.com/OpenBMB/VoxCPM/blob/300e4260b509066151d623dc9c0aa922cf82232b/src/voxcpm/model/voxcpm2.py).

1. Use the AudioVAE encoder's mean projection to obtain the patches. This is the only stage that needs the separate encoder file. The decoder in the original Caramel release produces speech.
2. Encode each patch with the existing feature encoder. Project to the language model width. Insert the reference start and end token embeddings, IDs 103 and 104.
3. Run causal prefill in the 14-layer base stack. Apply finite scalar quantization only to the audio positions. Concatenate with the zero-padded audio embeddings, project and prefill the four-layer residual stack.
4. Keep the two sets of keys and values as a prefix. Synthesize a new script after this prefix. Cast remembers the most recent prefix in the browser engine. Exported `.safetensors` files contain `cast.bk`, `cast.bv`, `cast.rk`, `cast.rv` and `cast.vec`. The last tensor is a normalized summary of the stronger reference frames used for candidate scoring. Treat the exported cache like the card itself.

Card bytes can travel across runtimes and checkpoints. A compiled prefix also depends on the model weights and precision, so regenerate it from the card when switching models. Audio varies by runtime, numerical precision and seed.

See [TypeScript](../src/card.ts), [browser prefix](../src/prefix.ts), [Python](../python/voice_card.py) and the [native port](../native/README.md).
