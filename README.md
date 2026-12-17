# Caramel Cast

[**Try Voice.pdf**](https://infinityscroll.github.io/caramel-cast/voice.html) · [**Open Caramel Cast**](https://infinityscroll.github.io/caramel-cast/) · [Downloads](https://github.com/infinityscroll/caramel-cast/releases/latest)

## A PDF that can speak

[**Type a line and press Speak**](https://infinityscroll.github.io/caramel-cast/voice.html). The 954,758-byte [PDF](https://infinityscroll.github.io/caramel-cast/Voice.pdf) runs a 179,545-parameter English model. The reader plays the samples. No login, separate model download or clipboard.

[**Watch with sound**](https://infinityscroll.github.io/caramel-cast/voice.mp4) · [Hear a saved PDF in Firefox](https://infinityscroll.github.io/caramel-cast/voice-note.pdf) · [See how it works](lab/voice/README.md)

[![The voice reads a new line about a printer. Click to try your own text.](docs/voice.gif)](https://infinityscroll.github.io/caramel-cast/voice.html)

**Does the PDF really do it?** [Stock Firefox](docs/inside-firefox.png) generated all 47,616 samples of [“What does a piece of paper sound like?”](https://infinityscroll.github.io/caramel-cast/paper.wav) with the HTML reader closed. [Reproduce it with two files](lab/voice/README.md#verify-in-stock-firefox) or [play that exact recording in Firefox](https://infinityscroll.github.io/caramel-cast/paper.pdf).

The PDF uses a tiny, single-voice model. For custom voices, use the Caramel-2 studio below. The [digits demo](https://infinityscroll.github.io/caramel-cast/digits.html) runs the last layer of the actual Caramel-2 vocoder inside a second PDF.

## A WAV you can rewrite

Play [saturn.take.wav](docs/saturn.take.wav) and the Captain points out the rings of Saturn. Drop that same 831 kB file into Cast and you get the **voice, script, word timing and generation settings** back. Change the destination to [the Moon](docs/moon.wav). [Cloudy’s Caramel-2](https://github.com/naklecha/caramel-2) speaks the new line locally.

**Prefer a document?** Open the [840 kB talking script](https://infinityscroll.github.io/caramel-cast/saturn.pdf) in desktop Firefox. Play the saved line next to the waveform, change Saturn to the Moon and save with changes. Drop the PDF into [Cast](https://infinityscroll.github.io/caramel-cast/). The original audio stays available while you generate a new take from the edit.

[**Hear both lines in seven seconds**](docs/rewrite.mp4) · [Watch the actual edit](docs/remix.mp4) · [Try the editable WAV](docs/saturn.take.wav) · [Read the format](docs/card-format.md#editable-takes)

[![The Captain changes destination from Saturn to the Moon. Open for the comparison with sound.](docs/rewrite.gif)](docs/rewrite.mp4)

Use 2–12 seconds of speech you have permission to use. Cast turns the clip into a playable voice card. The same card works in a browser, in Python on Apple silicon and on a CPU. All demos use synthetic recordings.

## Try it in one file

1. [Open the studio](https://infinityscroll.github.io/caramel-cast/) in desktop Chrome. For offline use, get [Caramel-Cast.html](https://github.com/infinityscroll/caramel-cast/releases/latest/download/Caramel-Cast.html). Press **Play both** to hear an original and a new line. All four comparisons work offline immediately.
2. Choose **Import card** and open [`saturn.take.wav`](docs/saturn.take.wav) or [`saturn.pdf`](https://infinityscroll.github.io/caramel-cast/saturn.pdf). Click a word to hear that part of the line. Playing, editing and exporting work before loading weights.
3. Write a short English line and choose **Generate speech**. WebGPU runs inference locally. Choose Compact INT8 (1.51 GB) or Original BF16 (2.39 GB). Cast verifies and caches downloads from Hugging Face. You can also select the five [pinned files](models.json) from disk.
4. To make your own card, choose **New voice**. Record or select clear speech from one person who gave permission. The first card uses a separate 194 MB encoder download. No transcript, account, fine-tuning or audio upload is needed.

| You want to share | Choose | What the recipient gets |
| --- | --- | --- |
| Only the finished audio | **WAV** | [48 kHz mono PCM](docs/saturn.wav) |
| A voice for future lines | **Save card** | [Recording and speaker features](docs/captain.cast.wav) |
| A finished line they can revise | **More options → Editable WAV or PDF → Editable WAV** | [Audio, full card, script, settings and times](docs/saturn.take.wav) |
| A document they can play and mark up | **More options → Editable WAV or PDF → Playable PDF** | [The same take with an editable text field](https://infinityscroll.github.io/caramel-cast/saturn.pdf) |

**Anyone with a voice card, editable WAV or script PDF can recover the original recording and reuse the voice.** Get permission for synthesis and sharing. Keep sensitive files private. Plain audio can itself serve as a reference. The app has no telemetry. Reloading discards unsaved work. Only downloaded model files persist in the browser cache.

## From the booth to the edit

- **Direct a take.** Pick a tone, enter a short direction or use `<p:500>` to suggest a pause. Change the seed to try another reading. Compare up to eight recent takes per card.
- **Hear the stream.** Turn on *Listen while generating* in Take settings. It buffers the first three 160 ms chunks. The finished WAV is mastered separately.
- **Cut to speech.** Click a word to seek. Export SRT, karaoke WebVTT or word times as JSON. [Four attention heads](docs/word-timing.md) supply timing estimates as speech is generated. Check the audio for missing or mispronounced words.
- **Hand off a script.** Press **PDF** to attach the voice to an editable form. If there is a matching take, choose **Include the saved reading** to send it too. A collaborator can revise the text, save the form and drop the PDF into Cast. [Try Ada's script](lab/pdf/ada-script.pdf). Save with changes and keep the original. Cast can reconnect a missing attachment to the exact card in your library. Printing can erase the form.
- **Move across runtimes.** The [card format](docs/card-format.md) adds 3.2 kB of features per second. A 5.28-second example is 524 kB, including its PCM audio. Open the same file on WebGPU, MLX or CPU.

[Hear an original clip and its continuation](docs/ada-story.mp4) · [Compare four voices](docs/caramel-cast.mp4) · [Make the Saturn line from the Captain card](docs/studio.mp4)

## Pick a runtime

| Environment | What works | Start here |
| --- | --- | --- |
| Desktop browser | Record, encode, speak, compare, export | [Self-contained HTML](docs/index.html) · [TypeScript SDK](docs/sdk.md) |
| Apple silicon | Encode a recording, synthesize with MLX, export a speaker cache, quantize locally | [Python quickstart](#python-quickstart) |
| CPU | Create cards from WAV, speak, stream PCM, save WAV | [C++17 CLI and library](native/README.md) |

Chrome 159 and desktop Playwright WebKit 27.2 generated speech on an Apple M5. [Browser test details](docs/development.md#platform-checks). For new speech use a current desktop browser with WebGPU and several GB of free memory. Try [localhost](docs/development.md) if your browser restricts local files. The layout and examples fit small screens. On-device phone inference is unverified. See [native platform status](native/README.md) for Windows and Linux.

### Browser developers

Run `npm ci` and `npm run sdk` to make a local npm package. The [browser SDK](docs/sdk.md) exports `createCard`, `encodeCard`, `decodeCard`, `encodeTake`, `decodeTake` and `Cast.load`. One app can create the voice and a second one can read it. Model files stay separate.

### CPU quickstart

Build the [C++17 CLI](native/README.md) or extract a CLI kit. Run from a kit folder in a terminal. The two CMake commands fetch and verify the models. On Windows use `.\caramel.exe` for the executable.

```sh
cmake -DENCODER_ONLY=ON -P fetch.cmake
./caramel --create clip.wav --name River --permission -o river.cast.wav
cmake -DDIR=weights -P fetch.cmake
./caramel --card river.cast.wav --steps 10 -o line.wav "Are you still there?"
```

Both the native CLI and Python `say` accept `.take.wav` in place of a card. They use the embedded voice with the new text and settings you supply. Use `--permission` only after the speaker agrees. The CPU path is useful on machines without a supported GPU. Speech can be considerably slower than real time.

### Python quickstart

Use Python 3.12 on an Apple silicon Mac. Run from the repository root.

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r python/requirements.txt
python scripts/weights.py
python python/caramel_cast.py say public/voices/ada.cast.wav \
  "The keys are still in the front door." --seed 123 -o line.wav
```

To make a card, use a recording you have permission to use. The Python encoder reads the full 377 MB AudioVAE file.

```sh
python scripts/weights.py --encoder-only
python python/caramel_cast.py create clip.wav --name River -o river.cast.wav
python python/caramel_cast.py say river.cast.wav "Are you still there?" --fast -o river.wav
python python/caramel_cast.py export river.cast.wav -o river.safetensors
```

Use `--best-of 3` with the standard sampler for automatic candidate ranking. For a smaller MLX model, create a separate local copy.

```sh
python python/compact.py weights balanced --profile balanced
python python/caramel_cast.py --weights balanced say public/voices/ada.cast.wav \
  "Can you hear that?" --fast -o compact.wav
```

The browser's INT8 files and MLX packs use different layouts. Leave the original weights intact.

## Speed and quality

| Warm run on one M5 | Audio seconds per second ↑ | Median to first PCM ↓ |
| --- | ---: | ---: |
| WebGPU Compact · Standard | 1.15× | 171 ms |
| WebGPU Compact · Fast | 1.54× | 124 ms |
| MLX original stream | 2.51× | 142 ms |
| MLX Balanced · Fast | 3.66× | 40 ms |

Four cards × four lines per mode. First PCM is a 160 ms block except for the original MLX stream, which emits 320 ms. We excluded download, model load, reference compilation, warmup and speaker playback. The browser timings include final mastering in total time. MLX measures the raw stream. [All 112 trials, scoring and reproduction](bench/README.md) · [Six-call solver](docs/sampler.md).

On one ARM64 Linux VM the [portable CPU kernel](bench/cpu.md) cut a 3.52-second Captain render from 168.0 to 49.7 seconds. CPU speed depends heavily on the hardware and math library.

**Short English lines work best.** Pronunciation, accent and speaker identity can drift. The ten-step default is deliberate. Fast matched the speed of seven ordinary steps, and its transcription results varied across test sets. Try a different seed or a cleaner reference if a take misses the mark. Browser generation stops at 40 seconds or the model's shorter token-dependent limit.

## Can it run in a PDF?

**[Voice.pdf](lab/voice/README.md)** holds a full 179,545-parameter English model, pronunciation dictionary and synthesizer in the **Speak** button. It's a new voice distilled from [tiny-voca F2](https://huggingface.co/n4ze3m/tiny-voca), separate from Caramel-2. The [offline reader](https://github.com/infinityscroll/caramel-cast/releases/latest/download/Voice.html) puts that actual PDF inside Mozilla PDF.js. Change the pitch, click words to seek, or save a new PDF with a playable WAV.

Chrome and Firefox run the bare form and display a sample count. Live playback of the generated samples needs the audio reader. After **Save → My PDF**, a recipient can play the saved reading with one click in Firefox. [Model, training recipe and checks](lab/voice/engine/README.md) · [Mac reader](lab/reader/README.md)

**[Digits](lab/pdf/README.md)** runs the final neural layer of the actual Caramel-2 vocoder inside a PDF on ten prepared feature segments. [Caramel Reader for Mac](lab/reader/) handles both PDFs. It can also run the full Caramel-2 CPU model with a [script sheet](lab/pdf/ada-script.pdf) and local weights.

[Watch Firefox compute 314159](docs/digits.mp4) · [Hear the exact PDF output](lab/pdf/pi.wav) · [Play your own number](https://infinityscroll.github.io/caramel-cast/digits.html)

## Build and credit

[Development, browser API and tests](docs/development.md) · [Card specification](docs/card-format.md) · [Synthetic demo recipe](docs/examples.md) · [Licenses and acknowledgements](THIRD_PARTY.md).

An independent [Apache-2.0](LICENSE) project built on [Caramel-2 by Cloudy](https://github.com/naklecha/caramel-2), [OpenBMB VoxCPM2](https://github.com/OpenBMB/VoxCPM) and [Stanislav Khromov's WebGPU port](https://github.com/khromov/caramel-2/tree/9bcd107931088d0be417b184c663a8b213ebb095/webgpu). Please retain [NOTICE](NOTICE) and the applicable third-party licenses.
