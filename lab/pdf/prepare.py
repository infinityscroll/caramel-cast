# SPDX-License-Identifier: Apache-2.0
# Adapted from Cloudy's Caramel-2 vocoder. See NOTICE and LICENSE.
"""Render ten short digit sequences up to the last vocoder head on MLX CPU."""
from argparse import ArgumentParser
from hashlib import file_digest
from pathlib import Path
import json

import mlx.core as mx
import numpy as np

WEIGHTS_SHA256 = "ca9f684d651c06ce388a091300afac81675102c10a11b39f4454adc721fe1e73"
LATENTS = Path(__file__).with_name("digit-latents.json")


def snake(x, alpha):
    s = mx.sin(x * alpha)
    return x + (1.0 / (alpha + 1e-9)) * (s * s)


def render(weights, output):
    with weights.open("rb") as f:
        if file_digest(f, "sha256").hexdigest() != WEIGHTS_SHA256:
            raise ValueError("Use the pinned Caramel-2 vocoder.safetensors.")
    if output.suffix != ".npz":
        raise ValueError("Choose a .npz output for the intermediate features.")
    mx.set_default_device(mx.cpu)
    params = mx.load(str(weights))

    def conv(x, w, b, dilation=1, depthwise=False):
        kernel = params[w]
        pad = (kernel.shape[1]-1)*dilation
        if pad:
            x = mx.pad(x, [(0, 0), (pad, 0), (0, 0)])
        groups = kernel.shape[0] if depthwise else 1
        return mx.conv1d(x, kernel, dilation=dilation, groups=groups) + params[b]

    def decode(latents):
        x = conv(mx.array(latents[None]), "in0.w", "in0.b", depthwise=True)
        x = conv(x, "in1.w", "in1.b")
        for i, stride in enumerate([8, 6, 5, 2, 2, 2]):
            p = f"b{i}."
            x = snake(x * params[p+"sr_scale"] + params[p+"sr_bias"], params[p+"up_a"])
            x = mx.conv_transpose1d(x, params[p+"up_w"], stride=stride)[:, :-stride, :]
            x = x + params[p+"up_b"]
            for j, d in enumerate([1, 3, 9]):
                r = p + f"r{j}."
                y = snake(x, params[r+"a0"])
                y = conv(y, r+"w1", r+"b1", dilation=d, depthwise=True)
                x = x + conv(snake(y, params[r+"a2"]), r+"w3", r+"b3")
            mx.eval(x)

        # The PDF carries quantized x, the three out.* tensors, and no PCM.
        # ref is only for evaluating the output recovered from the reader.
        a, w, b = params["out.a"], params["out.w"], params["out.b"]
        ref = mx.tanh(conv(snake(x, a), "out.w", "out.b"))
        mx.eval(x, ref)
        return np.asarray(x[0]), np.asarray(ref).ravel()

    features = dict(a=np.asarray(params["out.a"]).ravel(), w=np.asarray(params["out.w"][0]),
                    b=np.asarray(params["out.b"]).ravel())
    digits = json.loads(LATENTS.read_text())
    # Each word has 210 ms of leading silence. Keep six extra input frames
    # as the left history for the seven-tap output filter.
    for k in "0123456789":
        z = np.asarray(digits[k]["latents"], dtype=np.float32)
        if z.ndim != 2 or z.shape[1] != 64 or len(z) not in (20, 24) or not np.isfinite(z).all():
            raise ValueError("Invalid digit latents")
        start = 21 * 480
        end = int(digits[k]["end_cs"]) * 480
        x, y = decode(z)
        if not start < end <= len(y):
            raise ValueError("Invalid segment bounds")
        features["x"+k] = x[start-6:end]
        features["ref"+k] = y[start:end]
        print(f"Digit {k}   {(end-start)/48000:.2f} s   {end-start:,} samples", flush=True)
    np.savez(output, **features)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("weights", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    render(args.weights, args.output)
