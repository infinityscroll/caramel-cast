"""Verify the original phoneme selection from local copies of the book editions."""

import gzip
import hashlib
import json
import random
import re
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from src.lexicon import lexicon


def phones(text, vocab, words):
    out = [1]
    for w in re.findall(r"[a-z]+(?:'[a-z]+)*|[,.?!]", text.lower()):
        if w in ",.?!":
            if out[-1] >= 17:
                out.append(vocab[w])
        else:
            if w not in words:
                return None
            if out[-1] >= 17:
                out.append(3)
            out.extend(words[w])
    if out[-1] >= 17:
        out.append(6)
    out.append(2)
    return np.array(out, dtype=np.uint8)


def corpus(books):
    lines = []
    manifest = json.loads((HERE / "books.json").read_text(encoding="utf-8"))
    for name, edition in sorted(manifest.items()):
        f = books / name
        if hashlib.sha256(f.read_bytes()).hexdigest() != edition["sha256"]:
            raise ValueError(
                f"Source changed for {f}. Use the bundled inputs.bin.gz to retrain the original."
            )
        txt = (
            f.read_text(encoding="utf-8")
            .split("*** START OF THE PROJECT GUTENBERG EBOOK ")[-1]
            .split("***", 1)[-1]
            .split("*** END OF THE PROJECT")[0]
        )
        txt = (
            txt.lower()
            .replace("’", "'")
            .replace("—", ", ")
            .replace(";", ", ")
            .replace(":", ", ")
        )
        txt = re.sub(r"[^a-z'.,!?]+", " ", txt)
        for sentence in re.findall(r"[^!?.]+[!?.]", txt):
            sentence = sentence.strip(" ,.'")
            if not sentence:
                continue
            words = sentence.split()
            if 2 <= len(words) <= 16:
                lines.append(sentence if sentence[-1] in "?!" else sentence + ".")
    lines = list(dict.fromkeys(lines))
    random.Random(96).shuffle(lines)
    return lines


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Pass a folder of original book files listed in books.json")
    v, w = lexicon(HERE.parent / "model")
    inputs = []
    for line in corpus(Path(sys.argv[1])):
        p = phones(line, v, w)
        if p is not None and 10 <= len(p) <= 80:
            inputs.append(p)
        if len(inputs) == 6800:
            break
    data = np.concatenate(inputs).tobytes()
    if data != gzip.decompress((HERE / "inputs.bin.gz").read_bytes()):
        raise ValueError("Reconstructed inputs differ")
    print("Verified", len(inputs), "inputs, SHA-256", hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    main()
