# Voice.pdf

**“I’m a PDF. I can speak for myself.”**

[**Open the live PDF reader**](https://infinityscroll.github.io/caramel-cast/voice.html) · [Download the offline reader](https://github.com/infinityscroll/caramel-cast/releases/latest/download/Voice.html) · [Inspect the original PDF](Voice.pdf) · [Use the speech engine on its own](engine/README.md)

Write a short English line and press **Speak**. Click a word during playback to jump to it. Change the speed or pitch to try a different delivery. Everything needed for speech is already in the 954,758-byte PDF. The HTML file bundles the document, a PDF reader and the controls for listening.

[Watch the real-time demo](https://infinityscroll.github.io/caramel-cast/voice.mp4) · [Captions](../../docs/voice.vtt) · [Open the finished PDF in desktop Firefox](https://infinityscroll.github.io/caramel-cast/voice-note.pdf) · [Hear its WAV directly](https://infinityscroll.github.io/caramel-cast/voice-note.wav)

## What you can send someone

- **A WAV.** Press **WAV** for an ordinary 24 kHz mono recording.
- **A speaking document.** After generating a line, choose **Save → My PDF**. A recipient can open the PDF in desktop Firefox and click the player beside **Saved reading**. The same recording is available as `Listen.wav` in the attachments panel. This recording is a snapshot. Revising text in a PDF editor leaves it intact.
- **The next draft.** Use **Open saved PDF** in the [audio reader](https://infinityscroll.github.io/caramel-cast/voice.html). If the text or voice settings have changed, the reader offers fresh synthesis. Otherwise it can replay the saved samples. Printing a PDF can remove its interactive fields.
- **The app.** **Save → Offline reader** creates a single HTML file with the original PDF inside. Open it in a current desktop browser, even in airplane mode.

The optional prefilled link puts your text and settings in a URL fragment. It starts off. A person who receives that link can see the text. Browser history can also retain it. Saved documents contain readable text, and can include audio.

## What actually runs in the PDF?

In the spirit of [Evan Zhou’s llm.pdf](https://github.com/EvanZhouDev/llm.pdf), the compute lives in a form button. There is no startup script, audio recording or speech service in the original document.

1. [make.py](make.py) packs the [TinyVoice runtime](engine/README.md), learned weights and 124,932 pronunciations into a single `/AA /U` JavaScript action. A no-op keystroke action also keeps Firefox’s form state synchronized.
2. [button.js](button.js) reads the text and settings, predicts phoneme durations and acoustic frames, synthesizes a waveform and writes PCM16, estimated word times and a receipt to form fields. The visible receipt ends with an eight-digit FNV-1a fingerprint of the encoded samples.
3. [The reader](reader.js) renders the included form with [Mozilla PDF.js](https://github.com/mozilla/pdf.js). It sends the commit and **Mouse Up** events to the [PDF.js QuickJS sandbox](sandbox.js) inside a worker. The reader validates the output and passes the samples directly to Web Audio. It has no second copy of the speech model.
4. [Saving a PDF](documents.js) starts from the built-in original and adds the current data. A standard `/Screen` rendition and a named attachment refer to **one** WAV. The reader only takes field values and bounded audio from reopened files. It never sends their actions to the scripting sandbox.

As a quick check, type `A brave new day.` with the default settings. The result is 28,160 samples with fingerprint `76cd7e84` on the tested Mac. Look under **Details**. The same input in the original PDF in Chrome 159 and Firefox 160 produced the same fingerprint. This comparison detects ordinary differences. It cannot authenticate a recording.

## Verify in stock Firefox

[Firefox screenshot](../../docs/inside-firefox.png) · [Filled form](filled.pdf) · [WAV](https://infinityscroll.github.io/caramel-cast/paper.wav) · [PDF with a Play button in Firefox](https://infinityscroll.github.io/caramel-cast/paper.pdf)

Put [Voice.pdf](Voice.pdf) and [firefox.mjs](firefox.mjs) in an empty directory. Run this from that directory with Node 24 and desktop Firefox installed. On a custom installation, point the `FIREFOX` environment variable at the browser executable.

```sh
node firefox.mjs "What does a piece of paper sound like?"
```

This check needs no npm packages, audio reader or separate model. It opens a fresh headless Firefox profile, uses WebDriver BiDi to type the sentence and clicks the PDF’s button. Node checks the form’s sample count and fingerprint, decodes its PCM and adds a 44-byte WAV header. It calls the built-in viewer’s `saveDocument()` method to serialize the filled form, bypassing the OS save dialog. The temporary profile is removed on exit. Each run creates a new folder under `build/`.

| File | What to check |
| --- | --- |
| `Receipt.png` | The Firefox form shows 47,616 samples and `#52bac824` on the tested M5. |
| `Listen.wav` | Play 1.984 seconds of speech at 24 kHz. WAV SHA-256 on this machine was `978ce61fd7d24a6981f2c8be4f3134b5a9c66985c5b86d9626c054e2adc2cbcb`. |
| `Filled.pdf` | Choose **Open saved PDF** in the [audio reader](https://infinityscroll.github.io/caramel-cast/voice.html). The status says **Saved audio restored**. Play the original samples without a second synthesis. |

Firefox 160.0.1 on macOS produced the example above. The screen shows 68 ms inside the button, excluding browser startup, PDF loading, file output and playback. Timings vary. Viewer changes can also affect the automation. To compare against the standalone engine, run `node engine/speak.cjs reference.wav "What does a piece of paper sound like?"` in this lab folder. Its WAV matched byte for byte here.

The filled form stores the sample field. The [playable PDF](https://infinityscroll.github.io/caramel-cast/paper.pdf) comes from reopening that form in the audio reader and choosing **Save → My PDF**. The reader attached the same recording for Firefox’s media player. A single click on that saved page played the full 1.984 seconds in our test.

## Which viewer?

| Open | New text | Sound |
| --- | --- | --- |
| [Voice.html](https://infinityscroll.github.io/caramel-cast/voice.html) | Runs the PDF’s neural model in PDF.js | Automatic playback, word seeking and WAV export |
| [Caramel Reader for Mac](../reader/) | Runs the pinned PDF’s button in JavaScriptCore | Native playback and WAV export |
| [Original Voice.pdf](Voice.pdf) in Chrome 159 or Firefox 160 | Computes a fresh waveform and displays a receipt | No live output for generated samples |
| A saved reading in Firefox 160 | Same form, plus an independent media annotation | One click plays the saved recording |
| Desktop Acrobat with a compatible installed voice | Can request [Acrobat TTS](https://opensource.adobe.com/dc-acrobat-sdk-docs/library/jsapiref/JS_API_AcroJS.html#tts) | Device voice only. Queue logic tested with a mock. Acrobat was unavailable for a device test. |

The reader was tested offline with Chrome, Playwright Firefox and WebKit on a Mac. Stock Firefox 160.0.1 played the saved 1.93-second line about a printer and a second 2.272-second test line to completion. Its WAV and the downloaded WAV matched byte for byte. Playback tests observed decoded samples and media clocks with output muted or virtualized. A narrow desktop viewport was also checked. Physical phone testing is still open.

## How small and how fast?

This is a **separate English voice** trained for the PDF. It has 179,545 learned parameters. [TinyVoice](engine/) learned from Muhammed Nazeem’s [tiny-voca F2](https://huggingface.co/n4ze3m/tiny-voca/tree/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600). For arbitrary voices and Caramel-2, use [Cast](../../README.md). To run the last layer of the actual Caramel-2 vocoder in a PDF, try [Digits](https://infinityscroll.github.io/caramel-cast/digits.html). The same page renderer, sandbox and playback controls handle the [original digits experiment](../pdf/README.md).

- **1.87× synthesis speedup** on one M5 in a [controlled PDF.js QuickJS benchmark](engine/eval/README.md). The median first call fell from 3.016 s to 1.612 s for 3.317 s of speech. That comparison excludes opening the PDF, parsing, audio encoding and playback.
- **1,403,904 matching samples** in a 24-line comparison against the slower reference implementation on Node 24. This is a regression test, separate from speech quality.
- **140 UTF-16 code units** per line, subject to phoneme and 19.2-second audio limits. Best with short, plain English. The single voice can sound synthetic. Names, abbreviations, numbers and non-English text can be misread.

## Rebuild and verify

Use Node 24 and Python 3.12. From the repository root, use the root lockfile for fonts, pdf-lib and Playwright. This lab pins PDF.js separately.

```sh
npm ci
cd lab/voice
npm ci --ignore-scripts --omit=optional
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python engine/build.py --check
node engine/test.cjs
.venv/bin/python make.py
npm run build
../../node_modules/.bin/playwright install chromium
CAST_BROWSER=chromium npm test
```

The included student checkpoint makes the JavaScript rebuild deterministic. [Retraining](engine/training/README.md) can yield slightly different weights. Byte-for-byte PDF output also depends on the font and compression toolchain. The Mac reader only accepts the reviewed originals pinned in [Pins.h](../reader/Pins.h).

For the [reader test](test.mjs), omit `CAST_BROWSER` to use installed Chrome, or set it to `firefox` or `webkit` after installing that Playwright browser. The test writes to a temporary directory and runs with network access disabled. It covers real PDF output, sample hashes, cancellation, editable saved PDFs, a stale audio check, speed and pitch, offline downloads and narrow layouts.

[Model credits](CREDITS.txt) · [Training inputs and licenses](engine/model/README.md) · [PDF.js](https://github.com/mozilla/pdf.js) · [QuickJS](https://bellard.org/quickjs/) · [Project credits](../../THIRD_PARTY.md). The page carries its own `CREDITS.txt` attachment. **How it works** in the reader includes the software notices. The bundle adapts the PDF.js loaders to use local, embedded bytes.
