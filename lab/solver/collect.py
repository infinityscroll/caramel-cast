"""Collect a small calibration set from the public model, no user data needed."""

import os
import sys
from pathlib import Path
from time import perf_counter as clock

import mlx.core as mx
from caramel import VOICES, CaramelEngine

ROOT = Path(__file__).resolve().parent
WEIGHTS = Path(os.environ.get("CARAMEL_WEIGHTS", ROOT.parents[1] / "weights"))

TRAIN = [
    ("Wait, um, does the last train still leave at six?", "normal"),
    ("I knew you'd remember. <p:200> What gave me away?", "happy"),
    ("By morning, the last of the snow had melted.", "serious"),
    ("Guess what I found under the old piano!", "excited"),
    ("I... I think we should take the long way home.", "thinking"),
    ("Keep going! You can do it!", "shout"),
]
VALIDATE = [
    ("Did you really make this from scratch?", "happy"),
    ("The bridge is closed tonight. <p:500> Come through the park.", "normal"),
]
TEST = [
    ("The streetlights turned on before the sun was down.", "normal"),
    ("I can't believe it! We're playing at the festival.", "excited"),
    ("Could you bring me a glass of water, please?", "normal"),
    ("No, no, listen. <p:200> Did you hear that sound?", "serious"),
]


def trace_prompt(e, text, style, voice, seed):
    lm_h, res_h, prefix_cond, caches, prefix_len, cap, cache_len = e._prepare_prefix(
        text, voice, style, "cosine125_180"
    )
    m = e.model
    mx.random.seed(seed)
    dts, ws, t, zero = e._get_schedule(16)
    flow_step = e._get_flow_step()
    ar_step = e._get_ar_step(cache_len)
    noise = mx.random.normal((cap, 1, e.patch_size, e.feat_dim), dtype=mx.bfloat16)
    mx.eval(lm_h, res_h, prefix_cond, noise, *caches)
    traces = []
    for i in range(min(cap, 42)):
        mu = mx.stack([m.lm_to_dit_proj(lm_h), m.res_to_dit_proj(res_h)], axis=1)
        cp = m.estimator.cond_proj(prefix_cond)
        both_mu = mx.concatenate([mu, mx.zeros_like(mu)], axis=0)
        both_cp = mx.concatenate([cp, cp], axis=0)
        states = [noise[i]]
        for j in range(zero, 16):
            states.append(flow_step(states[-1], both_mu, t[j], both_cp, ws[j], dts[j]))
        prefix_cond = states[-1]
        out = ar_step(
            lm_h, prefix_cond, mx.array(prefix_len + i, dtype=mx.int32), *caches
        )
        stop, lm_h, res_h, caches = out[0], out[1], out[2], out[3:]
        traces.append((mu, cp, mx.stack(states, axis=1)))
        mx.eval(stop, lm_h, res_h, *caches, *traces[-1])
        if i > 2 and stop[0].item() == 1:
            break
    return {
        key: mx.concatenate(x, axis=0)
        for key, x in zip(["mu", "cp", "states"], zip(*traces))
    }


def collect(e, target=ROOT / "trace.safetensors"):
    data = {}
    for key, group, pad in [
        ("train", TRAIN, 0),
        ("validate", VALIDATE, 100),
        ("test", TEST, 200),
    ]:
        for i, (text, style) in enumerate(group):
            t0 = clock()
            voice = VOICES[i % 2]
            ts = trace_prompt(e, text, style, voice, 1451 + i + pad)
            print(key, i, len(ts["mu"]), f"{clock() - t0:.2f}s", file=sys.stderr)
            data.update({f"{key}.{i}.{k}": value for k, value in ts.items()})
    if target is not None:
        mx.save_safetensors(str(target), data)
    return data


if __name__ == "__main__":
    t = clock()
    collect(CaramelEngine(WEIGHTS))
    print("elapsed", clock() - t)
