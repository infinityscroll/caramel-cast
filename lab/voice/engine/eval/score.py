"""Read back fixed prompts using a separate CPU speech recognizer."""

import hashlib
import json
import re
import sys
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel
from scipy.signal import resample_poly


def normalize(text):
    return re.findall(
        r"[a-z]+|[0-9]+", text.lower().replace("15", "fifteen").replace("'", "")
    )


def distance(a, b):
    row = list(range(len(b) + 1))
    for i, x in enumerate(a):
        r = [i + 1]
        for j, y in enumerate(b):
            r.append(min(r[-1] + 1, row[j + 1] + 1, row[j] + int(x != y)))
        row = r
    return row[-1]


def run(root, folder):
    if (
        hashlib.sha256((folder / "model.bin").read_bytes()).hexdigest()
        != "2a166925539a16005f14ff328359f9b9adb9dc4fb631bb3b227526862e93e2ef"
    ):
        raise ValueError("Use the pinned Whisper base.en")
    model = WhisperModel(
        str(folder),
        device="cpu",
        compute_type="int8",
        cpu_threads=4,
        local_files_only=True,
    )
    d = json.loads((root / "run.json").read_text())
    errors = words = 0
    for i, rec in enumerate(d["utterances"]):
        y = np.fromfile(root / f"{i}.raw", dtype="<i2").astype("f") / 32768
        pieces, _ = model.transcribe(
            resample_poly(y, 2, 3),
            language="en",
            beam_size=3,
            temperature=0.0,
            condition_on_previous_text=False,
        )
        text = " ".join(p.text.strip() for p in pieces)
        a, b = normalize(rec["text"]), normalize(text)
        n = distance(a, b)
        errors += n
        words += len(a)
        rec.update(heard=text, edits=n, words=len(a))
        print(i, n, rec["text"], "=>", text)
    d.update(
        total_edits=errors,
        total_words=words,
        wer=errors / words,
        exact_lines=sum(t["edits"] == 0 for t in d["utterances"]),
    )
    print(errors, words, errors / words, d["exact_lines"])
    (root / "scores.json").write_text(json.dumps(d, indent=2))


if __name__ == "__main__":
    run(Path(sys.argv[1]), Path(sys.argv[2]))
