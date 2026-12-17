"""Convert the Dizione dictionary and build front-coded pronunciation blocks."""

import base64
import json


def lexicon(data):
    cfg = json.loads((data / "config.json").read_text(encoding="utf-8"))
    vocab = cfg["vocab"]
    words = {}
    for line in (data / "lexicon.tsv").read_text(encoding="utf-8").splitlines():
        word, phon = line.split("\t")
        p = phon.split()
        if all(v.lstrip("ˈˌ") in vocab for v in p):
            words[word] = [
                vocab[v.lstrip("ˈˌ")]
                + (76 if v.startswith("ˈ") else 152 if v.startswith("ˌ") else 0)
                for v in p
            ]
    # Weak forms of common function words.
    words.update(
        {
            "of": [43, 24],
            "to": [19, 43],
            "for": [23, 45],
            "are": [45],
            "a": [44],
            "an": [43, 33],
            "and": [44, 33, 20],
        }
    )
    return vocab, words


def shared_prefix(a, b):
    """The entry header has one nibble for spelling and one for phones."""
    n = 0
    while n < min(len(a), len(b), 15) and a[n] == b[n]:
        n += 1
    return n


def pronunciations(model):
    _, words = lexicon(model)
    words.update(
        {
            "read": [36, 125, 20],
            "ai": [135, 136],
            "openai": [138, 17, 43, 33, 135, 136],
            "pdf": [17, 125, 20, 125, 126, 23],
            "tts": [19, 125, 19, 125, 126, 27],
            "chatgpt": [39, 127, 19, 40, 125, 17, 125, 19, 125],
            "webgpu": [38, 126, 18, 40, 125, 17, 125, 37, 133],
            "gpt": [40, 125, 17, 125, 19, 125],
            "gpu": [40, 125, 17, 125, 37, 133],
        }
    )
    return words


def lex(code, model):
    words = pronunciations(model)
    symbols = sorted({x for p in words.values() for x in p})
    assert len(symbols) < 128
    keys = sorted(words)
    blocks = []
    offset = 0
    payload = []
    for i in range(0, len(keys), 96):
        part = keys[i : i + 96]
        blocks.append([part[0], offset, len(part)])
        previous = ""
        previous_phones = []
        data = bytearray()
        for word in part:
            phones = words[word]
            # Keep one literal at the end of each run for its high-bit terminator.
            letters = min(shared_prefix(previous, word), len(word) - 1)
            sound = min(shared_prefix(previous_phones, phones), len(phones) - 1)
            if letters < 0 or sound < 0:
                raise ValueError(f"Empty dictionary entry for {word!r}")
            data.append((letters << 4) | sound)
            data.extend(word[letters:].encode("ascii"))
            data[-1] |= 128
            data.extend(symbols.index(t) for t in phones[sound:])
            data[-1] |= 128
            previous = word
            previous_phones = phones
        blob = base64.b64encode(data).decode("ascii")
        payload.append(blob)
        offset += len(blob)
    print(len(words), "words", offset, "base64 bytes")
    return (
        code.replace("/*INDEX*/", json.dumps(blocks, separators=(",", ":")))
        .replace("/*DICT*/", json.dumps("".join(payload)))
        .replace("/*SYMBOLS*/", json.dumps(symbols))
    )
