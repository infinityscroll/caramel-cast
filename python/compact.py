"""Pack and load smaller MLX checkpoints for the original Caramel-2 engine.

Run this locally after fetching the stock model. It never edits the original
files. Copy the accompanying NOTICE and LICENSE when sharing a derived pack.
"""

import argparse
import json
import shutil
from pathlib import Path

import caramel
import mlx.core as mx
import numpy as np
from caramel import (
    VOICES,
    CaramelAcousticModel,
    CaramelEngine,
    CaramelTokenizer,
    CaramelVocoder,
)
from mlx import nn
from mlx.utils import tree_flatten

# Bits for token table / AR backbone / patch encoder / flow / vocoder.
PROFILES = {"pocket": (5, 5, 6, 8, 16), "balanced": (8, 8, 8, 8, 32)}


def quantize(network, profile):
    embedding, ar, encoder, flow, _ = PROFILES[profile]

    def choice(path, module):
        if not isinstance(module, (nn.Linear, nn.Embedding)):
            return False
        if path.endswith("embed_tokens"):
            bits = embedding
        elif ".layers." not in path:
            return False
        elif path.startswith("feat_encoder."):
            bits = encoder
        elif path.startswith("estimator."):
            bits = flow
        else:
            bits = ar
        return {"group_size": 64, "bits": bits}

    nn.quantize(network, class_predicate=choice)


def pack(weights, output, profile):
    """Build an inference-ready checkpoint with pre-fused projections."""
    weights, output = Path(weights), Path(output)
    cfg = json.loads((weights / "config.json").read_text())
    if cfg.get("model") != "caramel-2":
        raise ValueError("Expected the original Caramel-2 weights")
    if output.exists():
        raise FileExistsError("Choose a new output directory")
    if profile not in PROFILES:
        raise ValueError(f"Unknown profile {profile!r}")
    output.mkdir(parents=True)
    for name in ("NOTICE", "LICENSE"):
        shutil.copyfile(
            Path(caramel.__file__).resolve().parents[1] / name, output / name
        )
    for name in ("config.json", "tokenizer.json", "voices.safetensors"):
        shutil.copyfile(weights / name, output / name)

    model = CaramelAcousticModel(cfg)
    model.load_checkpoint(weights / "model.safetensors")
    quantize(model, profile)
    params = dict(tree_flatten(model.parameters()))
    mx.eval(params)
    mx.save_safetensors(str(output / "acoustic.safetensors"), params)
    del params, model

    vocoder = mx.load(str(weights / "vocoder.safetensors"))
    if PROFILES[profile][-1] == 16:
        # Retain the original precision for Snake, the 7-tap filters and biases.
        vocoder = {
            key: (val.astype(mx.float16) if key.endswith((".up_w", ".w3")) else val)
            for key, val in vocoder.items()
        }
    mx.save_safetensors(str(output / "vocoder.safetensors"), vocoder)
    metadata = {
        "source": "https://huggingface.co/naklecha/caramel-2",
        "credit": "Cloudy (https://cloudy.so)",
        "changes": "Fused projections and mixed-precision inference weights",
        "format": 1,
        "profile": profile,
    }
    (output / "compact.json").write_text(json.dumps(metadata, indent=2))
    return sum(f.stat().st_size for f in output.iterdir())


class PackedEngine(CaramelEngine):
    """Use the stock text, cache, flow, scoring and waveform implementations."""

    def __init__(self, weights_dir):
        weights = Path(weights_dir)
        meta = json.loads((weights / "compact.json").read_text())
        if meta["format"] != 1 or meta["profile"] not in PROFILES:
            raise ValueError("Unrecognized compact checkpoint format")
        self.cfg = json.loads((weights / "config.json").read_text())
        self.patch_size = int(self.cfg["patch_size"])
        self.feat_dim = int(self.cfg["feat_dim"])
        self.max_length = int(self.cfg["max_length"])
        self.tokenizer = CaramelTokenizer(weights / "tokenizer.json")
        raw = mx.load(str(weights / "voices.safetensors"))
        self.voices = {}
        for name in VOICES:
            entry = {
                key: raw[f"{name}.{key}"].astype(mx.bfloat16)
                for key in ("bk", "bv", "rk", "rv")
            }
            entry["vec"] = np.asarray(raw[f"{name}.vec"].astype(mx.float32))
            self.voices[name] = entry
        self.model = CaramelAcousticModel(self.cfg)
        quantize(self.model, meta["profile"])
        self.model.load_weights(str(weights / "acoustic.safetensors"), strict=True)
        mx.eval(self.model.parameters())
        self.vocoder = CaramelVocoder(
            weights / "vocoder.safetensors", self.cfg["vocoder_rates"]
        )
        self._flow_steps = {}
        self._ar_steps = {}
        self._sched_cache = {}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("weights", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--profile", choices=PROFILES, default="balanced")
    args = p.parse_args()
    print(f"Packed {pack(args.weights, args.output, args.profile):,} bytes")
