"""Distill duration, pitch and cepstral targets from tiny-voca F2 on public-domain text."""

import argparse
import gzip
import hashlib
import time
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import onnx
import onnxruntime as ort

HERE = Path(__file__).resolve().parent
MODEL_SHA = "fe6d918791a15b82e37465981d7f27a070e46b46635e5a3482fc8dff87a1ae46"
URL = "https://huggingface.co/n4ze3m/tiny-voca/resolve/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600/onnx/model.onnx"
INPUTS_SHA = "c0961cef64662e5c12381789a333849716d09b8c5e51af1ace86858520b8facd"


def load_teacher(path):
    if path.exists():
        raw = path.read_bytes()
    else:
        print("Downloading pinned tiny-voca ONNX file")
        with urlopen(URL, timeout=300) as stream:
            raw = stream.read()
    if hashlib.sha256(raw).hexdigest() != MODEL_SHA:
        raise ValueError("Wrong teacher hash")
    if not path.exists():
        path.write_bytes(raw)
    return raw


def load_inputs():
    raw = gzip.decompress((HERE / "inputs.bin.gz").read_bytes())
    if hashlib.sha256(raw).hexdigest() != INPUTS_SHA:
        raise ValueError("Incorrect training inputs")
    data = np.frombuffer(raw, dtype="u1")
    return np.split(data, np.flatnonzero(data == 1)[1:])


def teacher(raw):

    m = onnx.load_from_string(raw)
    g = m.graph
    del g.output[0]
    for name, n in [("Clip_7", 1), ("harmonic/Add", 98), ("noise/Add", 36)]:
        shape = [1, "frames", n] if n > 1 else [1, "frames"]
        g.output.append(
            onnx.helper.make_tensor_value_info(
                "/" + name + "_output_0", onnx.TensorProto.FLOAT, shape
            )
        )
    # Keep only the transitive parents of the requested outputs. The waveform head isn't run.
    wanted = {x.name for x in g.output}
    kept = []
    for n in reversed(g.node):
        if not wanted.isdisjoint(n.output):
            kept.append(n)
            wanted.update(n.input)
    del g.node[:]
    g.node.extend(reversed(kept))
    keep = [x for x in g.initializer if x.name in wanted]
    del g.initializer[:]
    g.initializer.extend(keep)
    opt = ort.SessionOptions()
    opt.intra_op_num_threads = 3
    opt.inter_op_num_threads = 1
    return ort.InferenceSession(
        m.SerializeToString(), sess_options=opt, providers=["CPUExecutionProvider"]
    )


def predict(session, p, voice=0):
    args = {
        "tokens": (p % 76)[None].astype("int64"),
        "stress": (p // 76)[None].astype("int64"),
        "voice": np.array([voice], np.int64),
        "speed": np.array([1.0], "f"),
        "pitch_shift": np.zeros(1, "f"),
        "pitch_range": np.ones(1, "f"),
    }
    d, f, h, n = session.run(None, args)
    assert d.sum() == h.shape[1] == n.shape[1] == f.shape[1]
    return d[0].astype("i2"), np.concatenate(
        [np.log(f[0, :, None] / 200), h[0], n[0]], axis=-1
    ).astype("f2")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--model",
        type=Path,
        default=Path("teacher.onnx"),
        help="cache or existing local teacher",
    )
    parser.add_argument("--out", type=Path, default=Path("labels0"))
    args = parser.parse_args()
    inputs = load_inputs()
    session = teacher(load_teacher(args.model))
    args.out.mkdir(exist_ok=True, parents=True)
    start = time.monotonic()
    for i in range(0, len(inputs), 200):
        target = args.out / f"{i // 200:04}.npz"
        ps, ds, ys = [], [], []
        for p in inputs[i : i + 200]:
            d, y = predict(session, p)
            ps.append(p)
            ds.append(d)
            ys.append(y)
        np.savez(
            target, p=np.concatenate(ps), d=np.concatenate(ds), y=np.concatenate(ys)
        )
        print(target, len(ps), sum(map(len, ys)), round(time.monotonic() - start, 2))


if __name__ == "__main__":
    main()
