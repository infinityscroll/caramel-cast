# Measurements

**Fast produced 33.6% more audio per second than Standard** in this Chrome run on one Apple M5. Seven numeric steps had almost the same speed as Fast. The advantage to investigate at that equal compute budget is fidelity to the original longer solver. See the [isolated patch comparison](../docs/sampler.md). End-to-end speech can sound different even when patch error falls.

These are small local measurements on one 24 GiB machine. They do not predict speed on your GPU or establish which voice a listener prefers. Run `python3 bench/summarize.py` from the repository root to recompute the tables directly from 112 per-take measurements. Each row links to the prompts, timings, automatic transcripts and scores.

See [portable CPU comparisons](cpu.md) for single-threaded ARM64 measurements with the C++ CLI.

## Browser

Chrome 159.0.8154.59, WebGPU, Compact INT8, 1.509 GB of model files. Higher speed means more generated audio per wall second. First PCM is the median elapsed time until the first unmastered 160 ms block.

| Mode | Flow calls per patch | Speed | First PCM | Word edits / 160 | Closest reference / 16 | Median cosine |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Standard, 10](measurements/q8-10.json) | 9 | 1.153× | 171.20 ms | 10 | 12 | 0.5671 |
| [Numeric, 7](measurements/q8-7.json) | 6 | 1.543× | 128.70 ms | 13 | 14 | 0.5756 |
| [Fast](measurements/q8-fast.json) | 6 | 1.540× | 123.55 ms | 6 | 13 | 0.5602 |

The harness warmed each schedule on each voice, then rotated their order per line. Switching schedules often rebuilds generation tables. Total render time includes word timing and final mastering. First PCM is available to the API before the studio plays anything. The optional live player buffers three blocks. See the separate [earlier BF16 calibration check](../docs/sampler.md) for a different set of voices, lines and software revision.

## MLX

Python 3.12.16, MLX 0.32.5, one run per mode in a fresh process. Throughput covers the unmastered stream. Peak is the MLX allocator high-water mark after resetting peak accounting after warmup. Values in GB use 10⁹ bytes.

| Mode | Disk | MLX peak | Speed | First PCM | Word edits / 160 | Closest / 16 | Median cosine |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Original stream](measurements/stream.json) | 2.39 GB | 2.78 GB | 2.508× | 142.46 ms | 12 | 14 | 0.5743 |
| [BF16 Fast](measurements/fast.json) | 2.39 GB | 2.59 GB | 2.815× | 60.48 ms | 11 | 14 | 0.5528 |
| [Balanced Fast](measurements/balanced.json) | 1.38 GB | 1.59 GB | 3.660× | 40.02 ms | 4 | 15 | 0.5725 |
| [Pocket Fast](measurements/pocket.json) | 0.99 GB | 1.29 GB | 3.953× | 37.66 ms | 12 | 16 | 0.5831 |

The original `CaramelEngine.stream` uses seven numeric steps and returns **320 ms** first. Fast returns **160 ms** first, uses six calibrated calls and [an optimized MLX decoder](../python/voice_decode.py) with overlapped upsampling. Later Fast chunks usually hold 320 ms. A smaller initial buffer itself saves time. These latency differences reflect all changes together. MLX peak excludes other process and operating-system memory.

[Balanced](../python/compact.py) packs the token table and selected linear weights to 8 bits. Pocket uses 5-bit token and autoregressive weights, 6-bit feature encoder layers, 8-bit flow layers and selected 16-bit vocoder weights. An audition of Pocket blurred a word even though the nearest-speaker metric looked good. Treat it as an experimental size tradeoff. The original weights stay intact.

## Method and limits

- The [same four English lines](lines.json) were spoken once by each of the four included synthetic cards, seed 697, normal tone, no reranking. Generated durations can differ. Speed divides total output duration by total elapsed render time. Download, checkpoint load, speaker compilation, initial warmup, reading or writing files and speaker playback are excluded. The system had other activity. A raw MLX stream and a mastered browser take do different work.
- [Whisper base.en](https://huggingface.co/Systran/faster-whisper-base.en) ran locally on CPU in INT8 mode with beam size 3. [score.py](score.py) computes word edit distance after case and punctuation normalization. It treats `20` and “twenty” as equal. Counting the spelling literally adds four edits to each row. A recognition error and a synthesis error can look identical to this metric.
- [WeSpeaker ResNet34-LM](https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx) compared each output against the four included original clips. A match means the intended reference had the highest cosine similarity. It says little about absolute likeness, accent or consent. These four examples were selected during development.
- **A broader exploratory set cuts the other way.** Ten synthetic [Kokoro blends](../docs/examples.md) each read two other lines. The Q8 ten-step path had 6 edits in 220 words. Q8 Fast had 13. Nearest matches among ten were 11/20 and 14/20. A ten-step MLX prototype had 9 edits and 12/20 matches, including 12/12 for six American blends and 0/8 for the four British blends. The small test exposed accent drift. It is one reason for keeping Standard as the default. [Saved transcripts](measurements/exploratory.json) use `-read` for “Someone left a small blue envelope on the kitchen table.” (123) and `-read2` for “Look, I know this sounds crazy, but the door was already open.” (802). The prototype's references were the source WAVs. The main suite above uses the card previews.
- No human listening panel or real-person speaker test was conducted. Compare the audio yourself before using a take.

## Reproduce

Use a fresh output directory. For MLX start with the [Python setup](../README.md#python-quickstart). For Chrome, run `npm ci` and `npm run build` first. Both harnesses use the public examples and local checkpoints.

```sh
python scripts/weights.py --format q8 --dir q8
node bench/browser.mjs q8 bench-output/browser

python scripts/weights.py
python python/compact.py weights balanced --profile balanced
python python/compact.py weights pocket --profile pocket
export PYTHONPATH=python
python bench/mlx_stream.py weights bench-output/stream
python bench/mlx_stream.py weights bench-output/fast --fast
python bench/mlx_stream.py balanced bench-output/balanced --fast
python bench/mlx_stream.py pocket bench-output/pocket --fast
```

To score your own runs, put the local Whisper files under `models/asr` and the WeSpeaker ONNX file at `models/wespeaker_en_voxceleb_resnet34_LM.onnx` using the model links above. Use a separate environment to avoid changing the runtime packages. Pass only the folders you actually generated.

```sh
python3.12 -m venv .venv-score
.venv-score/bin/python -m pip install -r bench/requirements.txt
.venv-score/bin/python bench/score.py models \
  bench-output/browser/q8-10 bench-output/browser/q8-7 bench-output/browser/q8-fast \
  bench-output/stream bench-output/fast bench-output/balanced bench-output/pocket
```

For the independent timing experiment see [word timing](../docs/word-timing.md).
