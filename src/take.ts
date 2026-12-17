// An editable WAV plays the finished take. The final RIFF chunk carries the
// settings and an ordinary, independently verifiable C2V1 voice card.
import {
	decodeCard,
	encodeCard,
	HOP,
	MAX_CARD_BYTES,
	pcm16,
	pcmLength,
	put,
	RATE,
	tag,
	type VoiceCard,
} from './card.ts';
import { tones, type Tone } from './tokenizer.ts';
import type { WordMark } from './marks.ts';
import type { Format } from './weights.ts';

const MAX_JSON = 65536,
	MAX_AUDIO = 40 * RATE,
	HEADER = 20,
	DIGEST = 32;
export const MAX_TAKE_BYTES = 44 + 2 * MAX_AUDIO + HEADER + MAX_JSON + MAX_CARD_BYTES + DIGEST;

type Script = {
	text: string;
	format: Format;
	seed: number;
	steps: number | 'fast';
	tone: Tone;
	direction: string;
	marks: WordMark[];
};
export type EditableTake = Script & { audio: Float32Array; card: VoiceCard };

const invalid = () => new Error('Invalid editable WAV. Use the original .take.wav file saved by Cast.');
const plain = (x: string, limit: number) =>
	typeof x === 'string' &&
	x.length <= limit &&
	!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cs}]/u.test(x);

// Explicitly select fields on both import and export. Never serialize other
// properties of the caller's object or spread arbitrary JSON into app state.
function script(value: Script, samples: number): Script {
	if (!value || !Number.isInteger(samples) || samples < 1 || samples > MAX_AUDIO || samples % HOP !== 0)
		throw invalid();
	const { text, format, seed, steps, tone, direction, marks } = value;
	if (
		!plain(text, 600) ||
		!plain(direction, 180) ||
		/[()\n]/.test(direction) ||
		(format !== 'bf16' && format !== 'q8') ||
		!Number.isInteger(seed) ||
		seed < 0 ||
		seed > 0xffffffff ||
		(steps !== 'fast' && (!Number.isInteger(steps) || steps < 4 || steps > 16)) ||
		typeof tone !== 'string' ||
		!Object.hasOwn(tones, tone) ||
		!Array.isArray(marks)
	)
		throw invalid();
	const words = text.split(/<p:(?:200|500|900)>|\s+/u).filter(Boolean);
	if (!words.length || marks.length !== words.length) throw invalid();
	let previous = 0;
	const times = Array.from(marks, (item, i) => {
		if (!item) throw invalid();
		const { word, start, end } = item;
		if (
			word !== words[i] ||
			!Number.isFinite(start) ||
			!Number.isFinite(end) ||
			start < previous ||
			end <= start ||
			end > samples / RATE
		)
			throw invalid();
		previous = end;
		return { word, start, end };
	});
	return { text, format, seed, steps, tone, direction, marks: times };
}

/** Just a routing hint. Always call decodeTake before using any content. */
export function looksLikeTake(buffer: ArrayBuffer) {
	const v = new DataView(buffer);
	if (v.byteLength < 48) return false;
	const offset = 44 + v.getUint32(40, true);
	return offset + 4 <= v.byteLength && tag(v, offset) === 'tAKE';
}

/** This export includes the original recording and reusable voice. For
 * finished audio alone, use wav(take.audio). */
export async function encodeTake(
	input: EditableTake,
	options: { permission: true },
): Promise<Uint8Array<ArrayBuffer>> {
	if (options?.permission !== true)
		throw new Error('Confirm permission to include the reusable voice in an editable WAV.');
	const { audio, card } = input;
	const data = new TextEncoder().encode(JSON.stringify(script(input, audio.length)));
	if (data.length > MAX_JSON) throw invalid();
	const voice = await encodeCard(card);
	const padding = data.length % 2;
	const bytes = pcm16(audio, HEADER + data.length + padding + voice.length + DIGEST);
	const v = new DataView(bytes.buffer),
		c = 44 + audio.length * 2;
	put(v, c, 'tAKE');
	v.setUint32(c + 4, bytes.byteLength - c - 8, true);
	put(v, c + 8, 'C2T1');
	v.setUint32(c + 12, data.length, true);
	v.setUint32(c + 16, voice.length, true);
	bytes.set(data, c + HEADER);
	bytes.set(voice, c + HEADER + data.length + padding);
	const hash = await crypto.subtle.digest('SHA-256', bytes.subarray(0, -DIGEST));
	bytes.set(new Uint8Array(hash), bytes.length - DIGEST);
	return bytes;
}

export async function decodeTake(buffer: ArrayBuffer): Promise<EditableTake> {
	const size = buffer.byteLength;
	if (size > MAX_TAKE_BYTES || !looksLikeTake(buffer)) throw invalid();
	const v = new DataView(buffer),
		length = pcmLength(v),
		c = 44 + length;
	if (
		length <= 0 ||
		length > 2 * MAX_AUDIO ||
		length % (2 * HOP) ||
		c + HEADER + DIGEST > size ||
		v.getUint32(c + 4, true) !== size - c - 8 ||
		tag(v, c + 8) !== 'C2T1'
	)
		throw invalid();
	const n = v.getUint32(c + 12, true),
		voice = v.getUint32(c + 16, true);
	const start = c + HEADER + n + (n % 2);
	if (
		!n ||
		n > MAX_JSON ||
		!voice ||
		voice > MAX_CARD_BYTES ||
		start + voice + DIGEST !== size ||
		(n % 2 && v.getUint8(start - 1) !== 0)
	)
		throw invalid();
	const bytes = new Uint8Array(buffer);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.subarray(0, -DIGEST)));
	if (!digest.every((x, i) => bytes[size - DIGEST + i] === x))
		throw new Error('This editable WAV changed after export. Ask for the original file.');
	let info: Script;
	try {
		const json = new TextDecoder('utf-8', { fatal: true }).decode(
			bytes.subarray(c + HEADER, c + HEADER + n),
		);
		info = script(JSON.parse(json), length / 2);
	} catch {
		throw invalid();
	}
	const card = await decodeCard(buffer.slice(start, start + voice));
	const audio = new Float32Array(length / 2);
	for (let i = 0; i < audio.length; ++i) audio[i] = v.getInt16(44 + 2 * i, true) / 32768;
	return { ...info, audio, card };
}
