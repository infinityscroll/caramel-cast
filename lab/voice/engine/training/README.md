# Reproducing the student

Building the bundle from the included checkpoint is offline and deterministic. Retraining is optional. It uses two Python 3.12 environments, an Apple Silicon Mac for MLX and about 500 MB of intermediate labels. Run from the parent of this folder. Choose an empty work directory for labels and checkpoints.

```sh
python3.12 -m venv .venv-labels
.venv-labels/bin/python -m pip install numpy==2.5.5 onnx==1.23.2 onnxruntime==1.32.0
.venv-labels/bin/python training/teacher.py

python3.12 -m venv .venv-train
.venv-train/bin/python -m pip install numpy==2.2.6 mlx==0.32.5
.venv-train/bin/python training/train.py
.venv-train/bin/python build.py --weights student.npz --out retrained.js
node eval/assess.cjs retrained.js assessment
```

By default, the first script fetches the [pinned ONNX teacher](https://huggingface.co/n4ze3m/tiny-voca/blob/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600/onnx/model.onnx) to `teacher.onnx`. Supply `--model /path/to/model.onnx` to use an existing file. The script checks its SHA-256, extracts duration, pitch, harmonic and noise features upstream of the waveform code and prunes the unused graph. It writes 34 batches of 200 examples into `labels0/`. Training writes `student.npz` in the working directory. The included original stays at `model/student.npz`.

## Text and labels

[books.json](books.json) lists 15 sources drawn from public-domain English literature in the US, with links, authors and checksums of the editions used on 17 December 2026. The optional [selection script](verify_inputs.py) takes a folder of those UTF-8 files named as in the manifest. It removes the distribution header and footer, normalizes text, chooses sentences of two through sixteen words, deduplicates, shuffles with Python seed 96 and keeps the first 6,800 known-pronunciation examples of 10 to 80 tokens. Run `python training/verify_inputs.py /path/to/books` to compare them.

The included `inputs.bin.gz` keeps training independent of changes in those editions. Decompression yields 250,002 bytes, one stress-encoded token per byte. IDs 1 and 2 delimit utterances. The decompressed SHA-256 is `c0961cef64662e5c12381789a333849716d09b8c5e51af1ace86858520b8facd`. The archive contains neither the source editions nor audio. Rebuilding from the 15 books and regenerating the teacher labels matched the original inputs and every array in all 34 batches on the test machine.

## Fitting

The F2 teacher uses normal speed and pitch. Each frame describes 256 samples at 24 kHz. The student uses 6,434 sequences of up to 448 frames after length filtering. The first 24 form a diagnostic batch and contribute to feature normalization over the first 200 sequences. The remaining 6,410 examples supply 1,544,296 training frames, about 4.58 hours. Optimization uses 10,000 AdamW steps, batches of 24 and 128-frame crops. The random seed is 1234.

The 17 December 2026 rerun on an Apple M5 took about 122 seconds to regenerate labels from the local ONNX file and 53 seconds for optimization. Final diagnostic loss was 0.4524 on the rerun and 0.4541 on the original. Parameter values differ across these runs despite matching inputs and seed. Exact distribution builds use the original unquantized checkpoint. Both runs produced one word substitution in the same [small readback check](../eval/README.md).
