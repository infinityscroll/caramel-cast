"""Measure warm 48 kHz streaming with the four public voice cards.

Run each command in a fresh process so peak MLX memory isn't shared.
PYTHONPATH=python python bench/mlx_stream.py weights bench-output/original
PYTHONPATH=python python bench/mlx_stream.py weights bench-output/fast --fast
PYTHONPATH=python python bench/mlx_stream.py pocket bench-output/pocket --fast
"""

import argparse
import json
from pathlib import Path
from statistics import median
from time import perf_counter

import mlx.core as mx
import numpy as np
import soundfile as sf
from caramel_cast import install, open_engine
from fewstep import FewStep
from voice_card import RATE, VoiceCard

ROOT = Path(__file__).resolve().parents[1]
NAMES = ("ada", "emil", "rue", "felix")


def run(weights, out, fast):
    out.mkdir(exist_ok=False, parents=True)
    lines = json.loads((ROOT / "bench/lines.json").read_text())
    load_time = perf_counter()
    engine = open_engine(weights)
    for voice in NAMES:
        install(engine, VoiceCard.read(ROOT / f"public/voices/{voice}.cast.wav"), voice)
    speak = FewStep(engine).stream if fast else engine.stream
    mx.synchronize()
    load_time = perf_counter() - load_time
    list(speak("Here is a short warm up.", voice=NAMES[0]))
    mx.synchronize()
    mx.reset_peak_memory()
    trials = []
    for i, text in enumerate(lines):
        for name in NAMES:
            samples = []
            start = perf_counter()
            for chunk in speak(text, voice=name):
                if not samples:
                    first = perf_counter() - start
                samples.append(chunk)
            mx.synchronize()
            elapsed = perf_counter() - start
            audio = np.concatenate(samples)
            if not np.isfinite(audio).all():
                raise ValueError("Non-finite waveform")
            filename = f"{name}-{i}.wav"
            sf.write(out / filename, audio, RATE, subtype="PCM_24")
            trials.append(
                {
                    "file": filename,
                    "voice": name,
                    "text": text,
                    "seed": 697,
                    "first_chunk_ms": round(first * 1000, 3),
                    "chunk_samples": len(samples[0]),
                    "audio_s": len(audio) / RATE,
                    "render_s": round(elapsed, 6),
                }
            )
            print(filename, round(elapsed, 3), flush=True)
    metrics = {
        "sampler": "fast" if fast else "upstream-stream",
        "weights": json.loads((weights / "compact.json").read_text())["profile"]
        if (weights / "compact.json").exists()
        else "BF16",
        "mlx_peak_bytes": mx.get_peak_memory(),
        "load_and_condition_s": round(load_time, 3),
        "throughput": round(
            sum(r["audio_s"] for r in trials) / sum(r["render_s"] for r in trials), 3
        ),
        "median_first_ms": round(median(r["first_chunk_ms"] for r in trials), 2),
    }
    print(metrics)
    (out / "trials.json").write_text(
        json.dumps({**metrics, "trials": trials}, indent=2) + "\n"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("weights", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--fast", action="store_true")
    args = parser.parse_args()
    run(args.weights, args.out, args.fast)
