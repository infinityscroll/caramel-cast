// Share the same mono input between the model and the playable reference.
import { HOP, PATCH, RATE, type VoiceCard } from './card.ts';

export const INPUT_RATE = 16000;
export const MIN_SECONDS = 2;
export const MAX_SECONDS = 12;
const MAX_BYTES = 15 * 1024 * 1024;

export function validateRecording(input: Float32Array) {
	if (input.length < MIN_SECONDS * INPUT_RATE || input.length > MAX_SECONDS * INPUT_RATE)
		throw new Error('Choose 2–12 seconds of clean speech from one speaker.');
	let energy = 0,
		peak = 0;
	for (const x of input) {
		energy += x * x;
		peak = Math.max(peak, Math.abs(x));
	}
	if (!Number.isFinite(energy) || energy / input.length < 1e-7 || peak < 0.002)
		throw new Error('The clip is too quiet or empty. Try a clearer recording.');
}

export async function decodeClip(blob: Blob) {
	if (blob.size > MAX_BYTES) throw new Error('Use a clip under 15 MB and 2–12 seconds long.');
	if (typeof OfflineAudioContext === 'undefined')
		throw new Error('Decode a recording in a browser window with Web Audio.');
	const ctx = new OfflineAudioContext(1, 1, INPUT_RATE);
	const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
	if (decoded.length < MIN_SECONDS * INPUT_RATE || decoded.length > MAX_SECONDS * INPUT_RATE) {
		throw new Error('Choose 2–12 seconds of clean speech from one person.');
	}
	const pcm = new Float32Array(decoded.length);
	for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
		const x = decoded.getChannelData(ch);
		for (let i = 0; i < x.length; i++) pcm[i] += x[i] / decoded.numberOfChannels;
	}
	validateRecording(pcm);
	return pcm;
}

export async function upsample(input: Float32Array, length: number) {
	const ctx = new OfflineAudioContext(1, length, RATE);
	const source = ctx.createBufferSource();
	const buffer = ctx.createBuffer(1, input.length, INPUT_RATE);
	buffer.getChannelData(0).set(input);
	source.buffer = buffer;
	source.connect(ctx.destination);
	source.start();
	return (await ctx.startRendering()).getChannelData(0);
}

export async function fromClip(
	name: string,
	pcm: Float32Array,
	latents: Float32Array,
): Promise<VoiceCard> {
	const samples = await upsample(pcm, (latents.length / PATCH) * HOP);
	return { name, samples, latents, origin: 'recording' };
}
