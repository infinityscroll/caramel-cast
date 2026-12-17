"""Fit the phoneme-to-cepstrum network with MLX on Apple Silicon."""

import argparse
import itertools
import time
from pathlib import Path

import mlx.core as mx
import mlx.optimizers as opt
import numpy as np
from mlx import nn
from mlx.utils import tree_flatten

MAXTOK = 80
MAXFRAME = 448
CTX = 80
MID = 96
FRAME = 64
WINDOW = 128
BATCH = 24


def phone_positions(n, end):
    i = np.arange(n)
    return np.stack(
        [
            np.minimum(i / 12, 1),
            np.minimum((n - 1 - i) / 12, 1),
            i / n,
            np.full(n, end == 7),
            np.full(n, end == 8),
        ],
        axis=-1,
    ).astype("f")


def frame_positions(owner, d):
    start = np.cumsum(d) - d
    a = np.arange(len(owner)) - start[owner]
    length = d[owner]
    b = length - a - 1
    r = (a + 0.5) / length
    return np.stack(
        [
            r,
            1 - r,
            np.sin(np.pi * r),
            np.log1p(length) / 3,
            np.exp(-a),
            np.exp(-b),
            np.exp(-a / 4),
            np.exp(-b / 4),
        ],
        axis=-1,
    ).astype("f")


def load(path, count):
    files = sorted(Path(path).glob("*.npz"))[:count]
    if len(files) != count:
        raise ValueError(f"Need {count} label batches in {path}")
    data = []
    for f in files:
        with np.load(f) as example:
            p, d, y = example["p"], example["d"], example["y"]
        starts = np.r_[np.flatnonzero(p == 1), len(p)]
        first = 0
        for a, b in itertools.pairwise(starts):
            n = int(np.sum(d[a:b]))
            if n <= MAXFRAME and b - a <= MAXTOK:
                data.append((p[a:b], d[a:b], y[first : first + n]))
            first += n
    samples = np.vstack([x[2] for x in data[:200]]).astype("f")
    mean = samples.mean(0)
    std = samples.std(0).clip(0.01)
    n = len(data)
    tok = np.zeros((n, MAXTOK), np.int32)
    cond = np.zeros((n, MAXTOK, 5), "f")
    dur = np.zeros((n, MAXTOK), np.float32)
    pos = np.zeros((n, MAXFRAME, 8), np.float16)
    own = np.zeros((n, MAXFRAME), np.int32)
    target = np.zeros((n, MAXFRAME, 135), np.float16)
    lens = np.zeros(n, np.int32)
    for j, (p, d, y) in enumerate(data):
        length = len(p)
        m = len(y)
        tok[j, :length] = p
        dur[j, :length] = d
        cond[j, :length] = phone_positions(length, p[-2])
        owner = np.repeat(np.arange(length), d)
        own[j, :m] = owner
        pos[j, :m] = frame_positions(owner, d)
        target[j, :m] = (y.astype("f") - mean) / std
        lens[j] = m
    print(
        len(tok),
        "utterances",
        lens.sum(),
        "frames",
        round(lens.sum() / 93.75 / 3600, 2),
        "hr",
    )
    return [mx.array(z) for z in (tok, cond, dur, own, pos, target, lens)], mean, std


class Context(nn.Module):
    def __init__(self, k):
        super().__init__()
        self.norm = nn.LayerNorm(CTX)
        self.conv = nn.Conv1d(CTX, CTX, k, padding=k // 2)
        self.out = nn.Linear(CTX, CTX)

    def __call__(self, x, mask):
        y = self.conv(self.norm(x) * mask)
        return x + self.out(nn.silu(y))


class Voice(nn.Module):
    def __init__(self):
        super().__init__()
        self.embed = nn.Embedding(228, CTX)
        self.features = nn.Linear(5, CTX)
        self.blocks = [Context(k) for k in (3, 5, 3, 3)]
        self.norm = nn.LayerNorm(CTX)
        self.d1 = nn.Linear(CTX, 48)
        self.d2 = nn.Linear(48, 2)
        self.p1 = nn.Linear(CTX, MID)
        self.p2 = nn.Linear(8, MID)
        self.temporal = nn.Conv1d(MID, FRAME, 3, padding=1)
        self.norm2 = nn.LayerNorm(FRAME)
        self.hidden = nn.Linear(FRAME, FRAME)
        self.out = nn.Linear(FRAME, 135)

    def __call__(self, p, c, owner, phase, valid):
        h = self.embed(p) + self.features(c)
        mask = (p > 0)[..., None]
        for layer in self.blocks:
            h = layer(h, mask)
        h = self.norm(h)
        dur = self.d2(nn.silu(self.d1(h)))
        x = mx.take_along_axis(self.p1(h), owner[..., None], axis=1) + self.p2(phase)
        x = self.temporal(nn.silu(x) * valid[..., None])
        x = self.norm2(x)
        x = x + nn.silu(self.hidden(x))
        return dur, self.out(x)


def weights():
    w = np.ones(135, "f")
    w[0] = 8
    w[1:9] = [9, 6, 4, 4, 4, 4, 4, 4]
    w[9:26] = 2
    w[81:89] = 3
    w[96:102] = [2, 2, 2, 8, 4, 3]
    w[102:115] = 1.5
    w[-4:] = 3
    return mx.array(w / w.mean())


def batch(data, ids, offset):
    p, c, d, own, x, y, lens = data
    ns = lens[ids]
    k = mx.maximum(ns - WINDOW, 0)
    at = (k * offset).astype(mx.int32)[:, None] + mx.arange(WINDOW)[None]
    valid = at < ns[:, None]
    index = (ids[:, None], at)
    return (
        p[ids],
        c[ids],
        d[ids],
        own[index],
        x[index].astype(mx.float32),
        y[index].astype(mx.float32),
        valid,
    )


def train(args):
    mx.random.seed(1234)
    data, mean, std = load(args.data, args.count)
    n = len(data[0])
    w = weights()
    model = Voice()
    optimizer = opt.AdamW(
        learning_rate=opt.cosine_decay(0.0025, args.steps, end=0.00012),
        weight_decay=0.001,
    )
    print(sum(v.size for k, v in tree_flatten(model.parameters())), "parameters")

    def loss(model, p, c, d, owner, phase, y, valid):
        duration, a = model(p, c, owner, phase, valid)
        duration_error = duration[..., 0] - (mx.log1p(d) - 2.0) / 0.6
        present = nn.losses.binary_cross_entropy(
            duration[..., 1],
            (d > 0).astype(mx.float32),
            with_logits=True,
            reduction="none",
        )
        dl = mx.sum(
            mx.sqrt(duration_error**2 + 0.02) * (d > 0) + 0.4 * present * (p > 0)
        ) / mx.sum(p > 0)
        errors = mx.sqrt((a - y) ** 2 + 0.01) * w
        keep = (
            valid
            & (mx.arange(WINDOW)[None, :] >= 1)
            & (mx.arange(WINDOW)[None, :] < WINDOW - 1)
        )
        al = mx.sum(errors * keep[..., None]) / mx.sum(keep) / 135
        return al + 0.35 * dl, al, dl

    gradients = nn.value_and_grad(model, loss)
    state = [model.state, optimizer.state]
    from functools import partial

    @partial(mx.compile, inputs=state, outputs=state)
    def step(*values):
        metrics, g = gradients(model, *values)
        optimizer.update(model, g)
        return mx.stack(metrics)

    mx.eval(data, state)
    vbatch = batch(data, mx.arange(BATCH), mx.ones(BATCH) * 0.35)
    start = time.monotonic()
    acc = 0.0
    for i in range(1, args.steps + 1):
        ids = mx.random.randint(BATCH, n, shape=(BATCH,))
        inputs = batch(data, ids, mx.random.uniform(shape=(BATCH,)))
        metrics = step(*inputs)
        acc = acc + metrics
        mx.eval(state, acc)
        if i % 100 == 0 or i == 1:
            check = mx.stack(loss(model, *vbatch))
            print(
                i,
                round(time.monotonic() - start, 1),
                "train",
                np.round(np.array(acc) / (1 if i == 1 else 100), 4),
                "valid",
                np.round(np.array(check), 4),
                flush=True,
            )
            acc = 0.0
            if i % 500 == 0 or i == 100 or i == args.steps:
                params = dict(tree_flatten(model.parameters()))
                np.savez(
                    args.out,
                    mean=mean,
                    std=std,
                    **{k: np.array(v) for k, v in params.items()},
                )
    print("done", time.monotonic() - start)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--data", default="labels0")
    p.add_argument("--out", default="student.npz")
    p.add_argument("--count", type=int, default=34)
    p.add_argument("--steps", type=int, default=10000)
    train(p.parse_args())
