// Tests the published browser engine, including word timing and mastering.
// node bench/browser.mjs path/to/weights bench-output/browser
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [weights, output] = process.argv.slice(2);
if (!weights || !output) throw new Error('Pass a weight directory and an unused output directory.');
const root = fileURLToPath(new URL('../', import.meta.url));
const bundle = await readFile(join(root, 'dist/cast.js'));
const lines = JSON.parse(await readFile(join(root, 'bench/lines.json'), 'utf8'));
const names = ['ada', 'emil', 'rue', 'felix'];
const modes = [10, 'fast', 7];
const format = (await stat(join(weights, 'model.safetensors'))).size > 2e9 ? 'bf16' : 'q8';
const trials = new Map(modes.map((m) => [m, []]));
const dir = (m) => join(output, format + '-' + m);
for (const m of modes) await mkdir(dir(m), { recursive: true });
for (const m of modes) {
	try {
		await stat(join(dir(m), 'trials.json'));
		throw new Error('Use a new directory to preserve the previous results.');
	} catch (e) {
		if (e.code !== 'ENOENT') throw e;
	}
}
const app = createServer((req, res) => {
	if (req.url === '/engine.js') {
		res.writeHead(200, { 'Content-Type': 'text/javascript' });
		res.end(bundle);
	} else if (req.url === '/') {
		res.writeHead(200, { 'Content-Type': 'text/html' });
		res.end('<input id="files" type=file multiple><input id="card" type=file>');
	} else {
		res.writeHead(404);
		res.end();
	}
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
let browser;
try {
	browser = await chromium.launch({
		channel: process.env.CAST_BROWSER || 'chrome',
		headless: true,
		args: ['--enable-gpu', '--disable-background-networking'],
	});
	const page = await browser.newPage();
	page.on('pageerror', (e) => console.error(e));
	await page.goto('http://127.0.0.1:' + app.address().port);
	await page.setInputFiles(
		'#files',
		[
			'config.json',
			'tokenizer.json',
			'model.safetensors',
			'voices.safetensors',
			'vocoder.safetensors',
		].map((f) => resolve(weights, f)),
	);
	await page.evaluate(async (format) => {
		window.lib = await import('/engine.js');
		window.engine = await lib.Cast.load({ format, files: [...document.querySelector('#files').files] });
	}, format);
	for (const name of names) {
		await page.setInputFiles('#card', join(root, 'public/voices/' + name + '.cast.wav'));
		await page.evaluate(async (modes) => {
			window.speaker = await lib.decodeCard(
				await document.querySelector('#card').files[0].arrayBuffer(),
			);
			// Compile the reference and warm each schedule on the same line.
			for (const steps of modes)
				await engine.render({ text: 'Here is a short warm up.', steps, speaker });
		}, modes);
		for (const [i, text] of lines.entries()) {
			const offset = (names.indexOf(name) + i) % modes.length;
			for (const steps of [...modes.slice(offset), ...modes.slice(0, offset)]) {
				const request = { steps, seed: 697, text };
				const result = await page.evaluate(async (req) => {
					const { audio, seconds, firstChunkMs, totalMs } = await engine.render({ ...req, speaker });
					const encoded = lib.wav(audio);
					let s = '';
					for (let start = 0; start < encoded.length; start += 8192)
						s += String.fromCharCode(...encoded.subarray(start, start + 8192));
					return {
						wav: btoa(s),
						audio_s: seconds,
						first_chunk_ms: +firstChunkMs.toFixed(3),
						render_s: +(totalMs / 1000).toFixed(6),
					};
				}, request);
				const file = name + '-' + i + '.wav';
				const { wav, ...metrics } = result;
				await writeFile(join(dir(steps), file), Buffer.from(wav, 'base64'), { flag: 'wx' });
				trials.get(steps).push({ file, voice: name, ...request, chunk_samples: 7680, ...metrics });
				console.log(steps, file, metrics.render_s);
			}
		}
	}
	for (const [sampler, rows] of trials) {
		const first = rows.map((r) => r.first_chunk_ms).sort((a, b) => a - b);
		const median = (first[Math.floor(first.length / 2)] + first[Math.floor((first.length - 1) / 2)]) / 2;
		const sum = (k) => rows.reduce((total, r) => total + r[k], 0);
		const metrics = {
			sampler,
			weights: format,
			browser: browser.version(),
			throughput: +(sum('audio_s') / sum('render_s')).toFixed(3),
			median_first_ms: +median.toFixed(2),
		};
		console.log(metrics);
		await writeFile(
			join(dir(sampler), 'trials.json'),
			JSON.stringify({ ...metrics, trials: rows }, null, 2) + '\n',
		);
	}
} finally {
	await browser?.close();
	app.close();
}
