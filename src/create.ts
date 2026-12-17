import { checkName, type VoiceCard } from './card.ts';
import { decodeClip, fromClip } from './clip.ts';
import { encodeRecording } from './encoder';
import type { Report } from './weights.ts';

export type CardOptions = {
	name: string;
	/** Ask the speaker before synthesizing or sharing their voice. */
	permission: true;
	/** Local AudioVAE. Omit to use the cache or download the pinned encoder. */
	encoder?: File;
	signal?: AbortSignal;
	onProgress?: Report;
};

/**
 * Turn a 2–12 second clip into a reusable speaker in a WebGPU browser window.
 * Pass the result to render() or serialize it with encodeCard().
 * The preview is audible and the features can be used to generate new speech.
 */
export async function createCard(clip: Blob, options: CardOptions): Promise<VoiceCard> {
	if (options?.permission !== true)
		throw new Error('Confirm permission to synthesize this voice before creating a card.');
	const { name, onProgress, signal, encoder } = options;
	checkName(name);
	signal?.throwIfAborted();
	const pcm = await decodeClip(clip);
	signal?.throwIfAborted();
	const latents = await encodeRecording(pcm, onProgress, signal, encoder);
	signal?.throwIfAborted();
	const card = await fromClip(name, pcm, latents);
	signal?.throwIfAborted();
	return card;
}
