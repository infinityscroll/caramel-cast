// Re-render every preview using local files. Exact hashes can vary by GPU.
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const [weights, output] = process.argv.slice(2);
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
	await page.evaluate(() => engine.destroy());
	assert.deepEqual(requests, []);
	console.log(exact + ' / 4 WAVs byte-identical. No network requests.');
	if (process.env.CAST_EXACT === '1') assert.equal(exact, 4);
} finally {
	await browser.close();
}
