// Re-render every preview using local files. Exact hashes can vary by GPU.
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const [weights, output, encoder] = process.argv.slice(2);
if (!weights || !output) throw new Error('Pass the Q8 directory and a new output directory.');
const file = (name) => fileURLToPath(new URL('../' + name, import.meta.url));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
await mkdir(output);
const browser = await chromium.launch({
	channel: process.env.CAST_BROWSER || 'chrome',
	headless: true,
	args: ['--enable-gpu', '--disable-background-networking'],
});
try {
	const context = await browser.newContext({ offline: true });
	const page = await context.newPage();
	const requests = [];
	page.on('request', (r) => {
		if (/^https?:/.test(r.url())) requests.push(r.url());
	});
	await page.goto(new URL('../LICENSE', import.meta.url).href);
	await page.setContent('<input type=file multiple id=weights><input type=file id=card>');
	const module = await readFile(file('dist/cast.js'), 'utf8');
	await page.evaluate(async (code) => {
		const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
		try {
			window.lib = await import(url);
		} finally {
			URL.revokeObjectURL(url);
		}
	}, module);
	await page.setInputFiles(
		'#weights',
		[
			'config.json',
			'model.safetensors',
			'tokenizer.json',
			'voices.safetensors',
			'vocoder.safetensors',
		].map((f) => resolve(weights, f)),
	);
	await page.evaluate(async () => {
		const files = [...document.querySelector('#weights').files];
		window.engine = await lib.Cast.load({ format: 'q8', files });
	});
	let exact = 0;
	for (const name of ['ada', 'emil', 'rue', 'felix']) {
		const card = file('public/voices/' + name + '.cast.wav');
		const demo = file('public/demos/' + name);
		await page.setInputFiles('#card', card);
		const { text, seed, steps } = JSON.parse(await readFile(demo + '.json', 'utf8'));
		const result = await page.evaluate(
			async (options) => {
				const speaker = await lib.decodeCard(
					await document.querySelector('#card').files[0].arrayBuffer(),
				);
				const { audio, marks, seconds } = await engine.render({ speaker, ...options });
				const bytes = lib.wav(audio);
				let data = '';
				for (let i = 0; i < bytes.length; i += 8192)
					data += String.fromCharCode(...bytes.subarray(i, i + 8192));
				return { audio: btoa(data), marks, seconds };
			},
			{ text, seed, steps },
		);
		const bytes = Buffer.from(result.audio, 'base64');
		assert.ok(bytes.length > 48000);
		const match = hash(bytes) === hash(await readFile(demo + '.wav'));
		if (match) exact++;
		console.log(name, result.seconds, hash(bytes), match ? 'matches' : 'differs');
		await writeFile(resolve(output, name + '.wav'), bytes, { flag: 'wx' });
		await writeFile(
			resolve(output, name + '.json'),
			JSON.stringify({ text, seed, steps, seconds: result.seconds, marks: result.marks }, null, 2) +
				'\n',
			{ flag: 'wx' },
		);
	}
	// The same WAV the listener hears is the input for two more renders.
	// Verify the original line, then reuse the embedded speaker for new words.
	await page.setInputFiles('#card', file('docs/saturn.take.wav'));
	for (const [name, replacement] of [
		['saturn', null],
		['moon', 'We are about to land on the moon.'],
	]) {
		const result = await page.evaluate(async (replacement) => {
			const file = document.querySelector('#card').files[0];
			const saved = await lib.decodeTake(await file.arrayBuffer());
			const { card, format, tone, direction, seed, steps } = saved;
			const text = replacement ?? saved.text;
			const { audio, marks, seconds } = await engine.render({
				speaker: card,
				text,
				tone,
				direction,
				seed,
				steps,
			});
			const encoded = await lib.encodeTake(
				{ card, format, text, tone, direction, seed, steps, audio, marks },
				{ permission: true },
			);
			const reopened = await lib.decodeTake(encoded.buffer);
			return {
				audio: lib.wav(reopened.audio).toBase64(),
				editable: encoded.toBase64(),
				seconds,
				words: reopened.marks.map((m) => m.word).join(' '),
				text,
			};
		}, replacement);
		assert.equal(result.text, result.words);
		const bytes = Buffer.from(result.audio, 'base64');
		const match = hash(bytes) === hash(await readFile(file('docs/' + name + '.wav')));
		if (match) exact++;
		console.log(name, result.seconds, hash(bytes), match ? 'matches' : 'differs');
		await writeFile(resolve(output, name + '.take.wav'), Buffer.from(result.editable, 'base64'), {
			flag: 'wx',
		});
	}
	// Optionally test recording-to-speech with the public SDK. Strip all features
	// from the synthetic Captain card before giving its plain audio to createCard.
	if (encoder) {
		await page.setInputFiles('#card', file('docs/captain.cast.wav'));
		await page.setInputFiles('#weights', resolve(encoder));
		const text = "If you look to your left, you'll see the rings of Saturn.";
		const result = await page.evaluate(async (text) => {
			const source = await lib.decodeCard(await document.querySelector('#card').files[0].arrayBuffer());
			const clip = new Blob([lib.wav(source.samples)], { type: 'audio/wav' });
			const fresh = await lib.createCard(clip, {
				name: 'Captain',
				permission: true,
				encoder: document.querySelector('#weights').files[0],
			});
			const bytes = await lib.encodeCard(fresh);
			const speaker = await lib.decodeCard(bytes.buffer);
			const chunks = [];
			const { audio, marks, seconds } = await engine.render(
				{ text, speaker, seed: 123, steps: 10 },
				{ onChunk: (x) => chunks.push(x.length) },
			);
			return {
				clip: bytes.toBase64(),
				audio: lib.wav(audio).toBase64(),
				marks,
				seconds,
				chunks,
				name: speaker.name,
				audible: audio.some((x) => Math.abs(x) > 0.01),
			};
		}, text);
		assert.equal(result.name, 'Captain');
		assert.ok(result.chunks.length > 6 && result.chunks.every((n) => n === 7680));
		assert.ok(result.audible);
		assert.equal(result.marks.map((m) => m.word).join(' '), text);
		const clip = Buffer.from(result.clip, 'base64');
		const take = Buffer.from(result.audio, 'base64');
		await writeFile(resolve(output, 'captain.cast.wav'), clip, { flag: 'wx' });
		await writeFile(resolve(output, 'saturn.wav'), take, { flag: 'wx' });
		console.log(
			'Captain re-encoded and rendered offline',
			result.seconds,
			'seconds in',
			result.chunks.length,
			'chunks.',
		);
	}
	await page.evaluate(() => engine.destroy());
	assert.deepEqual(requests, []);
	console.log(exact + ' / 6 plain WAVs byte-identical. No network requests.');
	if (process.env.CAST_EXACT === '1') assert.equal(exact, 6);
} finally {
	await browser.close();
}
