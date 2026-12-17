// A voice card is ordinary RIFF/WAVE plus a small, versioned Caramel
// conditioning chunk. See docs/card-format.md for the byte layout.
import { bf16Bits } from './random.ts';

export const RATE = 48000;
export const HOP = 7680;
export const PATCH = 4 * 64;
export const MAX_PATCHES = 100;
export const MAX_CARD_BYTES = 1_600_000;
const WAVE_HEADER = 44;
const CARD_HEADER = 16;
const HASH_SIZE = 32;

export type VoiceCard = {
	name: string;
	latents: Float32Array;
	samples: Float32Array;
	origin: 'design' | 'recording';
};

export function put(view: DataView, offset: number, ascii: string) {
	for (let i = 0; i < ascii.length; i++) view.setUint8(offset + i, ascii.charCodeAt(i));
}

export function tag(view: DataView, offset: number) {
	return String.fromCharCode(...new Uint8Array(view.buffer, offset, 4));
}

export function pcm16(samples: Float32Array, extra = 0): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(WAVE_HEADER + 2 * samples.length + extra);
	const v = new DataView(bytes.buffer);
	put(v, 0, 'RIFF');
	v.setUint32(4, bytes.length - 8, true);
	put(v, 8, 'WAVEfmt ');
	v.setUint32(16, 16, true);
	v.setUint16(20, 1, true);
	v.setUint16(22, 1, true);
	v.setUint32(24, RATE, true);
	v.setUint32(28, 2 * RATE, true);
	v.setUint16(32, 2, true);
	v.setUint16(34, 16, true);
	put(v, 36, 'data');
	v.setUint32(40, 2 * samples.length, true);
	for (let i = 0; i < samples.length; i++) {
		const x = samples[i];
		if (!Number.isFinite(x)) throw new Error('Non-finite audio. Try a different seed.');
		v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(x * 32768))), true);
	}
	return bytes;
}

/** A plain audio export. No reusable voice data is included. */
export function wav(samples: Float32Array) {
	return pcm16(samples);
}

export function checkName(name: string) {
	if (
		typeof name !== 'string' ||
		name !== name.trim() ||
		name.length < 1 ||
		[...name].length > 36 ||
		/[\p{Cc}\p{Cf}\p{Cs}\/\\]/u.test(name)
	)
		throw new Error('Give this voice a name of 1–36 characters without slashes or control characters.');
}

export function checkPatches(latents: Float32Array) {
	const patches = latents.length / PATCH;
	if (!Number.isInteger(patches) || patches < 4 || patches > MAX_PATCHES)
		throw new Error('A voice card needs between 0.64 and 16 seconds of Caramel audio.');
	let energy = 0;
	for (const x of latents) {
		if (!Number.isFinite(x) || Math.abs(x) > 256) throw new Error('Invalid voice data.');
		energy += x * x;
	}
	if (energy < 1e-6) throw new Error('This voice is empty.');
	return patches;
}

// After decodeCard or decodeTake verifies a file, its final 32 bytes are
// the SHA-256 digest of all preceding bytes. Never use this for validation.
export function fileDigest(bytes: Uint8Array) {
	return Array.from(bytes.subarray(-HASH_SIZE), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function encodeCard(card: VoiceCard): Promise<Uint8Array<ArrayBuffer>> {
	checkName(card.name);
	if (card.origin !== 'design' && card.origin !== 'recording') throw new Error('Unknown voice origin.');
	const count = checkPatches(card.latents);
	if (count * HOP !== card.samples.length)
		throw new Error('The voice and preview have different lengths.');
	const name = new TextEncoder().encode(card.name);
	const body = CARD_HEADER + name.length + (name.length % 2) + card.latents.length * 2 + HASH_SIZE;
	const bytes = pcm16(card.samples, 8 + body);
	const c = WAVE_HEADER + card.samples.length * 2;
	const v = new DataView(bytes.buffer);
	put(v, c, 'cAST');
	v.setUint32(c + 4, body, true);
	put(v, c + 8, 'C2V1');
	v.setUint16(c + 12, count, true);
	v.setUint16(c + 14, name.length, true);
	v.setUint32(c + 16, card.origin === 'recording' ? 1 : 0, true);
	// c+20..23 reserved (zero). No prompts, paths or device identifiers.
	bytes.set(name, c + 24);
	const start = c + 24 + name.length + (name.length % 2);
	for (let i = 0; i < card.latents.length; i++)
		v.setUint16(start + 2 * i, bf16Bits(card.latents[i]), true);
	const digest = await crypto.subtle.digest('SHA-256', bytes.subarray(0, -HASH_SIZE));
	bytes.set(new Uint8Array(digest), bytes.length - HASH_SIZE);
	return bytes;
}

// Both voice cards and editable takes have a canonical mono PCM prefix.
export function pcmLength(v: DataView) {
	if (v.byteLength < WAVE_HEADER) return -1;
	if (
		tag(v, 0) !== 'RIFF' ||
		v.getUint32(4, true) !== v.byteLength - 8 ||
		tag(v, 8) !== 'WAVE' ||
		tag(v, 12) !== 'fmt ' ||
		v.getUint32(16, true) !== 16 ||
		v.getUint16(20, true) !== 1 ||
		v.getUint16(22, true) !== 1 ||
		v.getUint32(24, true) !== RATE ||
		v.getUint32(28, true) !== RATE * 2 ||
		v.getUint16(32, true) !== 2 ||
		v.getUint16(34, true) !== 16 ||
		tag(v, 36) !== 'data'
	)
		return -1;
	return v.getUint32(40, true);
}

/** Accept only the bounded, canonical v1 layout. Never evaluate embedded code. */
export async function decodeCard(buffer: ArrayBuffer): Promise<VoiceCard> {
	const size = buffer.byteLength;
	const v = new DataView(buffer);
	const invalid = () =>
		new Error(
			'This is not a Caramel voice card. Choose the original .cast.wav file, without re-encoding it.',
		);
	if (size > MAX_CARD_BYTES || size < WAVE_HEADER + 8 + CARD_HEADER + HASH_SIZE) throw invalid();
	const length = pcmLength(v);
	if (length < 0) throw invalid();
	const c = WAVE_HEADER + length;
	if (
		c + 24 + HASH_SIZE > size ||
		tag(v, c) !== 'cAST' ||
		v.getUint32(c + 4, true) !== size - c - 8 ||
		tag(v, c + 8) !== 'C2V1'
	)
		throw invalid();
	const count = v.getUint16(c + 12, true);
	const nameSize = v.getUint16(c + 14, true);
	const flags = v.getUint32(c + 16, true);
	const start = c + 24 + nameSize + (nameSize % 2);
	if (
		count < 4 ||
		count > MAX_PATCHES ||
		count * HOP * 2 !== length ||
		nameSize < 1 ||
		nameSize > 144 ||
		flags > 1 ||
		v.getUint32(c + 20, true) !== 0 ||
		start + 2 * count * PATCH + HASH_SIZE !== size ||
		(nameSize % 2 && v.getUint8(start - 1) !== 0)
	)
		throw invalid();
	const bytes = new Uint8Array(buffer);
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.subarray(0, -HASH_SIZE)));
	if (!hash.every((b, i) => b === bytes[size - HASH_SIZE + i]))
		throw new Error('This card changed after export. Ask for the original file.');
	const name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
		bytes.subarray(c + 24, c + 24 + nameSize),
	);
	checkName(name);
	const latents = new Float32Array(count * PATCH);
	const bits = new Uint32Array(latents.buffer);
	for (let i = 0; i < latents.length; i++) bits[i] = v.getUint16(start + i * 2, true) << 16;
	checkPatches(latents);
	const samples = new Float32Array(count * HOP);
	for (let i = 0; i < samples.length; i++) samples[i] = v.getInt16(WAVE_HEADER + 2 * i, true) / 32768;
	return { name, latents, samples, origin: flags === 1 ? 'recording' : 'design' };
}
