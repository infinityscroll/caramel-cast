"""Recompute the table from the published per-take measurements. Standard library only."""

import json
import re
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parent
MODES = ("q8-10", "q8-7", "q8-fast", "stream", "fast", "balanced", "pocket")


def tokens(text, normalize):
    result = re.findall(
        "[a-z0-9]+",
        re.sub(r"<p:\d+>", " ", text.lower().replace("'", "").replace("’", "")),
    )
    return ["twenty" if normalize and token == "20" else token for token in result]


def edits(a, b):
    costs = list(range(len(b) + 1))
    for i, word in enumerate(a):
        next_row = [i + 1]
        for j, recognized in enumerate(b):
            next_row.append(
                min(costs[j + 1] + 1, next_row[j] + 1, costs[j] + (word != recognized))
            )
        costs = next_row
    return costs[-1]


def recompute(report):
    trials = report["trials"]
    for take in trials:
        for key, normalized in (("edits", True), ("literal_edits", False)):
            expected = tokens(take["text"], normalized)
            actual = tokens(take["heard"], normalized)
            if take[key] != edits(expected, actual) or take["words"] != len(expected):
                raise ValueError(f"Transcript mismatch for {take['file']}")
    return {
        "throughput": round(
            sum(t["audio_s"] for t in trials) / sum(t["render_s"] for t in trials), 3
        ),
        "median_first_ms": round(median(t["first_chunk_ms"] for t in trials), 2),
        "asr_edits": sum(t["edits"] for t in trials),
        "literal_edits": sum(t["literal_edits"] for t in trials),
        "words": sum(t["words"] for t in trials),
        "closest_of_four": sum(t["voice"] == t["closest"] for t in trials),
        "takes": len(trials),
        "median_cosine": round(median(t["cosine"] for t in trials), 4),
    }


def main():
    print("Mode      Speed    First       ASR   Literal  Closest    Cosine")
    lines = json.loads((ROOT / "lines.json").read_text())
    expected = {
        (voice, text, 697)
        for voice in ("ada", "emil", "rue", "felix")
        for text in lines
    }
    for mode in MODES:
        report = json.loads((ROOT / "measurements" / (mode + ".json")).read_text())
        trials = report["trials"]
        observed = {(t["voice"], t["text"], t["seed"]) for t in trials}
        if observed != expected or len(trials) != len(expected):
            raise ValueError(f"{mode} has unpaired trials")
        stats = recompute(report)
        for key, value in stats.items():
            if report[key] != value:
                raise ValueError(
                    f"{mode} {key} disagrees with stored value. Computed {value}"
                )
        print(
            f"{mode:<9} {stats['throughput']:.3f}×  {stats['median_first_ms']:6.2f}ms  "
            f"{stats['asr_edits']:2}/{stats['words']}   {stats['literal_edits']:2}/{stats['words']}    "
            f"{stats['closest_of_four']:2}/{stats['takes']}    {stats['median_cosine']:.4f}"
        )
    print("\nSeparate exploratory set (ten references, two scripts)")
    exploratory = json.loads((ROOT / "measurements" / "exploratory.json").read_text())
    for name, rows in exploratory.items():
        print(
            name,
            sum(v["err"] for v in rows.values()),
            "edits in",
            sum(v["words"] for v in rows.values()),
            "words,",
            sum(v["matched"] for v in rows.values()),
            "closest matches in",
            len(rows),
            "takes",
        )


if __name__ == "__main__":
    main()
