"""Fit small multistep solvers to a set of full Caramel-2 trajectories."""

import argparse
import json
from pathlib import Path
from time import perf_counter as clock

import mlx.core as mx
import numpy as np
from caramel import CaramelEngine

if __package__:
    from .collect import ROOT, WEIGHTS, collect
else:
    from collect import ROOT, WEIGHTS, collect


def project(p, n):
    p, n = p.astype(mx.float32), n.astype(mx.float32)
    ratio = mx.sum(p * n, axis=(1, 2), keepdims=True) / (
        mx.sum(n * n, axis=(1, 2), keepdims=True) + 1e-8
    )
    return p, n * ratio - p


def predict(e, x, t, mu, cp):
    velocity = e.model.estimator.velocity(x, mu, t, cp)
    p, n = mx.split(velocity, 2, axis=0)
    return mx.stack(project(p, n), axis=0)


def tofloat(x):
    return np.asarray(x.astype(mx.float32))


def residual(x, t):
    return float(np.linalg.norm(x - t) / np.linalg.norm(t))


def data(traces, limit=0):
    def get(k, field):
        return mx.concatenate(
            [
                traces[n]
                for n in sorted(traces)
                if n.startswith(k + ".") and n.endswith("." + field)
            ],
            axis=0,
        )

    nt = len(get("train", "mu"))
    if limit:
        nt = min(nt, limit)

    def both(field):
        a = get("train", field)
        va = get("validate", field)
        if limit:
            a = a[mx.array(np.linspace(0, len(a) - 1, nt, dtype=np.int32))]
            va = va[
                mx.array(
                    np.linspace(
                        0, len(va) - 1, min(len(va), limit // 2), dtype=np.int32
                    )
                )
            ]
        return mx.concatenate([a, va], axis=0)

    mu, cp = both("mu"), both("cp")
    both_mu = mx.concatenate([mu, mx.zeros_like(mu)], axis=0)
    both_cp = mx.concatenate([cp, cp], axis=0)
    return nt, both_mu, both_cp, tofloat(both("states"))


def fit_coefficients(rows, reference, ntrain, ridge):
    # Global scalar regression for the entire generation process. Every
    # row is a velocity evaluated using our own previous estimate.
    basis = rows[:, :ntrain].reshape((len(rows), -1)).astype(np.float64)
    target = reference[:ntrain].reshape(-1).astype(np.float64)
    gram = np.einsum("ik,jk->ij", basis, basis)
    prior = np.zeros(len(basis))
    prior[0] = 1
    scale = gram[0, 0] * ridge
    return np.linalg.solve(
        gram + np.eye(len(basis)) * scale,
        np.einsum("ik,k->i", basis, target) + scale * prior,
    ).astype(np.float32)


class Calibrator:
    def __init__(self, e, limit, ridge=2e-5, *, traces=None):
        self.e = e
        if traces is None:
            traces = mx.load(str(ROOT / "trace.safetensors"))
        self.nt, self.mu, self.cp, self.states = data(traces, limit)
        self.ridge = ridge
        self.t = e._get_schedule(16)[2]
        self.x0 = self.states[:, 0]
        self.truth = self.states[:, -1]
        self.get = mx.compile(lambda x, t, m, c: predict(e, x, t, m, c))
        self.cache = {(): (np.empty((0, *self.x0.shape), dtype=np.float32), [], [])}
        self.results = {}

    def simulate(self, steps):
        d, w, t, zero = self.e._get_schedule(steps)
        fn = self.e._get_flow_step(len(self.x0))
        x = mx.array(self.x0, dtype=mx.bfloat16)
        for i in range(zero, steps):
            x = fn(x, self.mu, t[i], self.cp, w[i], d[i])
        return self.error(tofloat(x))

    def error(self, x):
        return residual(x[: self.nt], self.truth[: self.nt]), residual(
            x[self.nt :], self.truth[self.nt :]
        )

    def basis(self, times):
        if times in self.cache:
            return self.cache[times]
        rows, coefs, errs = self.basis(times[:-1])
        index = times[-1]
        target = self.states[:, index - 1]
        if len(rows):
            co = fit_coefficients(rows, target, self.nt, self.ridge)
            x = np.einsum("i,ijkl->jkl", co, rows)
            errs = errs + [residual(x[self.nt :], target[self.nt :])]
            coefs = coefs + [co.tolist()]
        else:
            x = self.x0
            rows = self.x0[None, ...]
        vels = tofloat(
            self.get(mx.array(x, dtype=mx.bfloat16), self.t[index], self.mu, self.cp)
        )
        rows = np.concatenate([rows, vels], axis=0)
        self.cache[times] = (rows, coefs, errs)
        return self.cache[times]

    def test(self, times):
        times = tuple(times)
        if times not in self.results:
            rows, coefs, errs = self.basis(times)
            co = fit_coefficients(rows, self.truth, self.nt, self.ridge)
            x = np.einsum("i,ijkl->jkl", co, rows)
            train, valid = self.error(x)
            self.results[times] = {
                "ticks": times,
                "coefficients": coefs + [co.tolist()],
                "train_l2": train,
                "valid_l2": valid,
                "partial": errs,
            }
        return self.results[times]


def search(e, args):
    start = clock()
    c = Calibrator(e, args.limit, args.ridge)
    print("training", c.nt, "validation", len(c.x0) - c.nt)
    if not args.skip:
        for n in [4, 5, 6, 7, 10, 16]:
            print(
                f"stock {n - 1:2}",
                [round(v, 4) for v in c.simulate(n)],
                round(clock() - start, 2),
            )
    if args.validate:
        plans = json.loads(Path(args.validate).read_text())
        entries = [plans] if "ticks" in plans else plans.values()
        candidates = [tuple(v["ticks"]) for v in entries]
    else:
        candidates = [
            (1,),
            (1, 8),
            (1, 10),
            (1, 12),
            (1, 6, 11),
            (1, 7, 12),
            (1, 5, 10),
            (1, 5, 9, 12),
            (1, 5, 10, 13),
            (1, 4, 8, 12),
            (1, 4, 7, 10, 13),
            (1, 4, 7, 10, 12, 14),
            (1, 3, 6, 9, 11, 13),
        ]

    def run(times):
        r = c.test(times)
        print(
            times,
            round(r["train_l2"], 4),
            round(r["valid_l2"], 4),
            round(clock() - start, 2),
        )
        return r["valid_l2"]

    def best(n):
        return min(
            (t for t in c.results if len(t) == n),
            key=lambda t: c.results[t]["valid_l2"],
        )

    def save():
        chosen = {
            str(n): c.results[best(n)] for n in sorted({len(t) for t in c.results})
        }
        with open(args.out, "w") as f:
            json.dump(chosen, f, indent=2)

    for ticks in candidates:
        run(ticks)
    save()
    if not args.validate:
        for _ in range(args.sweeps):
            for n in [3, 4, 5, 6, 2]:
                for i in reversed(range(1, n)):
                    t = best(n)
                    for j in [-2, 1, -1, 2]:
                        other = t[:i] + (t[i] + j,) + t[i + 1 :]
                        if (
                            other in c.results
                            or max(other) > 15
                            or tuple(sorted(set(other))) != other
                        ):
                            continue
                        run(other)
                        if clock() - start > args.seconds:
                            save()
                            return
                save()
    print("done", len(c.results), "trials", len(c.cache) - 1, "calls", clock() - start)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--seconds", type=float, default=45)
    p.add_argument("--collect", action="store_true")
    p.add_argument("--skip", action="store_true")
    p.add_argument(
        "--validate",
        type=Path,
        help="Refit ticks from src/fast.json or a previous search.",
    )
    p.add_argument("--out", type=str, default="coef.json")
    p.add_argument("--sweeps", type=int, default=1)
    p.add_argument(
        "--limit",
        type=int,
        help="Training patch cap. Defaults to 48 for search and all patches (0) for refits.",
    )
    p.add_argument("--ridge", type=float, default=2e-5)
    args = p.parse_args()
    if args.limit is None:
        args.limit = 0 if args.validate else 48
    e = CaramelEngine(WEIGHTS)
    if args.collect or not (ROOT / "trace.safetensors").exists():
        collect(e)
    search(e, args)
