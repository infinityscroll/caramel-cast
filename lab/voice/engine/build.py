"""Build the single-file offline voice from the student and pronunciation data."""

import argparse
import base64
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from src.kernels import substitute
from src.lexicon import lex, pronunciations

HERE = Path(__file__).resolve().parent
MODEL = HERE / "model"
SRC = HERE / "src"


def pack_weights(source):
    layout = []
    data = bytearray()
    for key, v in np.load(source).items():
        while len(data) % 4:
            data.append(0)
        if v.ndim == 1:
            layout.append([key, len(data), len(v), 0])
            data += v.astype("<f4").tobytes()
        else:
            m = v.reshape(len(v), -1)
            layout.append([key, len(data), *m.shape])
            scale = np.maximum(1e-8, np.max(np.abs(m), axis=1) / 127)
            data += scale.astype("<f4").tobytes()
            data += np.rint(m / scale[:, None]).astype(np.int8).tobytes()
    return layout, base64.b64encode(data).decode("ascii")


def build(weights, reference=False):
    layout, data = pack_weights(weights)
    s = (
        (SRC / "network.js")
        .read_text(encoding="ascii")
        .replace("/*LAYOUT*/", json.dumps(layout))
        .replace("/*BINARY*/", json.dumps(data))
    )
    s += "\n" + (SRC / "dsp.js").read_text(encoding="ascii") + "\n"
    s = substitute(s, reference)
    s += lex((SRC / "front.js").read_text(encoding="ascii"), MODEL)
    return s.encode("ascii")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, default=MODEL / "student.npz")
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify the existing output instead of writing it",
    )
    parser.add_argument(
        "--reference", action="store_true", help="include the simple scalar kernels"
    )
    parser.add_argument(
        "--verify-lexicon",
        nargs="*",
        type=Path,
        metavar="JS",
        help="check all dictionary entries in one or more existing bundles against source",
    )
    args = parser.parse_args()
    if args.out is None:
        args.out = HERE / ("reference.js" if args.reference else "tiny.js")
    if args.verify_lexicon is not None:
        subprocess.run(
            [
                "node",
                HERE / "eval" / "lexicon.cjs",
                *(args.verify_lexicon or [args.out]),
            ],
            input=json.dumps(pronunciations(MODEL)).encode("utf8"),
            check=True,
        )
        sys.exit(0)
    bundle = build(args.weights, args.reference)
    if args.check:
        if args.out.read_bytes() != bundle:
            raise SystemExit(f"{args.out} does not match this build")
        print("Verified", len(bundle), "bytes")
    else:
        args.out.write_bytes(bundle)
        print(args.out, len(bundle), "bytes")
