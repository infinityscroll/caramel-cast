# Measurements

These are small local checks from 17 December 2026 on a Mac with an Apple M5. Scripts run from the parent directory of this folder.

## PDF.js QuickJS speed

[First pass](quickjs-first.json) and [repeat pass](quickjs.json) use Node 24.24.0 to host the QuickJS WebAssembly binary shipped in `pdfjs-dist` 6.5.438. The test sentence is “This PDF can speak. Type a sentence and press play.” Each pass launches four fresh engines in reference, optimized, optimized, reference order. Each engine speaks twice. The samples, checksum and parsing time are logged separately.

| Kernel | First call times in ms | Median | Repeat times in ms |
| --- | --- | --- | --- |
| Reference | 2981, 2940, 3051, 3118 | 3016 | 3025, 2908, 2937, 2938 |
| Optimized | 1615, 1617, 1606, 1608 | 1611.5 | 1662, 1671, 1581, 1571 |

All calls rendered 79,616 samples or 3.317 seconds. Median first synthesis was 1.87 times as fast with the optimized loops. The first call includes unpacking weights. Times exclude launching the WebAssembly engine, parsing JavaScript, calculating the audio checksum, interacting with a PDF reader and playing the sound. Performance in a particular reader depends on its runtime and host. The JSON uses basenames for the two scripts.

```sh
python build.py --reference
python build.py --verify-lexicon tiny.js reference.js
npm install --no-save --ignore-scripts pdfjs-dist@6.5.438
node eval/quickjs.mjs reference.js tiny.js
node test.cjs reference.js
```

Alternatively, set `PDFJS_DIR` to an existing `pdfjs-dist` directory. The Node comparison verifies sample differences directly across 24 prompts. On this machine all samples matched. Concatenated little-endian PCM16 has SHA-256 `9721bf4099bfc3cc187d117c5dfe6e42a0bc5bfface074c9034d917ccbfb660f`.

## Dictionary fidelity

The verification command loads each bundle in a temporary realm, exposes its private dictionary lookup in that realm and compares every decoded entry to the source table after applying the documented word replacements. It also checks several missing keys. All 124,932 entries matched. A separate check against the first encoder, which compressed only the spelling prefixes, returned exactly the same pronunciations. Reusing phoneme prefixes also lowered the deflated engine size from 1,079,562 to 893,051 bytes.

## English readback

[The 24 prompts](prompts.json) cover short, mostly common English phrases. None was an exact normalized match to a selected teacher sentence. Some were used for development listening, so this is a smoke test. It measures transcription by a particular recognizer. It cannot establish general speech accuracy, naturalness or reader support.

Whisper base.en recognized 23 lines exactly after normalization, with one edit in 199 reference words. It heard “and your coat” as “in your coat.” See [every line from the shipped voice](scores.json) and [the retrained voice](retrained-scores.json). The millisecond fields in those files are Node VM generation times, separate from the QuickJS results above.

```sh
node eval/assess.cjs tiny.js assessment
python3.12 -m venv .venv-asr
.venv-asr/bin/python -m pip install numpy==2.5.5 scipy==1.18.1 faster-whisper==1.2.1 ctranslate2==4.9.3 huggingface-hub==2.7.0 tokenizers==0.23.3
.venv-asr/bin/hf download Systran/faster-whisper-base.en \
  --revision 3d3d5dee26484f91867d81cb899cfcf72b96be6c \
  model.bin config.json vocabulary.txt tokenizer.json --local-dir recognizer
.venv-asr/bin/python eval/score.py assessment recognizer
```

Only this optional readback check uses an external recognizer. The scorer validates [the model revision](https://huggingface.co/Systran/faster-whisper-base.en/tree/3d3d5dee26484f91867d81cb899cfcf72b96be6c) by its binary SHA-256 and then runs offline. It resamples PCM16 to 16 kHz with a polyphase filter. The recognizer uses CPU int8 with four threads, beam size 3, temperature zero and no preceding text. Scoring lowercases both strings, strips punctuation and treats the numeral 15 as fifteen. It sums word-level Levenshtein edits across lines.
