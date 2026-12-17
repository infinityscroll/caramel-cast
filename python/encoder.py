"""MLX implementation of the OpenBMB VoxCPM2 AudioVAE mean encoder.

See THIRD_PARTY.md. This is the only optional weight needed to create a
voice card from a recording. Importing an existing card does not use it.
"""

import hashlib
from math import gcd
from pathlib import Path

import mlx.core as mx
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly
from voice_card import HOP, VoiceCard

RATE = 16_000
BLOCK = 2560
SHA256 = "36486f05e5c841139f9a3c6b33d7d84d61e2b85f7ce154bd668a7bc6b5eebdf5"


def _snake(x, alpha):
    s = mx.sin(alpha * x)
    return x + (1.0 / (alpha + 1e-9)) * (s * s)


class Encoder:
    def __init__(self, path: Path):
        with path.open("rb") as handle:
            if hashlib.file_digest(handle, "sha256").hexdigest() != SHA256:
                raise ValueError(
                    "AudioVAE checksum mismatch. Download the pinned safetensors file."
                )
        raw = mx.load(str(path))
        self.weights = {}
        for key, v in raw.items():
            if not key.startswith("encoder.") or key.startswith("encoder.fc_logvar"):
                continue
            prefix, attr = key.rsplit(".", 1)
            name = prefix.removeprefix("encoder.")
            if attr == "alpha":
                self.weights[name] = v.reshape(-1)
            if attr == "weight_v":
                norm = mx.sqrt((v * v).sum(axis=(1, 2), keepdims=True))
                w = v * raw[prefix + ".weight_g"] / norm
                self.weights[name] = (
                    mx.contiguous(w.transpose(0, 2, 1)),
                    raw[prefix + ".bias"],
                )
        mx.eval(self.weights)

    def _conv(self, x, name, stride=1, dilation=1):
        w, bias = self.weights[name]
        width = w.shape[1]
        if width == 1:
            return x @ w[:, 0].T + bias
        pad = (width - 1) * dilation + 1 - stride
        padded = mx.pad(x, [(0, 0), (pad, 0), (0, 0)])
        groups = x.shape[-1] // w.shape[-1]
        return (
            mx.conv1d(padded, w, stride=stride, dilation=dilation, groups=groups) + bias
        )

    def encode(self, samples):
        x = mx.array(
            np.pad(samples, (0, -len(samples) % BLOCK)), dtype=mx.float32
        ).reshape(1, -1, 1)
        x = self._conv(x, "block.0")
        for stage, rate in enumerate((2, 5, 8, 8), 1):
            block = f"block.{stage}.block."
            for j, dil in enumerate((1, 3, 9)):
                key = f"{block}{j}.block."
                h = self._conv(
                    _snake(x, self.weights[key + "0"]), key + "1", dilation=dil
                )
                x = x + self._conv(_snake(h, self.weights[key + "2"]), key + "3")
                mx.eval(x)
            x = self._conv(
                _snake(x, self.weights[block + "3"]), block + "4", stride=rate
            )
        return np.array(self._conv(x, "fc_mu")).reshape(-1, 4, 64)


def from_recording(path: Path, name: str, encoder_file: Path):
    with sf.SoundFile(path) as source:
        if not 8000 <= source.samplerate <= 192000 or source.channels > 8:
            raise ValueError("Use mono or stereo audio at 8–192 kHz.")
        if not 2 <= len(source) / source.samplerate <= 12:
            raise ValueError("Choose 2–12 seconds of clean speech from one speaker.")
        audio = source.read(dtype="float32", always_2d=True).mean(axis=1)
        sr = source.samplerate
    if (
        not np.isfinite(audio).all()
        or np.mean(audio**2) < 1e-7
        or np.max(abs(audio)) < 0.002
    ):
        raise ValueError("The clip is too quiet or empty. Try a clearer recording.")
    divisor = gcd(sr, RATE)
    pcm = resample_poly(audio, RATE // divisor, sr // divisor).astype("f")
    features = Encoder(encoder_file).encode(pcm)
    # Preview the actual clip, padded to the same 160 ms boundary as the model.
    preview = resample_poly(pcm, 3, 1)
    preview = np.pad(preview, (0, len(features) * HOP - len(preview)))
    return VoiceCard(name, features, preview, "recording")
