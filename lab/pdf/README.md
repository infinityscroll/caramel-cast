# Digits to speech inside a PDF

Enter up to six digits. The [PDF](digits.pdf) runs the final neural layer of Cloudy’s Caramel-2 vocoder and computes new audio for that sequence. Ten prepared feature segments make this possible. The vocabulary is exactly **zero through nine**. Playback happens outside the document.

[Watch Firefox render the first six digits of π](../../docs/digits.mp4) · [Listen to 314159](pi.wav) · [Captions](../../docs/digits.vtt)

## Try it in one click

Open the [audio-enabled digits reader](https://infinityscroll.github.io/caramel-cast/digits.html), type a number and press **Speak**. The reader sends your input to this exact PDF's button in the PDF.js sandbox. It plays the returned samples and lets you jump between digits. The WAV for `314159` matches [the original Firefox output](pi.wav) byte for byte. Leading zeros work automatically.

To run offline, use **Save → Offline reader** or download [Digits.html](https://github.com/infinityscroll/caramel-cast/releases/latest/download/Digits.html). For arbitrary short English phrases use [Voice.pdf](../voice/README.md), which uses a much smaller voice model.

## Inspect the original form in a stock browser

This manual verification path lets you compare the stock viewer’s output independently of the audio reader.

1. Open [digits.pdf](digits.pdf) in the built-in Firefox or Chrome viewer. Use a made-up number such as `592846`. For leading zeros, type spaces between digits as in `0 0 3 7 0 1`.
2. Press **Render digits** and check the number in the status line. Click inside **Audio output**, select all the text in that box and copy it.
3. Open [player.html](player.html) locally and paste the text. Check the duration, then press **Play** or **Save WAV**. Click the waveform to seek or use the arrow keys with the waveform focused. Try a different sequence and repeat.

The [sample WAV](measured.wav) came from the Firefox run for `592846`. Use it if your viewer ignores PDF scripts. Leave the viewer’s security settings unchanged. Each calculation requires an explicit button click. The PDF has no startup script, network requests or autoplay. The player contains no speech samples and only wraps the pasted PCM in a WAV file.

[Firefox PDF.js](https://github.com/mozilla/pdf.js/blob/master/src/scripting_api/field.js) can turn a string of digits into a number before the button receives it. This strips leading zeros from plain input such as `007`. Typing `0 0 7` preserves the three digits in both tested viewers. Always check the rendered sequence. The output box reflects the last button click.

## What runs where

- **Before the PDF is built**, Caramel-2 generates each digit in isolation with its stock female voice. MLX runs the first six vocoder blocks. We trim silence, keep the previous six frames for the output filter, and quantize the 32 activation channels to 8 bits each.
- **Inside the reader**, [the button script](digits.js) selects the features for each digit in the requested order. It runs the actual learned Snake activation, causal 7-by-32 convolution and tanh. It levels the results, fades the edges, inserts 60 ms gaps and writes the samples into a form field as Base64 PCM16. The document carries no WAVs, PCM recordings or preassembled number sequences.
- **During playback**, the reader decodes the Base64 and adds a WAV header for downloads. All waveform generation happened in the PDF. The digits have a deliberate, separate-word cadence. The document itself has no direct audio output in those stock readers.

## What we measured

Both sequences were entered after the PDF was built. Results below are one button click per input in each built-in desktop viewer on an Apple M5 in headless mode. The timer covers input feature decoding, neural computation, audio assembly and Base64 encoding. It excludes opening the document, displaying the output field, and the earlier model stages.

| Input | 48 kHz samples | Duration | Firefox 160.0.1 | Chrome 159.0.8154.59 | Firefox SNR |
| --- | ---: | ---: | ---: | ---: | ---: |
| `0 0 3 7 0 1` | 156,480 | 3.26 s | 259 ms | 2,118 ms | 47.28 dB |
| `592846` | 139,680 | 2.91 s | 314 ms | 1,827 ms | 48.26 dB |

Chrome displayed the same digit sequences and sample counts. The byte-level comparison used the Firefox form output. Both Firefox clips were intelligible by ear, and local Whisper transcription recovered all twelve digits in order. The SNR reference was the full-precision MLX vocoder output, with identical trims, gains, fades and gaps. This comparison measures the final layer’s numerical fidelity. It does not evaluate unrestricted speech generation.

The offline player and the Python extractor produced identical WAVs for both inputs. SHA-256 of the recovered WAVs follows.

| Input | SHA-256 |
| --- | --- |
| `0 0 3 7 0 1` | `4adb11feba7987d972dbcd01e779f6c238b1ae1e2846e06d19092cc12d1ab664` |
| `592846` | `628909565ba89f163b43330634eaad79008ab5bca2bc6ac95c92b7beae12b4c4` |

Other math libraries can round the last bit differently. [SHA256SUMS](SHA256SUMS) covers the distributed files.

### The screen demo

The [10.6-second edit](../../docs/digits.mp4) pairs actual Firefox 160 PDF viewer states with a recording of the [local player](player.html) in Chrome. Automation typed `314159`, selected the output and transferred its exact text between the two fields. The pointer, captions, digit highlights and pacing are editorial. The Firefox timer reported 216 ms in this capture and 214 ms on the first attempt. Both outputs matched byte for byte. The audio track uses the WAV from those samples at its original speed.

The [π clip](pi.wav) has 129,120 samples, 2.69 s at 48 kHz. The player download and the Python extractor both produced SHA-256 `360884c46e61676fe36847b847f591a2136e2db56d1b898c036745e442e41d0c`. SNR against the identically trimmed full-precision reference was 50.81 dB. From the repository root, `npm run test:player` checks playback, seeking, wrapped text input and an exact round trip of the separate `592846` WAV with the network disabled.

## To speak an arbitrary line

Open [the editable script sheet](ada-script.pdf), change the text, then save a copy with changes. Drop that PDF into Caramel Cast and choose **Generate speech**. The script sheet is a standard, script-free AcroForm with an attached .cast.wav voice card. It carries the original audio and reusable speaker data. Share only with permission. The full model runs in Cast, outside the reader.

The sheet generator is [script.py](script.py). From this directory, run `python script.py ../../public/voices/ada.cast.wav build/ada-script.pdf` after creating the build folder and installing the requirements below. An independent PDF.js save test recovered the edited text and all 523,880 bytes of the original attachment. We also loaded that saved copy in Cast. Printing to PDF can remove both the script field and the voice.

**Keep the unedited file.** When we saved changes using PDFKit on macOS 26.6.2, it kept the script but removed the WAV attachment. New sheets carry the card’s C2V1 digest in the PDF subject. Cast can reconnect a stripped sheet to the exact card in the current library, including built-in Ada. If the card is missing, import the original WAV or unedited sheet first, then open the revised PDF again. An invalid or substituted attachment is rejected. Never rely on the digest to prove who created a sheet or who authorized its use.

## Why a fixed vocabulary

[Evan Zhou’s llm.pdf](https://github.com/EvanZhouDev/llm.pdf) compiles llama.cpp to asm.js and embeds a quantized GGUF file. The author reports about five seconds per token for a 135M model. Caramel’s language model and vocoder use a different architecture. The stock model and vocoder files alone take 2,384,700,844 bytes, roughly 3.18 GB as Base64 before PDF compression and runtime memory. A faster, smaller port would also need a way to play generated samples.

Neither test reader exposed a Web Audio context or the WebGPU global to the form. [Firefox’s form sandbox](https://hacks.mozilla.org/2021/10/implementing-form-filling-and-accessibility-in-the-firefox-pdf-viewer/) restricts what PDF scripts can do. [PDFium](https://pdfium.googlesource.com/pdfium/+/refs/heads/main/fpdfsdk/cpdfsdk_helpers.cpp#475) flags sound and rich media annotations as unsupported. [Acrobat’s documented getSound](https://opensource.adobe.com/dc-acrobat-sdk-docs/library/jsapiref/doc.html#getsound) addresses existing named sounds. Acrobat was not tested. This experiment leaves unrestricted in-reader speech synthesis open.

## Reproduce

To use Python 3.12 instead of the offline player, save the copied Base64 output as plain text. The first command needs only the standard library. The second works with pypdf when the reader preserves computed form values. Choose new filenames for each run.

```sh
python3 extract.py copied.txt recovered.wav
python3 extract.py filled.pdf from-form.wav
```

For a full rebuild, use Python 3.12 on an Apple Silicon Mac. [prepare.py](prepare.py) runs on MLX CPU and verifies the [pinned vocoder checkpoint](https://huggingface.co/naklecha/caramel-2/resolve/c9d3330b16626cbbf49339387c67386326aed792/vocoder.safetensors) before reading it. The included [digit latents](digit-latents.json) replace the need to download the language model. The optional last check uses Node.js to exercise the same script against short, long, repeated and invalid inputs.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
mkdir -p build
python prepare.py /path/to/vocoder.safetensors build/features.npz
python digits.py build/features.npz build/digits.pdf
python extract.py copied.txt build/observed.wav --digits 592846 --compare build/features.npz
python check.py build/features.npz
```

The builder checks all four form fields, appearance streams, text attachments and the single button action. Repeating the PDF build from the same features produced identical bytes on the test host.

## Origins

[Caramel-2 by Cloudy](https://github.com/naklecha/caramel-2/blob/f44268ee688ffb1d857c65905e0e35a5e5dd30f8/caramel.py#L332-L399) supplied the original vocoder, output weights and speech model. Copyright 2026 Cloudy Softwares Inc. See [NOTICE](NOTICE) and [Apache 2.0](LICENSE). The PDF carries both files as text attachments. The full checkpoint is separate.

For the ten source segments, the original Caramel-2 engine received the words “Zero.” through “Nine.” individually, with `caramel-2-female`, 10 steps, normal delivery and the `cosine125_180` schedule. We chose seed 697 for five and eight, and 123 for the other digits. The fixture records these seeds and each end time in centiseconds. All segments start 210 ms into the isolated take.


The Ada script sheet uses a synthetic [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) voice as a reference. The recipe is in [the project credits](../../THIRD_PARTY.md).
