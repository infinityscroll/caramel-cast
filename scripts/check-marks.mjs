// Real WebGPU smoke test. Local weights only. Use CARAMEL_CARD for an optional voice card.
// An optional CARAMEL_MARKS_OUT directory collects the generated evidence.
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const root = process.env.CARAMEL_WEIGHTS ?? 'weights';
const card = process.env.CARAMEL_CARD;
const output = process.env.CARAMEL_MARKS_OUT;
const limit = Number(process.env.CARAMEL_MARKS_SECONDS ?? 90);
const testMore = process.env.CARAMEL_MARKS_EXTENDED === '1';
const files = [
	'config.json',
	'tokenizer.json',
	'model.safetensors',
	'vocoder.safetensors',
	'voices.safetensors',
].map((k) => resolve(root, k));
const bundle = await build({
	entryPoints: ['src/index.ts'],
	format: 'esm',
	platform: 'browser',
	bundle: true,
	write: false,
});
const start = Date.now();
const browser = await chromium.launch({
	channel: 'chrome',
	headless: true,
	args: ['--enable-gpu', '--disable-background-networking'],
});
try {
	const page = await browser.newPage();
	const failures = [];
	page.on('pageerror', (e) => failures.push(e.message));
	page.on('console', (m) => {
		if (m.type() === 'error') failures.push(m.text());
		else console.log(m.text());
	});
	const origin = 'http://127.0.0.1:48825';
	// Interception keeps the app local and avoids starting a web server.
	await page.route('**/*', (route) => {
		const url = route.request().url();
		if (url === origin + '/')
			return route.fulfill({
				contentType: 'text/html',
				body: '<!doctype html><title>Timing</title><link rel="icon" href="data:,"><input type="file" id="weights" multiple><input type="file" id="card">',
			});
		if (url === origin + '/cast.js')
			return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
		return route.abort();
	});
	await page.goto(origin + '/');
	await page.setInputFiles('#weights', files);
	if (card) await page.setInputFiles('#card', resolve(card));
	const boot = await page.evaluate(async () => {
		const lib = await import('./cast.js');
		const files = Array.from(document.querySelector('#weights').files);
		const file = document.querySelector('#card').files[0];
		const speaker = file ? await lib.decodeCard(await file.arrayBuffer()) : null;
		const begin = performance.now();
		let calls = 0;
		const cast = await lib.Cast.load({ files, format: 'bf16' }, (p) => {
			if (++calls % 180 === 0) console.log('weights', p.phase, Math.round(p.loaded / 1e6), 'MB');
		});
		window.session = { lib, cast, speaker };
		return { loadMs: performance.now() - begin, card: speaker?.name ?? null };
	});
	console.log('ready', JSON.stringify(boot));
	const first = {
		text: 'Someone left a small blue envelope on the kitchen table.',
		speaker: 'male',
		seed: 123,
		steps: 10,
	};
	const cases = [first];
	if (card) cases.push({ ...first, speaker: 'card' });
	cases.push({
		text: "Right. <p:500> Let's try that one more time.",
		speaker: 'female',
		seed: 716,
		steps: 7,
	});
	cases.push({ ...first, repeat: true });
	if (testMore)
		cases.push(
			{
				text: 'Can you hear me? <p:900> How about now?',
				speaker: card ? 'card' : 'male',
				seed: 725,
				steps: 7,
			},
			{
				text: 'We made it to the top just in time to see the sunset!',
				speaker: 'female',
				tone: 'excited',
				seed: 4085,
				steps: 7,
			},
			{
				text: 'Look, I know this sounds crazy, but the door was already open.',
				speaker: card ? 'card' : 'male',
				seed: 802,
				steps: 10,
			},
			{
				text: 'I told my sister about your idea, and she loved it.',
				speaker: 'male',
				tone: 'happy',
				seed: 4084,
				steps: 7,
			},
			{
				text: 'I suppose it depends on what you mean by a perfect day.',
				speaker: card ? 'card' : 'female',
				tone: 'thinking',
				seed: 4089,
				steps: 7,
			},
			{
				text: 'First, check the clock. <p:900> Then look out the window.',
				speaker: card ? 'card' : 'male',
				seed: 4088,
				steps: 7,
			},
			{
				text: 'Some things are easier to understand when you hear them out loud.',
				speaker: 'male',
				tone: 'serious',
				seed: 718,
				steps: 7,
			},
		);
	const meta = {};
	if (output) await mkdir(output, { recursive: true });
	for (const [i, spec] of cases.entries()) {
		if (i > 3 && (Date.now() - start) / 1000 > limit - 10) break;
		const name = String(i).padStart(3, '0');
		const res = await page.evaluate(
			async ({ spec, save }) => {
				const { lib, cast, speaker } = window.session;
				const args = { ...spec, speaker: spec.speaker === 'card' ? speaker : { stock: spec.speaker } };
				if (spec.repeat) {
					const ctl = new AbortController();
					let aborted = false;
					try {
						await cast.render(args, {
							signal: ctl.signal,
							onChunk() {
								ctl.abort();
							},
						});
					} catch (e) {
						if (e.name === 'AbortError') aborted = true;
						else throw e;
					}
					if (!aborted) throw new Error('Interrupted take continued');
				}
				let frames = 0;
				const take = await cast.render(args, {
					onChunk() {
						frames++;
					},
				});
				const { marks, latents, audio, ...stats } = take;
				if (audio.length !== frames * 7680) throw new Error('Streaming frame count');
				const bytes = lib.wav(audio);
				const hash = async (data) =>
					Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (x) =>
						x.toString(16).padStart(2, '0'),
					).join('');
				const fingerprint = (await hash(bytes)) + '/' + (await hash(latents));
				if (!window.original) window.original = { fingerprint, marks };
				if (
					spec.repeat &&
					(window.original.fingerprint !== fingerprint ||
						JSON.stringify(window.original.marks) !== JSON.stringify(marks))
				) {
					throw new Error('Previous take or voice leaked into the repeated result');
				}
				const karaoke = lib.subtitles(marks, 'karaoke');
				const video = document.createElement('video');
				const track = document.createElement('track');
				track.kind = 'subtitles';
				const url = URL.createObjectURL(new Blob([karaoke], { type: 'text/vtt' }));
				const count = await new Promise((resolve, reject) => {
					const timeout = setTimeout(() => reject(new Error('WebVTT parser timed out')), 5000);
					track.onload = () => {
						clearTimeout(timeout);
						resolve(track.track.cues.length);
					};
					track.onerror = () => reject(new Error('Browser rejected WebVTT'));
					track.src = url;
					video.append(track);
					track.track.mode = 'hidden';
				});
				URL.revokeObjectURL(url);
				if (count !== karaoke.split(' --> ').length - 1 || !count) throw new Error('Lost WebVTT cues');
				let wav;
				if (save) {
					const reader = new FileReader();
					wav = await new Promise((resolve, reject) => {
						reader.onerror = () => reject(reader.error);
						reader.onload = () => resolve(reader.result.split(',')[1]);
						reader.readAsDataURL(new Blob([bytes]));
					});
				}
				return {
					marks,
					stats,
					wav,
					karaoke,
					vtt: lib.subtitles(marks),
					srt: lib.subtitles(marks, 'srt'),
					fingerprint,
					count,
				};
			},
			{ spec, save: Boolean(output) },
		);
		const words = spec.text
			.replace(/<p:(200|500|900)>/g, ' ')
			.trim()
			.split(/\s+/);
		assert.deepEqual(
			res.marks.map((m) => m.word),
			words,
		);
		let end = 0;
		for (const m of res.marks) {
			assert.ok(m.start >= end && m.end > m.start && m.end <= res.stats.seconds + 0.001);
			end = m.end;
		}
		const details = {
			...spec,
			style: spec.tone ?? 'normal',
			voice: spec.speaker === 'card' ? boot.card : spec.speaker,
			prompt: { words },
			duration: res.stats.seconds,
			stats: res.stats,
			fingerprint: res.fingerprint,
			cues: res.count,
		};
		meta[name] = details;
		console.log('pass', name, JSON.stringify(details));
		if (output) {
			const write = (suffix, data) => writeFile(resolve(output, name + suffix), data);
			await Promise.all([
				write('.wav', Buffer.from(res.wav, 'base64')),
				write('.words.json', JSON.stringify(res.marks, null, 2)),
				write('.vtt', res.vtt),
				write('.karaoke.vtt', res.karaoke),
				write('.srt', res.srt),
				writeFile(resolve(output, 'meta.json'), JSON.stringify(meta, null, 2)),
			]);
		}
	}
	await page.evaluate(() => window.session.cast.destroy());
	assert.deepEqual(failures, []);
	console.log(
		'PASS',
		Object.keys(meta).length,
		'real browser takes',
		((Date.now() - start) / 1000).toFixed(2),
		'seconds',
	);
} finally {
	await browser.close();
}
