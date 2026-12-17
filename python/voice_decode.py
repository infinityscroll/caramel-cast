"""Compiled MLX implementation of Caramel-2's streaming vocoder.

The two-stride upsampling projection is also used by naklecha/caramel-2#5.
Here both causal convolution and Snake use stock MLX primitives.
"""

import mlx.core as mx
import numpy as np


def snake(x, a):
    s = mx.sin(a * x)
    return x + (1.0 / (a + 1e-9)) * (s * s)


def make_causal(x, w, b, pad, dil, state, new, native=False):
    history = mx.concatenate((next(state), x), axis=1)
    new.append(mx.contiguous(history[:, -pad:]))
    if native:
        return mx.conv1d(history, w, groups=w.shape[0], dilation=dil) + b
    length = x.shape[1]
    # Depthwise 7-tap convolution, fused by mx.compile.
    return b + sum(
        history[:, i * dil : i * dil + length] * w[:, i, 0] for i in range(7)
    )


class StreamDecoder:
    def __init__(self, vocoder):
        self.v = vocoder
        self.constant = []
        self.initial = [mx.zeros((1, 6, vocoder.in0_g))]
        for scale, bias, alpha, up_w, up_b, s, trim, units in vocoder.blocks:
            out, k, inp = up_w.shape
            if k != 2 * s or trim != s:
                raise ValueError("Unexpected Caramel-2 upsampling stride")
            projection = up_w.reshape(k * out, inp)
            self.constant.append((projection, out))
            self.initial.append(mx.zeros((1, 1, s, out)))
            for _, _, _, _, _, pad, _, _, _ in units:
                self.initial.append(mx.zeros((1, pad, out)))
        self.initial.append(mx.zeros((1, 6, vocoder.out_w.shape[2])))
        mx.eval(self.initial, [p for p, _ in self.constant])
        self.run = mx.compile(self._run)

    def _run(self, latents, *prior):
        v, state, new = self.v, iter(prior), []
        x = make_causal(
            latents.astype(mx.float32), v.in0_w, v.in0_b, 6, 1, state, new, native=True
        )
        x = mx.conv1d(x, v.in1_w) + v.in1_b
        for i, (scale, bias, alpha, up_w, up_b, s, trim, units) in enumerate(v.blocks):
            x = snake(x * scale + bias, alpha)
            projection, out = self.constant[i]
            blocks = (
                (x @ projection.T)
                .reshape(1, x.shape[1], out, 2, s)
                .transpose(0, 1, 3, 4, 2)
            )
            right = mx.concatenate((next(state), blocks[:, :-1, 1]), axis=1)
            new.append(mx.contiguous(blocks[:, -1:, 1]))
            x = (blocks[:, :, 0] + right).reshape(1, -1, out) + up_b
            for a0, w1, b1, g, d, pad, a2, w3, b3 in units:
                y = make_causal(snake(x, a0), w1, b1, pad, d, state, new)
                x = x + (mx.conv1d(snake(y, a2), w3) + b3)
        x = mx.concatenate((next(state), snake(x, v.out_a)), axis=1)
        new.append(mx.contiguous(x[:, -6:]))
        samples = mx.tanh(mx.conv1d(x, v.out_w) + v.out_b)[0, :, 0]
        return samples, *new

    def decode(self, patches, state):
        if (
            patches.ndim != 3
            or patches.shape[0] != 1
            or patches.shape[-1] != self.v.in0_g
        ):
            raise ValueError("Expected latents with shape (1, frames, 64)")
        samples, *updated = self.run(patches, *state.get("history", self.initial))
        mx.eval(samples, updated)
        state["history"] = updated
        return np.asarray(samples, dtype=np.float32)
