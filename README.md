# Caramel Cast

**A WAV you can play. A voice you can write for.**

Give [Cloudy's Caramel-2](https://github.com/naklecha/caramel-2) a short recording, then write a line the speaker never said. Cast puts a playable reference and reusable speaker features in **one ordinary WAV**. Play it in an audio player. Open it in Cast to generate new speech on your own device.

[**Hear the eight-second comparison**](docs/ada-story.mp4) · [Original WAV](public/voices/ada.cast.wav) · [New line](public/demos/ada.wav) · [Four voices with sound](docs/caramel-cast.mp4)

[![Four synthetic voice cards reading the same line. Open for the video with audio.](docs/caramel-cast.gif)](docs/caramel-cast.mp4)

> “It was almost dark when we made it back to the house. The lights were still on upstairs.”
>
> **Caramel continues** “Then I heard my own voice coming from the other side of the door.”

[Watch the 21-second offline walkthrough](docs/studio.mp4) · [Try the Captain card](docs/captain.cast.wav) · [Hear the result](docs/saturn.wav)

## Try it in one file

1. Download the repo as a ZIP, extract it and open [`docs/index.html`](docs/index.html) in desktop Chrome. **Play both** switches from the original to the new line. The four synthetic comparisons work offline immediately.
2. Write a short English sentence and choose **Generate speech**. A WebGPU-capable browser runs inference locally. Choose Compact INT8 (1.51 GB) or Original BF16 (2.39 GB). Cast verifies and caches downloads from Hugging Face. You can also select the five [pinned files](models.json) from disk.
3. Choose **New voice**. Record or select 2–12 seconds of clear speech from one person who gave permission. The first card uses a separate 194 MB encoder download. No transcript, account, fine-tuning or audio upload is needed.
4. **Save card** keeps the reference and voice features. Drop that `.cast.wav` into Cast on another machine. To share only a finished line, select the generated take and choose **WAV**.

**A card is reusable voice data.** Anyone with the card or its script PDF can recover the original clip and use the voice. Get permission for synthesis and sharing. Keep sensitive cards private. A checksum detects corruption, and cannot establish consent. The app has no telemetry. Reloading the page discards your unsaved work. Only the model files persist in the browser cache.

## From the booth to the edit

- **Direct a take.** Pick a tone, enter a short direction or use `<p:500>` to suggest a pause. Change the seed to try another reading. Compare up to eight recent takes per card.
- **Hear the stream.** Turn on *Listen while generating* in Take settings. It buffers the first three 160 ms chunks. The finished WAV is mastered separately.
- **Cut to speech.** Click a word to seek. Export SRT, karaoke WebVTT or word times as JSON. [Four attention heads](docs/word-timing.md) supply timing estimates as speech is generated. Check the audio for missing or mispronounced words.
- **Hand off a script.** Press **PDF** to attach the voice to an editable form. A collaborator can revise the text, save the form and drop the PDF into Cast. [Try Ada's script](lab/pdf/ada-script.pdf). Save with changes and keep the original. Cast can reconnect a missing attachment to the exact card in your library. Printing can erase the form.
- **Move across runtimes.** The [card format](docs/card-format.md) adds 3.2 kB of features per second. A 5.28-second example is 524 kB, including its PCM audio. Open the same file on WebGPU, MLX or CPU.

## Pick a runtime

| Environment | What works | Start here |
| --- | --- | --- |
| Desktop browser | Record, encode, speak, compare, export | [Self-contained HTML](docs/index.html) · [TypeScript SDK](docs/sdk.md) |
| Apple silicon | Encode a recording, synthesize with MLX, export a speaker cache, quantize locally | [Python quickstart](#python-quickstart) |
| CPU | Create cards from WAV, speak, stream PCM, save WAV | [C++17 CLI and library](native/README.md) |

Chrome 159 and desktop Playwright WebKit 27.2 generated speech on an Apple M5. [Browser test details](docs/development.md#platform-checks). For new speech use a current desktop browser with WebGPU and several GB of free memory. Try [localhost](docs/development.md) if your browser restricts local files. The layout and examples fit small screens. On-device phone inference is unverified. See [native platform status](native/README.md) for Windows and Linux.

### Browser developers

Run `npm ci` and `npm run sdk` to make a local npm package. The [browser SDK](docs/sdk.md) exports `createCard`, `encodeCard`, `decodeCard` and `Cast.load`. One app can create the voice and a second one can read it. Model files stay separate.

### CPU quickstart

Build the [C++17 CLI](native/README.md) or extract a CLI kit. Run from a kit folder in a terminal. The two CMake commands fetch and verify the models. On Windows use `.\caramel.exe` for the executable.

```sh
cmake -DENCODER_ONLY=ON -P fetch.cmake
./caramel --create clip.wav --name River --permission -o river.cast.wav
cmake -DDIR=weights -P fetch.cmake
./caramel --card river.cast.wav --steps 10 -o line.wav "Are you still there?"
```

Use `--permission` only after the speaker agrees. The CPU path is useful on machines without a supported GPU. Speech can be considerably slower than real time.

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

**Short English lines work best.** Pronunciation, accent and speaker identity can drift. The ten-step default is deliberate. Fast matched the speed of seven ordinary steps, and its transcription results varied across test sets. Try a different seed or a cleaner reference if a take misses the mark. Browser generation stops at 40 seconds or the model's shorter token-dependent limit.

## Can it run in a PDF?

[The digit lab](lab/pdf/README.md) runs the **actual final neural layer** of the vocoder inside the Chrome and Firefox PDF readers. Enter one to six digits, render and paste the output into the included offline player. It uses ten prepared feature segments. Free-form text still needs Cast. The everyday script sheet above is a separate, script-free file.

[Watch Firefox compute 314159](docs/digits.mp4) · [Hear the exact PDF output](lab/pdf/pi.wav) · [Open the offline player](lab/pdf/player.html)

## Build and credit

[Development, browser API and tests](docs/development.md) · [Card specification](docs/card-format.md) · [Synthetic demo recipe](docs/examples.md) · [Licenses and acknowledgements](THIRD_PARTY.md).

An independent [Apache-2.0](LICENSE) project built on [Caramel-2 by Cloudy](https://github.com/naklecha/caramel-2), [OpenBMB VoxCPM2](https://github.com/OpenBMB/VoxCPM) and [Stanislav Khromov's WebGPU port](https://github.com/khromov/caramel-2/tree/9bcd107931088d0be417b184c663a8b213ebb095/webgpu). Please retain [NOTICE](NOTICE) and the applicable third-party licenses.
