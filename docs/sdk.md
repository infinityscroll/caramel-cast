# Caramel Cast for web apps

Turn a short recording into a reusable WAV or render a new line from a card. This browser ES module includes the inference code, TypeScript declarations and license texts. There are no runtime package dependencies. Weights download separately. Use a desktop WebGPU browser on HTTPS or localhost.

From the project root, `npm ci` and `npm run sdk` build a local archive in `dist`. Install it in another app with `npm install ./caramel-cast-0.1.0.tgz`. The package is private and intended for local installation. You can also import `./cast.js` directly in a browser and include `credits.txt` when distributing it.

## Speak an existing card

Run from a user action. The initial Compact download is about 1.51 GB. The browser verifies the pinned files and caches them when possible.

```ts
import { Cast, decodeCard, wav, subtitles } from 'caramel-cast';

export async function speak(card: File, text: string) {
  const speaker = await decodeCard(await card.arrayBuffer());
  const engine = await Cast.load({ format: 'q8' });
  try {
    const take = await engine.render({ text, speaker, steps: 10, seed: 123 });
    return {
      audio: new Blob([wav(take.audio)], { type: 'audio/wav' }),
      captions: subtitles(take.marks, 'srt'),
    };
  } finally {
    engine.destroy();
  }
}
```

Keep an engine open between lines for lower latency. Submit one request at a time. Use a dedicated worker for responsiveness. The second argument to `render` accepts `{ signal, onChunk(pcm, elapsedMs) {} }`. Each chunk has 7,680 mono 48 kHz samples before final mastering. Timings are estimates.

## Make a voice card

Only use audio you have permission to synthesize and share. A card carries both an audible preview and features that can generate new speech. Collect the speaker’s permission before setting `permission: true`. The flag records no evidence of authorization. To share only a finished take, export the plain WAV above.

```ts
import { createCard, encodeCard } from 'caramel-cast';

export async function saveVoice(clip: File, name: string, permission: boolean) {
  if (!permission) throw new Error('Ask the speaker first.');
  const card = await createCard(clip, { name, permission });
  return new Blob([await encodeCard(card)], { type: 'audio/wav' });
}
```

Call `createCard` in a browser window with Web Audio. It accepts 2–12 seconds from one speaker. It mixes the clip to mono at 16 kHz, encodes its features and pads the 48 kHz preview to a 160 ms boundary. Card creation needs only the AudioVAE encoder, about 194 MB. Pass the resulting card directly as `speaker` or save its bytes with the suffix `.cast.wav`. Re-encoding in a media editor can remove the features.

## Rewrite an editable WAV

A `.take.wav` plays the finished line. It also includes the original voice card, script, estimated word times and render settings. Call `decodeTake` to inspect them without loading a model. Only load weights after the user approves the model choice and any download. Use a plain `wav(take.audio)` export to leave the reusable voice and script out.

```ts
import { Cast, decodeTake, encodeTake } from 'caramel-cast';

// Call on a user action with a trusted file and permission to reuse and share its voice.
export async function rewrite(file: File, text: string, permission: boolean) {
  if (!permission) throw new Error('Ask the speaker first.');
  const saved = await decodeTake(await file.arrayBuffer());
  const { card, format, tone, direction, steps, seed } = saved;
  const engine = await Cast.load({ format });
  try {
    const { audio, marks } = await engine.render({
      text, speaker: card, tone, direction, steps, seed,
    });
    const bytes = await encodeTake({
      card, format, text, tone, direction, steps, seed, audio, marks,
    }, { permission });
    return new Blob([bytes], { type: 'audio/wav' });
  } finally {
    engine.destroy();
  }
}
```

`encodeTake` writes a single reading and a complete voice card. It omits other takes and drafts. Pass the exact text and settings used to create the audio. Word times describe the supplied text and can differ from what the speaker said. A checksum catches accidental changes. It cannot authenticate a speaker or verify the script.

## Work offline

For a local-only session, pass the five pinned Caramel model files as `files: File[]` in `Cast.load`, and the separate AudioVAE file as `encoder: File` in `createCard`. Preparing a new card and speaking it uses no network with those selections. The files must remain available while the model is active.

Built on [Cloudy's Caramel-2](https://github.com/naklecha/caramel-2), [OpenBMB VoxCPM2](https://github.com/OpenBMB/VoxCPM) and [Stanislav Khromov's WebGPU port](https://github.com/khromov/caramel-2/tree/9bcd107931088d0be417b184c663a8b213ebb095/webgpu). See `credits.txt`, `NOTICE` and `LICENSE`.
