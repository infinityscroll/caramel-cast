"""Run with PYTHONPATH=python python -m unittest discover -s test."""

import tempfile
import unittest
import wave
from hashlib import sha256
from io import BytesIO
from pathlib import Path

import numpy as np
from voice_card import HOP, VoiceCard


class CardTests(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(12)
        self.samples = rng.uniform(-1, 1, 5 * HOP).astype("f")
        self.latents = rng.normal(size=(5, 4, 64)).astype("f")
        self.card = VoiceCard("Juníper", self.latents, self.samples)
        self.raw = self.card.to_bytes()

    def test_playable(self):
        with wave.open(BytesIO(self.raw)) as f:
            self.assertEqual(
                (f.getsampwidth(), f.getframerate(), f.getnchannels()), (2, 48000, 1)
            )
            self.assertEqual(f.getnframes(), 5 * HOP)
            pcm = np.frombuffer(f.readframes(f.getnframes()), "<i2") / 32768
            np.testing.assert_allclose(pcm, self.samples, atol=1 / 32768)

    def test_round_trip(self):
        other = VoiceCard.from_bytes(self.raw)
        self.assertEqual(other.to_bytes(), self.raw)
        self.assertEqual(other.name, self.card.name)
        np.testing.assert_allclose(other.latents, self.latents, rtol=0.004)

    def test_editable_voice(self):
        docs = Path(__file__).resolve().parents[1] / "docs"
        source = docs / "saturn.take.wav"
        card = VoiceCard.read(source)
        self.assertEqual(card.name, "Captain")
        self.assertEqual(card.to_bytes(), (docs / "captain.cast.wav").read_bytes())
        with wave.open(str(source)) as outer, wave.open(str(docs / "saturn.wav")) as plain:
            self.assertEqual(outer.getparams(), plain.getparams())
            self.assertEqual(
                outer.readframes(outer.getnframes()), plain.readframes(plain.getnframes())
            )
        data = source.read_bytes()
        with self.assertRaises(ValueError):
            VoiceCard.from_bytes(data)  # The strict reader still expects a C2V1 card.
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "damaged.wav"
            pos = 44 + int.from_bytes(data[40:44], "little")
            for i in (4, 40, pos, pos + 4, pos + 8, pos + 12, pos + 16, len(data) - 33):
                broken = bytearray(data)
                broken[i] ^= 1
                broken[-32:] = sha256(broken[:-32]).digest()
                path.write_bytes(broken)
                with self.assertRaises(ValueError):
                    VoiceCard.read(path)
            path.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
            with self.assertRaises(ValueError):
                VoiceCard.read(path)

    def test_bundled_references(self):
        samples = Path(__file__).resolve().parents[1] / "public" / "voices"
        cards = list(samples.glob("*.cast.wav"))
        self.assertEqual(len(cards), 4)
        for path in cards:
            card = VoiceCard.read(path)
            self.assertEqual(card.origin, "recording")
            self.assertEqual(card.name.lower(), path.name.split(".")[0])
            self.assertEqual(card.to_bytes(), path.read_bytes())

    def test_corrupt(self):
        for pos in (0, 4, 40, 44, 90, -37, -1):
            broken = bytearray(self.raw)
            broken[pos] ^= 1
            self.assertRaises(ValueError, VoiceCard.from_bytes, bytes(broken))
        for size in (0, 10, 100, 50000):
            self.assertRaises(ValueError, VoiceCard.from_bytes, self.raw[:size])

    def test_nonfinite_even_with_digest(self):
        raw = bytearray(self.raw[:-32])
        raw[-2:] = b"\x80\x7f"
        self.assertRaises(
            ValueError, VoiceCard.from_bytes, bytes(raw) + sha256(raw).digest()
        )

    def test_invalid_names(self):
        for name in ("", " slash", "a/b", "a\\z", "a\nb", "x" * 37):
            with self.assertRaises(ValueError):
                VoiceCard(name, self.latents, self.samples).to_bytes()


if __name__ == "__main__":
    unittest.main()
