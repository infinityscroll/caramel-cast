# SPDX-License-Identifier: Apache-2.0
"""Recover the digit demo's PCM from copied text or a saved form."""
from argparse import ArgumentParser
from base64 import b64decode
from hashlib import sha256
from pathlib import Path
import re
import wave


def read_pcm(source):
    if source.stat().st_size > 12_000_000:
        raise ValueError("Choose a text export or a saved copy of this demo.")
    if source.suffix.lower() == ".pdf":
        from pypdf import PdfReader
        # Read form data only. No actions are evaluated.
        text = PdfReader(source).get_form_text_fields().get("pcm", "")
    else:
        text = source.read_text(encoding="ascii")
    encoded = "".join(text.split())
    # Each 10 ms frame has 480 samples or 1,280 Base64 characters.
    if len(encoded) % 1280 or not 29 <= len(encoded)//1280 <= 378:
        raise ValueError("Copy the entire audio output box after rendering the digits.")
    raw = b64decode(encoded, validate=True)
    if len(raw) % 960:
        raise ValueError("Incomplete PCM frame.")
    return raw


def write_wave(data, destination):
    with destination.open("xb") as out:
        with wave.open(out, "wb") as wav:
            wav.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
            wav.writeframes(data)
    print(f"{len(data)//2:,} samples, {len(data)/96000:.2f} seconds")
    print("PCM SHA-256", sha256(data).hexdigest())
    print("WAV SHA-256", sha256(destination.read_bytes()).hexdigest())


def compare(data, features, digits):
    import numpy as np

    digits = digits.replace(" ", "")
    if not re.fullmatch("[0-9]{1,6}", digits):
        raise ValueError("Supply the one to six digits shown by the PDF.")
    pieces = []
    with np.load(features, allow_pickle=False) as f:
        for k in digits:
            y = f["ref"+k].astype(np.float64)
            y *= min(0.82/np.max(abs(y)), 0.103/np.sqrt(np.mean(y**2)))
            y[:480] *= np.linspace(0, 1, 480)
            y[-1440:] *= np.linspace(1, 0, 1440)
            if pieces:
                pieces.append(np.zeros(2880))
            pieces.append(y)
    reference = np.concatenate(pieces)
    signal = np.frombuffer(data, dtype="<i2").astype(np.float64) / 32768
    if reference.shape != signal.shape:
        raise ValueError("The sample count differs from the expected digit sequence.")
    snr = 10*np.log10(np.sum(reference**2) / np.sum((signal-reference)**2))
    correlation = np.corrcoef(signal, reference)[0, 1]
    print(f"SNR {snr:.2f} dB, waveform correlation {correlation:.7f}")
    return snr, correlation


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Saved Base64 text or a filled PDF")
    parser.add_argument("output", type=Path, help="New WAV filename")
    parser.add_argument("--compare", type=Path, help="Features produced by prepare.py")
    parser.add_argument("--digits", help="Rendered digit string for comparison")
    args = parser.parse_args()
    if (args.compare is None) != (args.digits is None):
        parser.error("--digits and --compare must be used together")
    try:
        pcm = read_pcm(args.source)
        if args.compare:
            compare(pcm, args.compare, args.digits)
        write_wave(pcm, args.output)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
