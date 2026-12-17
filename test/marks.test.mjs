import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { alignWords, onsets, subtitles } from '../src/marks.ts';
import { Tokenizer } from '../src/tokenizer.ts';

const tokenizer = (process.env.CARAMEL_WEIGHTS ?? 'weights') + '/tokenizer.json';
test(
	'hidden tone, punctuation, UTF-16 and adjacent pause tags',
	{ skip: !existsSync(tokenizer) },
	() => {
		const tok = new Tokenizer(readFileSync(tokenizer, 'utf8'));
		const p = tok.withOffsets('  Hello, world.<p:500> 🙂 Ready?  ', 'slow');
		assert.deepEqual(p.words, ['Hello,', 'world.', '🙂', 'Ready?']);
		assert.deepEqual(p.positions, [4, 6, 9, 10]);
		assert.equal(p.ids[8], 73443);
	},
);

test('four attention rows ignore voice prefix and leave pauses blank', () => {
	const prompt = { ids: [1, 5, 6, 7, 8, 101], positions: [1, 2, 3], words: ['One', 'two', 'three.'] };
	const ref = 4,
		stride = prompt.ids.length + ref;
	const frames = Array.from({ length: 12 }, (_, i) => {
		const f = new Float32Array(4 * stride).fill(-5);
		for (let h = 0; h < 4; h++) {
			f[h * stride + 3] = 100;
			f[h * stride + ref + 1 + Math.floor(i / 4)] = 6;
		}
		return f;
	});
	assert.deepEqual(
		onsets(prompt, frames, ref).map((t) => Math.round(t * 1000)),
		[0, 693, 1325],
	);
	const audio = new Float32Array(48000 * 2).fill(0.1);
	audio.fill(0, 24000, 45120);
	assert.deepEqual(alignWords(prompt, frames, audio, ref), [
		{ word: 'One', start: 0, end: 0.5 },
		{ word: 'two', start: 0.94, end: 1.325 },
		{ word: 'three.', start: 1.325, end: 2 },
	]);
});

test('subtitles group phrases, escape user input and round timestamps', () => {
	const marks = [
		{ word: '<Hi>', start: 0, end: 0.4 },
		{ word: '&', start: 0.4, end: 1 },
		{ word: 'bye.', start: 1.5, end: 2 },
	];
	const text = subtitles(marks, 'karaoke');
	assert.ok(text.startsWith('WEBVTT\n\n'));
	assert.ok(text.includes('&lt;Hi&gt; <00:00:00.400>&amp;'));
	assert.ok(text.includes('2\n00:00:01.500 --> 00:00:02.000\nbye.'));
	assert.ok(subtitles(marks).includes('&lt;Hi&gt; &amp;'));
	assert.ok(subtitles(marks, 'srt').startsWith('1\n00:00:00,000 --> 00:00:01,000'));
	assert.equal(subtitles([], 'srt'), '');
	assert.equal(subtitles([]), 'WEBVTT\n\n');
});

test('WebGPU score layout matches MLX onset estimates', () => {
	const fixture = JSON.parse(readFileSync(new URL('./fixtures/attention.json', import.meta.url)));
	const [heads, queries, tokens] = fixture.shape;
	const frames = Array.from({ length: queries }, (_, f) =>
		Float32Array.from(
			{ length: heads * tokens },
			(_, i) => fixture.scores[(Math.floor(i / tokens) * queries + f) * tokens + (i % tokens)],
		),
	);
	const actual = onsets(fixture, frames, 0);
	for (const [i, t] of fixture.onsets.entries()) assert.ok(Math.abs(actual[i] - t) < 1e-5);
});

test('balance captions across short hesitations without flashing single words', () => {
	const words = 'Someone left a small blue envelope on the kitchen table.'.split(' ');
	const marks = words.map((word, i) => {
		const start = i * 0.25 + (i >= 8 ? 0.3 : 0) + (i >= 9 ? 0.25 : 0);
		return { word, start, end: start + 0.25 };
	});
	const srt = subtitles(marks, 'srt');
	assert.equal(srt.split(' --> ').length - 1, 2);
	assert.ok(srt.includes('Someone left a small blue envelope\n'));
	assert.ok(srt.includes('on the kitchen table.\n'));
	const brand = [{ word: 'R&D', start: 0, end: 1 }];
	assert.ok(subtitles(brand, 'srt').includes('R&D'));
	assert.ok(subtitles(brand).includes('R&amp;D'));
});
