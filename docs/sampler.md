# Six calls per patch

Set `steps: 'fast'` to use the calibrated sampler with the same checkpoint. Each 160 ms patch takes six flow evaluations. WebGPU uses 48 coefficients and 13 KiB of history per sample, with no extra device readbacks. Numeric schedules keep Euler integration. They skip their first tick, so 7 and 10 steps mean six and nine evaluations respectively.

```ts
const take = await cast.render({
  speaker: card,
  text: 'Please move the red umbrella away from the door.',
  seed: 984,
  steps: 'fast',
});
```

## Verify the shipped coefficients

On Apple Silicon with Python 3.12, run these commands from the repository root. The weight helper verifies existing files and downloads missing ones from the [pinned BF16 checkpoint](https://huggingface.co/naklecha/caramel-2/tree/c9d3330b16626cbbf49339387c67386326aed792). If the files are elsewhere, point `CARAMEL_WEIGHTS` at that directory and pass the same path to the helper with `--dir`.

```sh
python -m pip install -r python/requirements.txt
python scripts/weights.py --format bf16
PYTHONPATH=python python -m lab.solver.verify
```

The [verifier](../lab/solver/verify.py) regenerates all reference trajectories in memory from the [fixed prompts and seeds](../lab/solver/collect.py). It refits the coefficients at the six fixed ticks in [the shared table](../src/fast.json), reports the largest absolute difference between fitted and shipped coefficients, then evaluates the **shipped** coefficients on four held-out prompts. Progress goes to stderr and the JSON report goes to stdout. It leaves the checkpoint and coefficient file untouched.

Our Apple M5 run with MLX 0.32.5 produced 105 training patches, 44 validation patches and 59 test patches. All 48 fitted coefficients matched exactly. Different hardware and numerical kernels can change the results.

| Schedule | Flow calls | Held-out relative L2 error |
| --- | ---: | ---: |
| Fast | 6 | 0.0574 |
| Euler, 7 steps | 6 | 0.1949 |
| Euler, 10 steps | 9 | 0.1020 |

The reference uses 15 flow evaluations on a 16-step grid. Each solver receives the same starting noise and conditioning for every patch. The metric divides the norm of all held-out prediction errors by the norm of all reference patches. It isolates the accuracy of a single patch. Listening quality also depends on how errors affect later patches, the vocoder and the speaker.

## How the coefficients were fitted

The frozen model generated the reference trajectories using two stock synthetic voices. Six training prompts covered six tones. We searched candidate schedules using 48 training patches and 24 patches from two validation prompts. The final regression used all 105 training patches. Validation and test patches never entered the regression.

The selected zero-based ticks are 1, 4, 6, 8, 10 and 14. The history starts with the initial noise. At each tick the estimator takes the current approximate patch and predicts conditional velocity `p` and unconditional velocity `n`. Append two vectors to the history, `p` and `n * dot(p,n) / (dot(n,n) + 1e-8) - p`. A weighted sum of the history predicts the reference state at the next selected tick, or the final clean patch after the last call. Ridge regression fits one row of weights per tick. Its prior assigns 1 to the noise and 0 to all other vectors. Regularization strength is 0.00002 times the squared norm of the training noise.

To explore the [schedule search](../lab/solver/fit.py) separately, run the following optional commands. The first saves reference trajectories in `lab/solver/trace.safetensors` and writes candidate schedules to `search.json`. Search can stop at the time limit. The second reuses the saved trajectories and refits the coefficients at the shipped ticks using all training patches. The fitted rows appear under key `"6"` in `refit.json`. Pass `--validate search.json` instead to refit every candidate selected in your search.

```sh
PYTHONPATH=python python -m lab.solver.fit --collect --limit 48 --sweeps 1 --seconds 120 --out search.json
PYTHONPATH=python python -m lab.solver.fit --skip --validate src/fast.json --out refit.json
```

## Early BF16 browser experiment

We used this **pre-release experiment** to choose between the six-call sampler and a four-call candidate. It predates word timing and used a different workload from the [current browser benchmark](../bench/browser.mjs). Its [32 per-take records](../bench/measurements/early-bf16.json) include prompts, seeds, transcripts, speaker scores and timings. The four-call candidate appears as `preview` in those records and is absent from the public API.

Eight paired English lines used the stock female and male voices and two imported cards, Ada and Emil. Each voice got two lines. All schedules used identical prompts, seeds and directions. Each take ran once without reranking.

| Schedule | Flow calls | Audio speed | First PCM chunk | ASR edits | Nearest voice | Median cosine |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 9 | 0.891× | 216.5 ms | 1/72 | 6/8 | 0.541 |
| Fast | 6 | 1.255× | 157.5 ms | 1/72 | 8/8 | 0.576 |
| Four-call candidate | 4 | 1.588× | 146.0 ms | 3/72 | 6/8 | 0.537 |
| 7 | 6 | 1.272× | 142.8 ms | 4/72 | 8/8 | 0.491 |

Fast delivered 41% higher throughput than ten numeric steps in this experiment. Its speed was close to seven numeric steps. A spot check of Ada revealed a rough, breathy sound in the four-call candidate.

Hardware was an Apple M5 with 24 GiB, running headless Chrome 159.0.8154.59 on WebGPU Metal 3 with the original BF16 checkpoint. Audio speed is total generated audio duration divided by total render time. First chunk is median time to the first 160 ms PCM array. The clock excludes weight loading, warmup, card profile compilation, file writes and playback. Each mode ran as a block in the table order with other CPU activity on the machine. Timings are directional.

Whisper base.en in CPU INT8 mode counted word-level edits after lowercasing and removing punctuation and pause tags. WeSpeaker ResNet34-LM compared each generated clip against both card recordings and two stock voice centroids built from two independent clips apiece. The samples are small and automated metrics cannot establish how listeners rate the sound. Other browsers, hardware and checkpoints may behave differently.
