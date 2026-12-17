import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { noise, bf16Bits } from '../src/random.ts';
import { Tokenizer } from '../src/tokenizer.ts';
import { encodeCard, decodeCard, wav, HOP, PATCH, MAX_CARD_BYTES } from '../src/card.ts';

const reference = JSON.parse(readFileSync(new URL('./fixtures/mlx.json', import.meta.url)));
test('noise matches MLX 0.32.5 prefixes for a fixed shape', () => {
	for (const [seed, expected] of Object.entries(reference.noise)) {
		const actual = Array.from(noise(Number(seed), 215 * PATCH).slice(0, 10), bf16Bits);
		assert.deepEqual(actual, expected);
	}
	assert.throws(() => noise(-1, 100));
});

const tokenizer = (process.env.CARAMEL_WEIGHTS ?? 'weights') + '/tokenizer.json';
test('official tokenizer parity', { skip: !existsSync(tokenizer) }, () => {
	const tok = new Tokenizer(readFileSync(tokenizer, 'utf8'));
	for (const [prompt, ids] of reference.tokens) assert.deepEqual(tok.prompt(prompt), ids);
});

function fixture(n = 8) {
	const samples = Float32Array.from({ length: n * HOP }, (_, i) => Math.sin(i / 50) / 2);
	return { name: 'Zoë', origin: 'design', latents: noise(42, n * PATCH), samples };
}

test('portable voice data, conventional PCM, all padding cases', async () => {
	for (const name of ['Zoë', 'Oak', 'Ari', 'Mira', '義', 'Echo 🎛']) {
		const card = fixture();
		card.name = name;
		const encoded = await encodeCard(card);
		const plain = wav(card.samples);
		const { name: n, samples, latents, origin } = await decodeCard(encoded.buffer);
		assert.equal(n, name);
		assert.equal(origin, 'design');
		assert.deepEqual(latents, card.latents);
		assert.ok(samples.every((x, i) => Math.abs(x - card.samples[i]) < 1 / 32768));
		assert.deepEqual(plain.slice(8), encoded.slice(8, plain.length));
		await assert.rejects(decodeCard(plain.buffer), /original/);
	}
});
test('reject corrupt, truncated, oversized or malformed data before GPU use', async () => {
	const card = fixture(5);
	const encoded = await encodeCard(card);
	for (const i of [0, 8, 16, 20, 40, 82, encoded.length - 33, encoded.length - 1]) {
		const copy = encoded.slice();
		copy[i] ^= 1;
		await assert.rejects(decodeCard(copy.buffer));
	}
	for (const i of [1, 20, 50, 100000, MAX_CARD_BYTES + 1])
		await assert.rejects(decodeCard(new ArrayBuffer(i)));
	await assert.rejects(decodeCard(encoded.buffer.slice(0, -1)));
	for (const name of ['aa/aa', '  ', 'A\nB', 'A'.repeat(37)])
		await assert.rejects(encodeCard({ ...card, name }));
	await assert.rejects(encodeCard({ ...card, origin: 'unknown' }), /origin/);
	for (const n of [3, 101]) await assert.rejects(encodeCard(fixture(n)));
	card.latents[43] = NaN;
	await assert.rejects(encodeCard(card));
});

test('every public card round-trips and has a matching, plain PCM take', async () => {
	for (const id of ['ada', 'emil', 'rue', 'felix']) {
		const local = (part) => readFileSync(new URL('../public/' + part, import.meta.url));
		const data = new Uint8Array(local('voices/' + id + '.cast.wav'));
		const card = await decodeCard(data.buffer);
		assert.equal(card.name.toLowerCase(), id);
		assert.equal(card.origin, 'recording');
		assert.deepEqual(await encodeCard(card), data);
		const bytes = local('demos/' + id + '.wav');
		const { marks, text, seconds } = JSON.parse(local('demos/' + id + '.json').toString());
		assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
		assert.equal(bytes.readUint32LE(24), 48000);
		assert.equal(bytes.readUint32LE(40) + 44, bytes.length);
		assert.equal(bytes.length, 44 + 2 * Math.round(48000 * seconds));
		assert.equal(marks.map((m) => m.word).join(' '), text);
		assert.ok(marks.every((m) => m.start >= 0 && m.end > m.start && m.end <= seconds + 0.001));
	}
});
