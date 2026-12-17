"""Short, calibrated Caramel-2 sampling paths for MLX.

See lab/solver/fit.py for how the scalar coefficients are obtained. Runtime needs only
Caramel-2's own weights and this tiny table. The sampler accepts custom voice
prefixes in engine.voices, just like the upstream engine.
"""

import json
from pathlib import Path

import mlx.core as mx
from caramel import VOICES
from voice_decode import StreamDecoder


def _basis(velocity):
    # Two basis vectors per step. This is Caramel's CFG decomposition:
    # positive velocity and the correction toward its projection on the
    # negative velocity. We combine them across past steps, not just this one.
    p, n = mx.split(velocity.astype(mx.float32), 2, axis=0)
    dot = mx.sum(p * n, axis=(1, 2), keepdims=True)
    norm = mx.sum(n * n, axis=(1, 2), keepdims=True)
    return p, n * (dot / (norm + 1e-8)) - p


class FewStep:
    def __init__(self, engine):
        self.engine = engine
        self.decoder = StreamDecoder(engine.vocoder)
        table = json.loads(
            (Path(__file__).resolve().parents[1] / "src/fast.json").read_text()
        )
        self.ticks = table["ticks"]
        self.coefficients = table["coefficients"]
        self.time = engine._get_schedule(16)[2]
        self._flow = mx.compile(self._sample)
        self._cond = mx.compile(self._conditioning)

    def _conditioning(self, lm_h, res_h, prev):
        model = self.engine.model
        mu = mx.stack(
            [model.lm_to_dit_proj(lm_h), model.res_to_dit_proj(res_h)], axis=1
        )
        cp = model.estimator.cond_proj(prev)
        return mx.concatenate([mu, mx.zeros_like(mu)]), mx.concatenate([cp, cp])

    def _sample(self, noise, mu, cp):
        est = self.engine.model.estimator
        rows = [noise.astype(mx.float32)]
        x = noise
        for tick, coefficients in zip(self.ticks, self.coefficients, strict=True):
            rows.extend(_basis(est.velocity(x, mu, self.time[tick], cp)))
            x = sum(a * row for a, row in zip(coefficients, rows, strict=True))
            x = x.astype(noise.dtype)
        return x

    def patches(self, text, voice=VOICES[0], seed=697, style="normal"):
        engine = self.engine
        lm_h, res_h, prev, caches, prefix, cap, length = engine._prepare_prefix(
            text, voice, style, "cosine125_180"
        )
        if prefix >= length:
            raise ValueError("Prompt does not fit into the context window")
        # A local key keeps independent samplers from changing one another's RNG.
        # MLX's implicit default split advances the key once per call.
        key = mx.random.split(mx.random.key(int(seed)))[1]
        noise = mx.random.normal(
            (cap, 1, engine.patch_size, engine.feat_dim), dtype=mx.bfloat16, key=key
        )
        step = engine._get_ar_step(length, 1)
        for i in range(min(cap, 250)):
            mu, cp = self._cond(lm_h, res_h, prev)
            prev = self._flow(noise[i], mu, cp)
            # The output patch is usable before the AR update completes.
            # A streamer can forward it immediately or queue several.
            yield prev
            out = step(lm_h, prev, mx.array(prefix + i, dtype=mx.int32), *caches)
            stop, lm_h, res_h, caches = out[0], out[1], out[2], out[3:]
            mx.eval(stop, lm_h, res_h, *caches)
            if i > 2 and int(stop[0].item()) == 1:
                return
        raise ValueError(
            "This take ran past the limit. Try a shorter line or another seed."
        )

    def stream(self, text, voice=VOICES[0], seed=697, style="normal", chunk=2):
        """Yield 48 kHz mono float32 NumPy chunks, with one 160 ms first chunk."""
        if not isinstance(chunk, int) or not 1 <= chunk <= 8:
            raise ValueError("chunk must be an integer between 1 and 8")
        state = {}
        pending = []
        for i, patch in enumerate(self.patches(text, voice, seed, style)):
            pending.append(patch)
            if i == 0 or len(pending) == chunk:
                yield self.decoder.decode(mx.concatenate(pending, axis=1), state)
                pending.clear()
        if pending:
            yield self.decoder.decode(mx.concatenate(pending, axis=1), state)
