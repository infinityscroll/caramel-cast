# Origins and credit

Caramel Cast is an independent project. The repository includes inference code and synthetic samples. The full Caramel-2 checkpoints download separately. The PDF lab ships its own small model.

## Speech

- [Caramel-2 by Cloudy](https://github.com/naklecha/caramel-2/tree/f44268ee688ffb1d857c65905e0e35a5e5dd30f8) supplies the model, inference design and profile layout. Copyright 2026 Cloudy Softwares Inc. [NOTICE](NOTICE) and [LICENSE](LICENSE) apply. The Python reference engine and pinned requirements in `python/caramel.py` and `python/requirements.txt` come from that revision. Cast's custom voices, calibration and packing code sit alongside the reference engine.
- [OpenBMB VoxCPM2](https://github.com/OpenBMB/VoxCPM/blob/300e4260b509066151d623dc9c0aa922cf82232b/src/voxcpm/model/voxcpm2.py) is the parent architecture. Cast implements its reference-audio conditioning path and [AudioVAE encoder](https://github.com/OpenBMB/VoxCPM/blob/300e4260b509066151d623dc9c0aa922cf82232b/src/voxcpm/modules/audiovae/audio_vae_v2.py). The encoder comes from [hahihula's safetensors conversion](https://huggingface.co/hahihula/VoxCPM2-audiovae-safetensors) of the [original checkpoint](https://huggingface.co/openbmb/VoxCPM2/tree/7936080b41163874f38610f46f438e2c0757f9fd). Both use Apache-2.0.
- [Stanislav Khromov's Caramel-2 WebGPU port](https://github.com/khromov/caramel-2/tree/9bcd107931088d0be417b184c663a8b213ebb095/webgpu) supplies the TypeScript primitives in `src/gpu` under [Apache-2.0](https://github.com/khromov/caramel-2/blob/9bcd107931088d0be417b184c663a8b213ebb095/LICENSE). Cast changes `model.ts` to support the calibrated solver and word timing. `sampler.ts` is new. `src/random.ts` adapts the Rust implementation in `webgpu/wasm/src/rng.rs` following [Apple MLX](https://github.com/ml-explore/mlx) ([MIT](native/LICENSE.mlx)). The browser's Compact option uses [Khromov's INT8 checkpoint](https://huggingface.co/skhromov/caramel-2-int8). [models.json](models.json) records exact revisions, file sizes and digests.
- The four built-in references and the Captain walkthrough clip use blended [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) voices with [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.1). Caramel-2 reads each second line. See the [demo recipe](docs/examples.md).
- The CPU port credits [nlohmann/json](native/include/nlohmann/LICENSE.MIT), Apple MLX and Cloudy in [native](native/README.md). The PDF experiment includes its own [NOTICE](lab/pdf/NOTICE).

## Talking PDFs

- [Voice.pdf](lab/voice/README.md) embeds [TinyVoice](lab/voice/engine/README.md), a new model learned from Muhammed Nazeem’s [tiny-voca](https://huggingface.co/n4ze3m/tiny-voca/tree/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600). The [model notice](lab/voice/engine/NOTICE) and [licenses](lab/voice/CREDITS.txt) include the Dizione and CMUdict credits. The PDF and its reader retain those notices.
- [Mozilla PDF.js](https://github.com/mozilla/pdf.js) and [QuickJS](https://bellard.org/quickjs/) run the PDF forms. The [reader build](lab/voice/build.mjs) adapts the module loaders for local files, includes the Apache and MIT license texts and preserves the original sandbox code.
- The [digits experiment](lab/pdf/README.md) includes Cloudy’s [Caramel-2 notice](lab/pdf/NOTICE). The [Mac reader](lab/reader/) uses system frameworks and the native Cast engine.

## Browser bundle

- [@noble/hashes](https://github.com/paulmillr/noble-hashes) verifies multi-gigabyte files incrementally. [MIT license](LICENSE.noble).
- [pdf-lib](https://github.com/Hopding/pdf-lib) creates and reads script sheets. [Licenses for pdf-lib and its dependencies](LICENSE.pdf-lib.txt).
- [Geist](https://fontsource.org/fonts/geist) and [Fraunces](https://fontsource.org/fonts/fraunces) are distributed via Fontsource. [Geist license](LICENSE.geist) and [Fraunces license](LICENSE.fraunces).

The standalone HTML includes the applicable credit and license texts under Guide. Keep the notices when redistributing the project or a standalone build.
