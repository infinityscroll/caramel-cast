# TinyVoice

One script turns short English text into 24 kHz mono speech and estimated word times. It runs the pronunciation lookup, a 179,545-parameter neural network and the waveform synthesizer locally. It needs a JavaScript engine with typed arrays and little-endian floats. Audio playback belongs to the host.

## Try a sentence

Use Node 24 from this directory. No npm install is needed for this demo.

```sh
node speak.cjs demo.wav "Type a new sentence, and the page will read it out loud."
node test.cjs
```

The demo writes a new PCM16 WAV and prints word times in seconds. It refuses to overwrite an existing file.

To embed it, load `tiny.js` as a classic script in a fresh realm and call the one exported binding.

```js
var utterance = TinyVoice.speak("The train leaves in 15 minutes.", {
  rate: 1.05,
  pitch: -1
});
var samples = utterance.pcm;       // Int16Array
var sampleRate = utterance.sampleRate; // 24000
var words = utterance.words;       // [{word, start, end}, ...]
```

Rate defaults to 1 and accepts 0.65 through 1.5. Pitch defaults to 0 and accepts shifts of up to five semitones in either direction. The model predicts durations in 256-sample steps. Times refer to the rendered clip and estimate the span of each typed word. A numeral such as `15` keeps one span even after expansion. `TinyVoice.phonemes(text)` returns the stress-encoded token IDs and word ranges without synthesizing audio.

The script is ASCII. It has no network, filesystem, timers, runtime compiler, built-in speech API or external model dependency. Its only state between calls is a cached set of weights and a pronunciation table.

## Limits

Use short English sentences. The input limit is 240 UTF-16 code units, with additional limits of roughly 320 pronunciation tokens and 1,800 acoustic frames (19.2 seconds). Split a long line at punctuation if it is rejected. Numbers and decimals are expanded. Dates, currencies, ordinals and units lack special handling. ASCII letters are recognized. Accented or non-English characters can split words or be skipped. The front end chooses one pronunciation per dictionary entry. It can get names, homographs, uncommon words and unfamiliar abbreviations wrong. The single synthetic voice can sound buzzy, particularly near the edges of the pitch range.

## Build and check

The unquantized checkpoint, vocabulary, dictionary and source templates are all included. Python 3.12 and NumPy are sufficient to build offline.

```sh
python -m pip install numpy==2.2.6
python build.py --check
python build.py --reference
python build.py --verify-lexicon tiny.js reference.js
node test.cjs reference.js
```

Run `python build.py` to regenerate the optimized script. Use `--out path.js` for a new path. The `--reference` build selects straightforward matrix and FFT loops, with identical weights, timing and phonemes. It writes `reference.js` by default. The comparison runs the release and reference scripts in separate Node VM contexts. On an Apple M5 with Node 24.24.0 all 1,403,904 samples matched over 24 prompts. The test allows one PCM16 step of rounding drift on other platforms.

The lexicon check compares every decoded pronunciation with the source table, including the intentional replacements. It covers all 124,932 entries.

The optimized file has SHA-256 `fd9fc8130fe93291440e2f7d3ddd91a4cde7082d715ddc30dc6e68080a2a9be1` and occupies 1,410,761 ASCII bytes, or 893,051 bytes after Node deflate. Most of that is the 124,932-entry pronunciation dictionary. The quantized neural payload takes 192,896 bytes before base64 encoding. The full model is embedded, so the runtime only loads one file.

## How it works

* [src/lexicon.py](src/lexicon.py) converts the published dictionary into front-coded blocks of 96 entries. A single byte records how many initial letters and phones can be reused from the previous entry. Keeping one literal at the end of each run lets the decoder tell where it ends, even for homophones. [src/front.js](src/front.js) binary-searches an index and decodes a single block per lookup. Unknown words use spelling and suffix rules.
* [src/network.js](src/network.js) decodes row-scaled int8 weights. Four residual temporal convolutions encode phoneme context. A duration head chooses how many frames to allocate. A second head predicts log pitch, harmonic cepstra and noise cepstra at 93.75 frames per second.
* [src/dsp.js](src/dsp.js) synthesizes deterministic excitation and filters it with time-varying cepstral envelopes. A complex transform carries the excitation and cepstrum together. [src/inverse.js](src/inverse.js) packs even and odd samples into a half-length inverse.
* [src/kernels.py](src/kernels.py) emits static matrix and FFT kernels before shipping. The matrix loop reuses eight input values across eight output rows. The FFT keeps 32-point subtransforms in local variables to save array traffic in interpreters.

## Provenance and checks

The student learned from the F2 voice of Muhammed Nazeem's [tiny-voca](https://huggingface.co/n4ze3m/tiny-voca/tree/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600). See [model sources](model/README.md), [training recipe](training/README.md), [measurements](eval/README.md) and [NOTICE](NOTICE). Keep [the Apache license](LICENSE), [the CMUdict notice](LICENSE.cmudict) and the attribution with redistributions, including embedded copies.
