# Where the example voices came from

The four built-in cards use synthetic, blended [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) clips. No personal recording was used. Caramel-2 receives only the card's audio features and the new script. Kokoro is only needed to recreate the original reference recordings.

| Voice | First preset | Second preset | First weight | Speed |
| --- | --- | --- | ---: | ---: |
| [Ada](../public/voices/ada.cast.wav) | af_bella | af_nicole | 0.72 | 1.04 |
| [Emil](../public/voices/emil.cast.wav) | am_onyx | am_adam | 0.75 | 0.98 |
| [Rue](../public/voices/rue.cast.wav) | af_sarah | af_kore | 0.44 | 0.90 |
| [Felix](../public/voices/felix.cast.wav) | am_michael | am_eric | 0.60 | 1.06 |
| Rory | bm_george | bm_lewis | 0.59 | 0.92 |
| Sage | bf_emma | bf_isabella | 0.63 | 1.00 |
| Jasper | am_fenrir | am_puck | 0.68 | 1.03 |
| Cleo | bf_lily | bf_alice | 0.56 | 1.09 |
| Oak | bm_daniel | bm_fable | 0.53 | 0.89 |
| Lou | af_sky | af_heart | 0.79 | 1.13 |

The last six blends were also part of the [exploratory evaluation](../bench/README.md). The four built-in cards were chosen during development. They show what worked well.

## Recreate a reference

Use [model-files-v1.1](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.1) with `kokoro-onnx==0.6.1`, `onnxruntime==1.32.0`, `phonemizer==3.6.0`, `espeakng-loader==0.2.4`, NumPy and SoundFile. Use a separate environment for this stage. The source files' SHA-256 values follow.

```text
ae315a79b623f244700e4afb9246c46a26066782e049ba174bf3ba433970ee9c  kokoro-v1.0.int8.onnx
bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices-v1.0.bin
```

```py
import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

model = Kokoro("kokoro-v1.0.int8.onnx", "voices-v1.0.bin")
a, b, weight, speed = "af_bella", "af_nicole", 0.72, 1.04
voice = model.get_voice_style(a) * weight + model.get_voice_style(b) * (1 - weight)
text = "It was almost dark when we made it back to the house. The lights were still on upstairs."
clip, rate = model.create(text, voice=voice, speed=speed,
                          lang="en-us" if a.startswith("a") else "en-gb")
sf.write("reference.wav", np.pad(clip, (2400, 3600)), rate, subtype="PCM_16")
```

Use the [Python quickstart](../README.md#python-quickstart) to install Cast. The MLX encoder downsamples to 16 kHz, encodes 160 ms patches and adds padding to the end of the 48 kHz preview. Browser resampling can produce small numerical differences.

```sh
python scripts/weights.py --encoder-only
python python/caramel_cast.py create reference.wav --name Ada -o ada.cast.wav
```

## Replay the published takes

The script is “Then I heard my own voice coming from the other side of the door.” Seed 123, normal tone, ten numeric steps. The [published takes](../public/demos) came from desktop Chrome WebGPU using the pinned Compact INT8 checkpoint. To regenerate them with no network calls during rendering, use the following from the repo root with Chrome installed.

```sh
npm ci
npm run build
python3 scripts/weights.py --format q8 --dir q8
node scripts/replay.mjs q8 replay
```

The harness prints hashes and writes new WAVs and JSON into a fresh directory. You can require exact WAV matches by setting `CAST_EXACT=1`. Differences are possible across devices or driver versions. The four original cards also round-trip through the Python and TypeScript readers without changing a byte.

To exercise the [browser SDK](sdk.md) from a recording, supply the separate encoder as the third argument. The test strips the synthetic Captain card down to plain PCM, encodes a fresh card and streams a new line through it. It saves both WAVs next to the four comparisons. Only the first four take part in the exact hash check.

```sh
python3 scripts/weights.py --encoder-only
node scripts/replay.mjs q8 replay-with-captain weights/audiovae.safetensors
```

## Preview edits

[The eight-second comparison](ada-story.mp4) opens with the full 5.28-second Ada card and follows with the 2.72-second Caramel output. The edit uses constant gain of +4.4 dB for the reference and −4 dB for the second clip. The reference captions use a separate offline CTC alignment. Cast supplied the timing for the generated line. [SRT](ada-story.srt) · [WebVTT](ada-story.vtt).

[The four-voice comparison](caramel-cast.mp4) plays the new line from Ada, Emil, Rue and Felix in order. Speech totals 11.68 seconds with unchanged speed and pitch. [SRT](caramel-cast.srt) · [WebVTT](caramel-cast.vtt).

Both edits use H.264 and 48 kHz mono AAC. These are listening samples. See the [warm inference measurements](../bench/README.md) for speed.

## A 21-second walkthrough

[Watch the walkthrough](studio.mp4) · [SRT](studio.srt) · [WebVTT](studio.vtt)

The [Captain card](captain.cast.wav) uses the Jasper blend from the table above with a different reference. “Good evening. This is your captain speaking. We've just reached cruising altitude.” We turned that synthetic recording into a card with the MLX encoder. The example below uses the resulting WAV directly, so the browser only needs the speech model.

1. Open the standalone studio and load Compact INT8.
2. Select **Import card** and choose `captain.cast.wav`. Play the original.
3. Replace the script with `If you look to your left, you'll see the rings of Saturn.` Keep Natural, Standard and seed 123.
4. Select **Generate speech**. Compare with the [exported WAV](saturn.wav) or inspect the [estimated word timings](saturn.json).

The desktop Chrome capture used the local HTML with networking disabled and the model already warmed. Playwright selected the local file, entered text and clicked the real controls. Spacing, the cursor, the location of notifications and the lower captions were adjusted for the screen recording. The full generation time is visible. The soundtrack uses the two WAVs synchronized to playback with constant gains of +3.31 dB and −2.48 dB. Two runs exported byte-identical speech on this machine.
