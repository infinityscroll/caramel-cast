import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { decodeTake, encodeTake, looksLikeTake, MAX_TAKE_BYTES } from '../src/take.ts';
import { decodeCard, encodeCard, wav, HOP } from '../src/card.ts';

const file = (name) => new Uint8Array(readFileSync(new URL('../docs/' + name, import.meta.url)));
const voice = file('captain.cast.wav'),
	plain = file('saturn.wav'),
	saved = file('saturn.take.wav');
const permission = { permission: true };
const raw = await decodeTake(saved.buffer);
const reseal = (b) => b.set(createHash('sha256').update(b.subarray(0, -32)).digest(), b.length - 32);

test('the editable WAV plays the complete plain take and recovers the exact speaker and words', async () => {
	assert(looksLikeTake(saved.buffer));
	assert(!looksLikeTake(voice.buffer) && !looksLikeTake(plain.buffer));
	assert.deepEqual(saved.subarray(8, plain.length), plain.subarray(8));
	assert.deepEqual(wav(raw.audio), plain);
	assert.deepEqual(await encodeCard(raw.card), voice);
	assert.equal(raw.text, "If you look to your left, you'll see the rings of Saturn.");
	assert.deepEqual(raw.marks, JSON.parse(new TextDecoder().decode(file('saturn.json'))));
	assert.deepEqual(await encodeTake({ ...raw, privateNote: 'omit my draft' }, permission), saved);
	await assert.rejects(decodeCard(saved.buffer));
	await assert.rejects(decodeTake(plain.buffer));
	await assert.rejects(decodeTake(voice.buffer));
	await assert.rejects(encodeTake(raw, { permission: false }), /permission/);
});

test('script, custom settings, odd padding, Fast and 40-second limits survive a round trip', async () => {
	const text = 'Hello!<p:500>\n任',
		marks = [
			{ word: 'Hello!', start: 0, end: 0.8 },
			{ word: '任', start: 1.1, end: 2 },
		];
	for (const step of ['fast', 4, 7, 10, 16]) {
		const item = {
			...raw,
			text,
			marks,
			seed: 4294967295,
			steps: step,
			format: 'bf16',
			tone: 'serious',
			direction: 'gentle',
		};
		const data = await encodeTake(item, permission);
		assert.deepEqual(await decodeTake(data.buffer), item);
	}
	const large = { ...raw, audio: new Float32Array(40 * 48000) };
	const bytes = await encodeTake(large, permission);
	assert(bytes.length <= MAX_TAKE_BYTES);
	assert.equal((await decodeTake(bytes.buffer)).audio.length, 40 * 48000);
	await assert.rejects(encodeTake({ ...large, audio: new Float32Array(40 * 48000 + HOP) }, permission));
});

test('reject malformed lengths, bad checksums and a replacement card with an invalid inner checksum', async () => {
	const offset = plain.length;
	for (const i of [
		0,
		4,
		8,
		12,
		16,
		20,
		22,
		24,
		28,
		32,
		34,
		36,
		40,
		offset,
		offset + 4,
		offset + 8,
		offset + 12,
		offset + 16,
		offset + 20,
		saved.length - 33,
	]) {
		const bytes = saved.slice();
		bytes[i] ^= 1;
		reseal(bytes);
		await assert.rejects(decodeTake(bytes.buffer), undefined, 'offset ' + i);
	}
	for (const n of [0, 44, 113, saved.length - 32, saved.length - 1]) {
		await assert.rejects(decodeTake(saved.slice(0, n).buffer));
	}
	const broken = saved.slice();
	broken[44] ^= 1;
	await assert.rejects(decodeTake(broken.buffer), /changed after export/);
	// Even with a recomputed outer checksum, metadata cannot point outside
	// the container or introduce an unrecognized direction or invalid time.
	for (const [from, to] of [
		['"seed":123', '"seed":-23'],
		['"normal"', '"bogus!"'],
		['"start":0.1', '"start":8.1'],
		['"format":"q8"', '"format":"xx"'],
	]) {
		const bytes = saved.slice();
		const at = Buffer.from(bytes).indexOf(from, offset + 20);
		assert(at > 0 && from.length === to.length);
		bytes.set(Buffer.from(to), at);
		reseal(bytes);
		await assert.rejects(decodeTake(bytes.buffer), /Invalid editable/);
	}
	const huge = new Uint8Array(MAX_TAKE_BYTES + 1);
	await assert.rejects(decodeTake(huge.buffer));
});

test('malformed settings and captions never become editable takes', async () => {
	for (const bad of [
		{ seed: 2 ** 32 },
		{ tone: 'constructor' },
		{ text: '' },
		{ text: 'one'.repeat(201) },
		{ direction: '(words)' },
		{ direction: 'x\nx' },
		{ format: 'INT8' },
		{ steps: 3 },
		{ steps: 3.5 },
		{ steps: '4' },
		{ marks: [] },
		{ marks: new Array(raw.marks.length) },
		{ audio: raw.audio.slice(1) },
		{ audio: new Float32Array(HOP).fill(NaN) },
	]) {
		await assert.rejects(encodeTake({ ...raw, ...bad }, permission));
	}
	for (const mark of [
		{ word: 'false script' },
		{ start: -0.2 },
		{ end: 0 },
		{ start: NaN },
		{ end: 41 },
	]) {
		const marks = structuredClone(raw.marks);
		Object.assign(marks[1], mark);
		await assert.rejects(encodeTake({ ...raw, marks }, permission));
	}
});
