"""Optional, entirely offline text and speaker checks for Cast's four example cards."""

import argparse
import json
import math
import re
from pathlib import Path

import numpy as np
import sherpa_onnx as ort
import soundfile as sf
from faster_whisper import WhisperModel
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[1]
VOICES = sorted((ROOT / "public/voices").glob("*.cast.wav"))


def words(text, normalize=True):
    plain = text.lower().replace("'", "").replace("’", "")
    tokens = re.findall("[a-z0-9]+", re.sub(r"<p:\d+>", " ", plain))
    # The fixed suite has a single number. Whisper writes "twenty" as "20".
    if normalize:
        return ["twenty" if token == "20" else token for token in tokens]
    return tokens


def distance(a, b):
    old = list(range(len(b) + 1))
    for i, token in enumerate(a):
        new = [i + 1]
        for j, observed in enumerate(b):
            new.append(min(new[j] + 1, old[j + 1] + 1, old[j] + (token != observed)))
        old = new
    return old[-1]


def mono16k(path):
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    g = math.gcd(rate, 16000)
    return resample_poly(audio.mean(axis=1), 16000 // g, rate // g).astype("f")


def score(models, folders):
    model = WhisperModel(
        str(models / "asr"),
        device="cpu",
        compute_type="int8",
        cpu_threads=4,
        local_files_only=True,
    )
    speaker = ort.SpeakerEmbeddingExtractor(
        ort.SpeakerEmbeddingExtractorConfig(
            model=str(models / "wespeaker_en_voxceleb_resnet34_LM.onnx"),
            num_threads=3,
            debug=False,
            provider="cpu",
        )
    )

    def embed(x):
        stream = speaker.create_stream()
        stream.accept_waveform(16000, x)
        stream.input_finished()
        vector = np.asarray(speaker.compute(stream), dtype="f")
        return vector / np.linalg.norm(vector)

    refs = np.stack([embed(mono16k(f)) for f in VOICES])
    names = [f.name.split(".")[0] for f in VOICES]
    for folder in folders:
        report = json.loads((folder / "trials.json").read_text())
        trials = report["trials"]
        for trial in trials:
            audio = mono16k(folder / trial["file"])
            segments, _ = model.transcribe(
                audio,
                beam_size=3,
                temperature=0.0,
                language="en",
                condition_on_previous_text=False,
            )
            heard = " ".join(s.text.strip() for s in segments)
            similarities = refs @ embed(audio)
            trial["heard"] = heard
            trial["edits"] = distance(words(trial["text"]), words(heard))
            trial["literal_edits"] = distance(
                words(trial["text"], False), words(heard, False)
            )
            trial["words"] = len(words(trial["text"]))
            trial["closest"] = names[similarities.argmax()]
            trial["cosine"] = round(float(similarities[names.index(trial["voice"])]), 4)
        checks = {
            "literal_edits": sum(t["literal_edits"] for t in trials),
            "asr_edits": sum(t["edits"] for t in trials),
            "words": sum(t["words"] for t in trials),
            "closest_of_four": sum(t["voice"] == t["closest"] for t in trials),
            "takes": len(trials),
            "median_cosine": round(float(np.median([t["cosine"] for t in trials])), 4),
        }
        print(folder, checks, flush=True)
        (folder / "scores.json").write_text(
            json.dumps({**checks, **report}, indent=2) + "\n"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("models", type=Path)
    parser.add_argument("folders", nargs="+", type=Path)
    args = parser.parse_args()
    score(args.models, args.folders)
