"""Refit the shipped schedule and compare held-out patches with the full solver."""

import json

import mlx.core as mx
import numpy as np
from caramel import CaramelEngine
from fewstep import FewStep

if __package__:
    from .collect import TEST, WEIGHTS, collect
    from .fit import Calibrator, residual, tofloat
else:
    from collect import TEST, WEIGHTS, collect
    from fit import Calibrator, residual, tofloat


def verify(engine, traces):
    # Only training patches enter the regression. Keep all of them for the refit.
    sampler = FewStep(engine)
    fitter = Calibrator(engine, limit=0, traces=traces)
    refit = fitter.test(sampler.ticks)
    shipped = np.concatenate(sampler.coefficients)
    fitted = np.concatenate(refit["coefficients"])

    # All solvers see the same held-out conditioning and the same initial noise.
    def test_batch(field):
        return mx.concatenate([traces[f"test.{i}.{field}"] for i in range(len(TEST))])

    mu, cp, states = map(test_batch, ("mu", "cp", "states"))
    mu = mx.concatenate([mu, mx.zeros_like(mu)])
    cp = mx.concatenate([cp, cp])
    noise, target = states[:, 0], tofloat(states[:, -1])
    fast = sampler._flow(noise, mu, cp)
    errors = {"fast": residual(tofloat(fast), target)}
    step = engine._get_flow_step(len(noise))
    for steps in (7, 10):
        dt, w, times, start = engine._get_schedule(steps)
        x = noise
        for j in range(start, steps):
            x = step(x, mu, times[j], cp, w[j], dt[j])
        errors[str(steps)] = residual(tofloat(x), target)

    return {
        "train_patches": fitter.nt,
        "validation_patches": len(fitter.x0) - fitter.nt,
        "test_patches": len(noise),
        "coefficient_count": len(shipped),
        "max_abs_coefficient_difference": float(np.max(np.abs(shipped - fitted))),
        "held_out_relative_l2": errors,
    }


if __name__ == "__main__":
    engine = CaramelEngine(WEIGHTS)
    traces = collect(engine, target=None)
    print(json.dumps(verify(engine, traces), indent=2, allow_nan=False))
