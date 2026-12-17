# Origins & credit

Caramel Cast is an independent project.

* [Caramel-2 by Cloudy](https://github.com/naklecha/caramel-2/tree/f44268ee688ffb1d857c65905e0e35a5e5dd30f8) supplied the model, original MLX inference and voice profile layout. Copyright 2026 Cloudy Softwares Inc. See [NOTICE](NOTICE) and [LICENSE](LICENSE) (Apache-2.0). Model weights are downloaded separately.
* [VoxCPM2 by OpenBMB](https://github.com/OpenBMB/VoxCPM/blob/300e4260b509066151d623dc9c0aa922cf82232b/src/voxcpm/model/voxcpm2.py) provides the reference-audio conditioning design and the parent architecture (Apache-2.0).
* [Stanislav Khromov's WebGPU port of Caramel-2](https://github.com/khromov/caramel-2/tree/9bcd107931088d0be417b184c663a8b213ebb095/webgpu) supplies the WebGPU inference primitives in `src/gpu/`. These are unmodified TypeScript files from `webgpu/src/lib/caramel/`, under the [same Apache-2.0 license](https://github.com/khromov/caramel-2/blob/9bcd107931088d0be417b184c663a8b213ebb095/LICENSE). The RNG in `src/random.ts` adapts the Rust MLX-compatible implementation in `webgpu/wasm/src/rng.rs`. Its underlying algorithm follows [Apple MLX](https://github.com/ml-explore/mlx).
