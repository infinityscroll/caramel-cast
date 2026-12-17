"""Caramel Cast v1. The PCM preview plays in a standard WAV player.

Read and write the same bounded RIFF template as the browser. Each 160 ms
patch costs 512 bytes, plus one short UTF-8 label and a SHA-256 checksum.
"""

import struct
import unicodedata
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

import numpy as np

RATE = 48000
HOP = 7680
PATCH = 256
MAX_CARD_BYTES = 1_600_000
MAX_TAKE_BYTES = 44 + 2 * 40 * RATE + 20 + 65536 + MAX_CARD_BYTES + 32
_TAKE = struct.Struct("<4sI4sII")
_WAVE = struct.Struct("<4sI8sIHHIIHH4sI")
_CAST = struct.Struct("<4sI4sHHII")


def _header(nbytes, audio_bytes):
    return _WAVE.pack(
        b"RIFF",
        nbytes - 8,
        b"WAVEfmt ",
        16,
        1,
        1,
        RATE,
        RATE * 2,
        2,
        16,
        b"data",
        audio_bytes,
    )


def _check(name, latents):
    if (
        not name
        or len(name) > 36
        or name != name.strip()
        or any(
            c in ("/", "\\") or unicodedata.category(c) in ("Cc", "Cf", "Cs")
            for c in name
        )
    ):
        raise ValueError("Use 1–36 characters without slashes or control characters.")
    if latents.shape[1:] != (4, 64) or not 4 <= len(latents) <= 100:
        raise ValueError("A voice card holds 0.64 to 16 seconds of Caramel audio.")
    if (
        not np.isfinite(latents).all()
        or np.max(abs(latents)) > 256
        or np.sum(latents.astype(np.float64) ** 2) < 1e-6
    ):
        raise ValueError("Invalid or empty voice data.")


def _take_voice(data: bytes, pos: int, length: int) -> bytes:
    bad = "Choose an unmodified Cast .take.wav file."
    if (
        len(data) > MAX_TAKE_BYTES
        or pos + _TAKE.size + 32 > len(data)
        or not 0 < length <= 2 * 40 * RATE
        or length % (2 * HOP)
        or data[: _WAVE.size] != _header(len(data), length)
    ):
        raise ValueError(bad)
    _, size, version, script, voice = _TAKE.unpack_from(data, pos)
    start = pos + _TAKE.size + script + script % 2
    if (
        size != len(data) - pos - 8
        or version != b"C2T1"
        or not 0 < script <= 65536
        or not 0 < voice <= MAX_CARD_BYTES
        or start + voice + 32 != len(data)
        or (script % 2 and data[start - 1])
        or sha256(data[:-32]).digest() != data[-32:]
    ):
        raise ValueError(bad)
    return data[start:-32]


@dataclass(frozen=True)
class VoiceCard:
    name: str
    latents: np.ndarray
    samples: np.ndarray
    origin: str = "design"

    def to_bytes(self) -> bytes:
        _check(self.name, self.latents)
        if (
            self.samples.shape != (len(self.latents) * HOP,)
            or not np.isfinite(self.samples).all()
        ):
            raise ValueError("Invalid audio length or non-finite preview.")
        if self.origin not in {"design", "recording"}:
            raise ValueError("Unknown origin.")
        pcm = np.clip(
            np.floor(self.samples.astype(np.float64) * 32768 + 0.5), -32768, 32767
        ).astype("<i2")
        raw = np.ascontiguousarray(self.latents, dtype="<f4").view("<u4")
        bf16 = ((raw + 0x7FFF + ((raw >> 16) & 1)) >> 16).astype("<u2")
        name = self.name.encode()
        payload = name + bytes(len(name) % 2) + bf16.tobytes()
        chunk = (
            _CAST.pack(
                b"cAST",
                len(payload) + 16 + 32,
                b"C2V1",
                len(bf16),
                len(name),
                int(self.origin == "recording"),
                0,
            )
            + payload
        )
        n = _WAVE.size + pcm.nbytes + len(chunk) + 32
        data = _header(n, pcm.nbytes) + pcm.tobytes() + chunk
        return data + sha256(data).digest()

    @classmethod
    def read(cls, path: Path):
        with Path(path).open("rb") as stream:
            data = stream.read(MAX_TAKE_BYTES + 1)
        # Extract one ordinary card. Native clients never act on the script.
        if len(data) >= _WAVE.size:
            length = _WAVE.unpack_from(data)[-1]
            pos = _WAVE.size + length
            if data[pos : pos + 4] == b"tAKE":
                data = _take_voice(data, pos, length)
        return cls.from_bytes(data)

    @classmethod
    def from_bytes(cls, data: bytes):
        n = len(data)
        bad = "Choose an unmodified Caramel .cast.wav file."
        if n < _WAVE.size + _CAST.size + 32 or n > MAX_CARD_BYTES:
            raise ValueError(bad)
        length = _WAVE.unpack_from(data)[-1]
        pos = _WAVE.size + length
        if pos + _CAST.size + 32 > n or data[: _WAVE.size] != _header(n, length):
            raise ValueError(bad)
        tag, size, version, count, name_len, flags, reserved = _CAST.unpack_from(
            data, pos
        )
        index = pos + _CAST.size
        start = index + name_len + name_len % 2
        if (
            tag != b"cAST"
            or version != b"C2V1"
            or size != n - pos - 8
            or not 4 <= count <= 100
            or not 1 <= name_len <= 144
            or flags > 1
            or reserved
            or count * HOP * 2 != length
            or start + count * PATCH * 2 + 32 != n
            or (name_len % 2 and data[start - 1])
        ):
            raise ValueError(bad)
        if data[-32:] != sha256(data[:-32]).digest():
            raise ValueError("Voice card checksum mismatch.")
        name = data[index : index + name_len].decode("utf-8")
        bits = np.frombuffer(data, "<u2", count * PATCH, start).astype("<u4") << 16
        latents = bits.view("<f4").reshape(count, 4, 64)
        _check(name, latents)
        samples = (
            np.frombuffer(data, "<i2", length // 2, _WAVE.size).astype(np.float32)
            / 32768
        )
        return cls(name, latents, samples, "recording" if flags else "design")
