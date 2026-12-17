# Build and integrate Cast

## Studio

The [checked-in studio](index.html) is a single offline-capable document. The JavaScript, two workers, CSS, fonts, demo pairs and license texts are inline. Select a model only when you want to generate speech. To rebuild, use Node 24 with npm from the repo root.

```sh
npm ci
npm run check
npm test
npm run build
npm run dev
```

Open [127.0.0.1:4173](http://127.0.0.1:4173). The dev server binds to loopback and serves just the HTML, module and credit file. Restart after edits. Use `npm run bundle` to refresh the checked-in copy. To publish a static demo, serve the generated HTML over HTTPS. GitHub Pages can serve `main` from `/docs`. The studio needs no service worker or backend. Preserve the file's bytes so its script integrity policy still matches. Put the standalone file in a release for people who prefer a local copy.

## Model files and privacy

The app requests only the public model files you explicitly select. Those requests contact Hugging Face and its download hosts. Your IP address is visible to the file hosts. Microphone access requires a separate action. The app never sends your clips, cards, prompts, PDFs or rendered takes to a server. If you host your own modified version, review what it serves.

- [models.json](../models.json) pins each URL, byte count and SHA-256. Original BF16 is 2,390,171,130 bytes. Compact INT8 is 1,509,405,074. Both formats share four files. The browser stores model bytes in origin-private storage, with an IndexedDB fallback for local files and main-thread use. Keep the same browser, origin and execution context. Clearing site data, storage eviction or private mode can remove the cache.
- The reference encoder is only needed when making a new card. The browser requests the final 193,740,300 bytes of the pinned AudioVAE file. If a server ignores a byte range it may transfer the full 376,889,948 bytes. The app verifies the part it uses. `python scripts/encoder_layout.py weights/audiovae.safetensors` regenerates the browser tensor offsets from the complete file.
- Interrupted downloads can resume. The UI's **Clear model cache** removes complete and partial downloads and releases the loaded engine. Manual file selections stay out of the model cache.
- Use a dedicated Web Worker for the engine when possible. This keeps heavy preparation off the page and allows synchronous OPFS writers. Code calling the module on the main thread uses its own IndexedDB cache. Release GPU memory with `destroy()`.
- If WebGPU is unavailable, use the examples and editor or [build the CPU CLI](../native/README.md). Mobile browser memory limits vary. Very large browser tabs can be terminated by the operating system.

For an air-gapped install, prefetch on a connected machine using Python 3.11+. Transfer the local files along with the license and attribution. Select all five model files together in **Load model → Use local weights instead**. You can include `audiovae.safetensors` as a sixth file for offline voice creation while this model stays loaded. You can also select an encoder separately under **New voice → Use a local encoder**.

```sh
python3 scripts/weights.py --format q8 --dir q8
python3 scripts/weights.py --encoder-only --dir weights
python3 scripts/weights.py --format q8 --dir q8 --check
```

`python3 scripts/weights.py --encoder` downloads the original five files plus the encoder to `weights` for Python. Repeating the command verifies the existing files. Use a fresh directory if a file fails verification. The Python downloader preserves partial files under `*.cast.part`.

## Platform checks

The studio checks for a usable WebGPU adapter before offering a download or recording. In a local-file launch the page reads requested byte ranges from user-selected model files for the worker. This avoids a WebKit failure when cloning file handles from a local document. The model reader stays open while loaded because the engine fetches token embedding rows on demand.

| Environment on an Apple M5 | What was checked |
| --- | --- |
| Desktop Chrome 159 | Offline examples, file selection, synthetic mic, recording encoder, speaker export, real BF16 and INT8 generation, captions, editable PDF exchange, interrupt, cache and reload |
| Playwright WebKit 27.2 | Audio playback and export, PDF exchange, Q8 generation from local weights in a standalone file and on localhost. One script yielded identical WAV bytes by both paths. |
| Playwright Firefox 162 | Playback, audio export, script-sheet exchange, layout and storage. The test process exposed no usable GPU adapter. |
| Chrome for Testing 160 | Offline studio smoke test and storage checks |

Chrome, WebKit and Firefox each opened two editable WAV files through the file picker at a 390 px viewport width. They played both readings offline and re-exported both the plain PCM and full editable files byte for byte. No model was loaded for this check.

Browser tests used desktop engines. Viewport checks cover 320–1,440 CSS pixels. These results do not establish native Safari, iPhone or Android support. For large downloads, prefer a regular profile with free disk space. A private Chrome context reached its storage quota in one full-model test. The file picker skips persistent storage.

The cache test serves synthetic bytes locally. It exercises interrupted and resumed downloads, corrupted checksums, ignored ranges, opening another page with downloads disabled, and clearing storage. Use CAST_BROWSER=webkit or CAST_BROWSER=firefox for those Playwright engines. In a separate fresh Chrome profile we used the normal download buttons in the local HTML. The file hosts returned 1.51 GB of Compact weights and HTTP 206 for the 193,740,300-byte encoder tail. We created a card from a synthetic recording, disabled networking, reloaded the page and loaded the verified Compact cache. The resulting Captain take matched [saturn.wav](saturn.wav) byte for byte.

## Browser API

[Build and install the typed package](sdk.md) with `npm run sdk`. Run `npm run test:sdk` to pack a clean copy, install it offline and check all three documented examples with NodeNext and bundler resolution. The ES module has no external runtime package dependencies. For a microphone or uploaded clip, `createCard(clip, { name, permission: true })` handles Web Audio decoding, feature extraction and the padded preview after you obtain permission. It does not load the speech model.

After `npm run build`, serve `dist/cast.js` over HTTPS or localhost. Include `dist/credits.txt` when redistributing. This is a browser ES module. Run the following after the user requests the download. Pass the selected `.cast.wav` as a browser File. The viewer can connect the returned Blob to an audio element.

```js
import { Cast, decodeCard, wav, subtitles } from './cast.js';

export async function openStudio(onProgress, files) {
  // Omit files to download or reuse the cached INT8 files.
  const engine = await Cast.load({ format: 'q8', files }, onProgress);
  return {
    async speak(file, text, signal) {
      const speaker = await decodeCard(await file.arrayBuffer());
      const take = await engine.render(
        { text, speaker, tone: 'normal', seed: 123, steps: 10 },
        { signal },
      );
      return {
        audio: new Blob([wav(take.audio)], { type: 'audio/wav' }),
        words: take.marks,
        srt: subtitles(take.marks, 'srt'),
        seconds: take.seconds,
      };
    },
    close() { engine.destroy(); },
  };
}
```

- Use `speaker: { stock: 'female' }` or `{ stock: 'male' }` for an original Caramel voice. Each engine handles one render at a time. Reuse it between lines. Pass a `File[]` for local weights.
- The API defaults to 10 numeric steps and seed 697. The studio starts at seed 123 for the bundled examples. Numeric 4–16 uses the original sampler. `steps: 'fast'` uses the [six-call solver](sampler.md). A short `direction` overrides the tone. Avoid parentheses. Keep lines short and in English.
- The second argument to `render` also accepts `onChunk(pcm, elapsedMs)`. Each Float32Array holds 7,680 unmastered 48 kHz mono samples. Avoid blocking that callback. An AbortSignal stops the render at a chunk boundary. Save the mastered `take.audio` for finished exports.
- `encodeRecording` accepts a validated mono Float32Array at 16 kHz, optional progress callback, AbortSignal and optional local AudioVAE file. It returns reference features. Use `encodeCard` with the original clip resampled to 48 kHz, padded to match those features. See [the UI implementation](../src/app/record.ts).
- `engine.exportVoice(card.latents)` returns safetensors bytes for the current model. No checkpoint files change. [Card and cache details](card-format.md).
- [Script sheets](../src/sheet.ts) have no document scripts. The app parses a bounded file with a known form field and an uncompressed WAV attachment in a disposable worker. It never executes document actions. A [playable document](card-format.md#pdf-transport) uses the attached C2T1 take for a media annotation. Sheets include the C2V1 footer digest in the subject and an additional C2T1 digest when present. If a form editor discards the attachment tree, Cast can reconnect only an exact card already open in the library. This does not rescue flattened text or a missing voice without that card. The separate [Voice](../lab/voice/README.md) and [Digits](../lab/pdf/README.md) readers run the form actions of their own built-in PDFs to synthesize speech.

## Verification

The first browser test uses local files in an offline, isolated Playwright context. It defaults to installed Chrome. Set `CAST_BROWSER=chromium` for Playwright's installed Chromium. The optional microphone test routes a synthetic fixture through a fake device. The headless Chromium playback tests use a null audio output because physical output devices can become unavailable. They check decoder progress, seek, transitions and actual exported samples without requiring speakers. An additional test freezes the media clock. If playback stops advancing for two consecutive one-second checks in a visible tab, the studio pauses the preview and keeps the export available. Check the output device before retrying.

```sh
npm run build
npm run test:browser
npm run test:cache
npm run test:player
CARAMEL_WEIGHTS=./weights npm test
CARAMEL_WEIGHTS=./q8 CARAMEL_ENCODER=./weights/audiovae.safetensors \
  CAST_TEST_MIC=1 npm run test:browser
npm run test:sdk
node scripts/replay.mjs q8 replay weights/audiovae.safetensors
node docs/word-timing.mjs
python3 bench/summarize.py
```

To check the Apple silicon path, use the environment from the [quickstart](../README.md#python-quickstart). Provide a local pack to enable extra quantization checks.

```sh
CARAMEL_WEIGHTS=./weights CARAMEL_PACK=./balanced PYTHONPATH=python \
  python -m unittest discover -s test -v
CARAMEL_WEIGHTS=./weights PYTHONPATH=python python -m lab.solver.verify
```

See [native tests](../native/README.md), [timing checks](word-timing.md), [benchmark details](../bench/README.md) and the [PDF lab](../lab/pdf/README.md) for the longer experiments.
