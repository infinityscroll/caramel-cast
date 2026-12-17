// Exercise interruption and resumable storage with synthetic bytes.
// No public checkpoints, external network traffic, microphone or GPU.
import { chromium, webkit, firefox } from 'playwright';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const channel = process.env.CAST_BROWSER || 'chrome';
const browser =
	channel === 'webkit'
		? await webkit.launch()
		: channel === 'firefox'
			? await firefox.launch()
			: await chromium.launch({ channel });
const http = createServer((_, res) =>
	res
		.writeHead(200, { 'Content-Type': 'text/html' })
		.end('<!doctype html><title>Cast storage test</title>'),
);
try {
	await new Promise((r) => http.listen(0, '127.0.0.1', r));
	const base = 'http://127.0.0.1:' + http.address().port;
	const hash = (b) => createHash('sha256').update(b).digest('hex');
	function fixture(name, size = 1024) {
		const data = Buffer.alloc(size, name.charCodeAt(0));
		return { name, size, hash: hash(data), url: 'https://example.invalid/' + name };
	}
	const manifest = {
		shared: ['config', 'tokenizer', 'voices', 'decoder'].map((name) => fixture(name)),
		models: { q8: fixture('model.safetensors', 9033185) },
		encoder: {
			...fixture('audiovae.safetensors', 140000),
			tail: { ...fixture('audiovae.safetensors', 100000), skip: 40000 },
		},
	};
	const compiled = await build({
		absWorkingDir: root,
		entryPoints: ['src/weights.ts'],
		bundle: true,
		format: 'iife',
		globalName: 'weights',
		write: false,
		plugins: [
			{
				name: 'test-models',
				setup(b) {
					b.onLoad({ filter: /models\.json$/ }, () => ({
						contents: JSON.stringify(manifest),
						loader: 'json',
					}));
				},
			},
		],
	});
	const source = compiled.outputFiles[0].text;
	async function exercise(mode) {
		const { prepareWeights, prepareEncoder, clearWeights, cacheSize, manifest, encoder } = weights;
		const specs = [...manifest('q8'), encoder];
		const requests = [];
		let corrupt = mode === 'corrupt';
		let ignore = false;
		globalThis.fetch = async (url, { headers }) => {
			if (mode === 'reopen') throw Error('Cache hit attempted to download.');
			const f = specs.find((s) => s.url === url);
			if (!f) throw Error('Unexpected URL');
			const start = parseInt(headers.Range?.slice(6) ?? '0', 10);
			requests.push([f.name, start]);
			let pos = ignore ? 0 : start;
			const total = f.size + (f.skip ?? 0);
			const stream = new ReadableStream({
				pull(c) {
					if (pos === total) {
						c.close();
						return;
					}
					const bytes = new Uint8Array(Math.min(total - pos, 128 * 1024)).fill(f.name.charCodeAt(0));
					if (corrupt && f === encoder) bytes[0] ^= 1;
					pos += bytes.length;
					c.enqueue(bytes);
				},
			});
			return new Response(
				stream,
				start && !ignore
					? {
							status: 206,
							headers: { 'Content-Range': 'bytes ' + start + '-' + (total - 1) + '/' + total },
						}
					: { status: 200 },
			);
		};
		const get = async (control = new AbortController(), report = () => {}) =>
			prepareWeights({ format: 'q8' }, report, control.signal);
		const vae = () => prepareEncoder(() => {}, new AbortController().signal);
		if (mode === 'interrupt') {
			await clearWeights();
			const control = new AbortController();
			try {
				await get(control, (p) => {
					if (p.phase === 'download' && p.loaded > 8500000) control.abort();
				});
			} catch (e) {
				if (e.name !== 'AbortError') throw e;
			}
		} else if (mode === 'corrupt') {
			await get();
			let rejected = false;
			try {
				await vae();
			} catch (e) {
				rejected = e.message.includes('failed verification');
			}
			if (!rejected || (await cacheSize('encoder'))) throw Error('Corrupted encoder was retained.');
			corrupt = false;
			ignore = true;
			await vae();
		} else {
			await get();
			await vae();
			await clearWeights();
		}
		return { model: await cacheSize('q8'), encoder: await cacheSize('encoder'), requests };
	}
	for (const [kind, url, worker] of [
		['worker on file', new URL('../LICENSE', import.meta.url).href, true],
		['worker on localhost', base, true],
		['main thread', base, false],
	]) {
		const context = await browser.newContext();
		const unexpected = [];
		context.on('request', (request) => {
			if (/^https?:/.test(request.url()) && !request.url().startsWith(base + '/'))
				unexpected.push(request.url());
		});
		try {
			let resume = 0;
			for (const mode of ['interrupt', 'corrupt', 'reopen']) {
				const page = await context.newPage();
				if (process.env.CAST_VERBOSE) {
					page.on('console', (m) => console.log(kind, mode, m.text().slice(0, 150)));
					console.log('checking', kind, mode);
				}
				try {
					await page.goto(url);
					const code =
						source +
						(worker ? '\n(' : '\nwindow.checkCast=(') +
						exercise.toString() +
						')(' +
						JSON.stringify(mode) +
						')';
					const result = await page.evaluate(
						async ({ code, worker }) => {
							if (!worker) {
								// Load only the locally bundled fixture and test in a blank page.
								const s = document.createElement('script');
								s.textContent = code;
								document.body.append(s);
								return await window.checkCast;
							}
							const blob = new Blob(
								[code + '.then(v=>postMessage({v}),e=>postMessage({error:(e.name+" "+e.message)}));'],
								{ type: 'text/javascript' },
							);
							const url = URL.createObjectURL(blob);
							const w = new Worker(url);
							try {
								return await new Promise((resolve, reject) => {
									w.onerror = (e) => reject(new Error(e.message));
									w.onmessage = (e) =>
										e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.v);
								});
							} finally {
								w.terminate();
								URL.revokeObjectURL(url);
							}
						},
						{ code, worker },
					);
					if (mode === 'interrupt') {
						resume = result.model - 4 * 1024;
						assert.ok(resume > 8388608 && resume < manifest.models.q8.size);
					} else if (mode === 'corrupt') {
						assert.deepEqual(result.requests, [
							['model.safetensors', resume],
							['audiovae.safetensors', 40000],
							['audiovae.safetensors', 40000],
						]);
						assert.equal(result.model, manifest.models.q8.size + 4096);
						assert.equal(result.encoder, 100000);
					} else assert.deepEqual(result, { model: 0, encoder: 0, requests: [] });
				} finally {
					await page.close();
				}
			}
			assert.deepEqual(unexpected, []);
			console.log(
				kind,
				'verified resume at byte',
				resume,
				'checksum rejection, ignored Range, offline reload and clear.',
			);
		} finally {
			await context.close();
		}
	}
} finally {
	http.close();
	await browser.close();
}
