"""Run these checks with unittest, including optional local weight fixtures."""

import json
import os
import unittest
from pathlib import Path

try:
    import mlx.core as mx
except ImportError as e:
    raise unittest.SkipTest("Optional Apple MLX checks") from e
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
WEIGHTS = Path(os.environ.get("CARAMEL_WEIGHTS", ROOT / "weights"))
PACK = Path(os.environ.get("CARAMEL_PACK", ROOT / "pocket"))
from compact import PackedEngine
from fewstep import FewStep, _basis
from voice_decode import StreamDecoder

from lab.solver.fit import fit_coefficients


class DynamicsTest(unittest.TestCase):
    def test_key_matches_original_noise(self):
        for seed in (1, 697, 1451):
            shape = (103, 1, 4, 64)
            mx.random.seed(seed)
            upstream = mx.random.normal(shape, dtype=mx.bfloat16)
            key = mx.random.split(mx.random.key(seed))[1]
            local = mx.random.normal(shape, dtype=mx.bfloat16, key=key)
            self.assertTrue(mx.array_equal(upstream, local).item())

    def test_guidance_basis(self):
        vel = mx.random.normal((4, 4, 64))
        positive, negative = mx.split(vel, 2, axis=0)
        proj = mx.sum(positive * negative, axis=(1, 2), keepdims=True) / (
            mx.sum(negative * negative, axis=(1, 2), keepdims=True) + 1e-8
        )
        base = negative * proj
        p, correction = _basis(vel)
        for w in (1.25, 1.5, 1.8):
            upstream = base + w * (positive - base)
            self.assertTrue(
                mx.allclose(upstream, p + (1 - w) * correction, atol=2e-6).item()
            )

    def test_no_validation_leakage(self):
        rng = np.random.default_rng(173)
        features = rng.normal(size=(5, 12, 4, 64))
        truth = np.array([1.0, -0.1, 0.02, -0.35, 0.08])
        labels = np.einsum("i,ijkl->jkl", truth, features)
        labels[6:] = 1e4
        fitted = fit_coefficients(features, labels, 6, 0)
        np.testing.assert_allclose(fitted, truth, atol=1e-6)

    def test_tables(self):
        tables = {6: json.loads((ROOT / "src/fast.json").read_text())}
        for count, entry in tables.items():
            self.assertEqual(int(count), len(entry["ticks"]))
            self.assertEqual(entry["ticks"], sorted(set(entry["ticks"])))
            self.assertEqual(entry["ticks"][0], 1)
            self.assertLessEqual(entry["ticks"][-1], 15)
            self.assertEqual(int(count), len(entry["coefficients"]))
            for i, row in enumerate(entry["coefficients"]):
                self.assertEqual(len(row), 2 * i + 3)
                self.assertTrue(np.isfinite(row).all())

    @unittest.skipUnless((WEIGHTS / "vocoder.safetensors").exists(), "Requires vocoder")
    def test_variable_chunks(self):
        from caramel import CaramelVocoder

        vocoder = CaramelVocoder(WEIGHTS / "vocoder.safetensors", [8, 6, 5, 2, 2, 2])
        decoder = StreamDecoder(vocoder)
        z = mx.random.normal((1, 28, 64), key=mx.random.key(148))
        reference = vocoder.decode(z)
        state = {}
        y = np.concatenate(
            [decoder.decode(z[:, a:b], state) for a, b in [(0, 4), (4, 20), (20, 28)]]
        )
        self.assertEqual(y.shape, (7 * 7680,))
        snr = 20 * np.log10(np.linalg.norm(reference) / np.linalg.norm(reference - y))
        self.assertGreater(snr, 60)

    @unittest.skipUnless((PACK / "compact.json").exists(), "Requires local pack")
    def test_packed_prefix(self):
        engine = PackedEngine(PACK)
        f = FewStep(engine)
        x, y = [
            next(f.stream("Come on in.", style="happy", seed=238)) for _ in range(2)
        ]
        self.assertEqual(x.shape, (7680,))
        self.assertTrue(np.isfinite(x).all())
        np.testing.assert_allclose(x, y, atol=1e-6)


if __name__ == "__main__":
    unittest.main()
