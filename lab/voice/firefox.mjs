// SPDX-License-Identifier: Apache-2.0
// Reproduce the result with just Node 24, desktop Firefox, and the PDF.
// This script contains no speech engine and starts no web server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const line = process.argv.slice(2).join(' ').trim() || 'What does a piece of paper sound like?';
assert(
	/^[ -~]{1,140}$/.test(line) && /[A-Za-z0-9]/.test(line),
	'Use a short English line, up to 140 printable ASCII characters.',
);
const firefox =
	process.env.FIREFOX ||
	({
		darwin: '/Applications/Firefox.app/Contents/MacOS/firefox',
		win32: join(process.env.ProgramFiles || 'C:\\Program Files', 'Mozilla Firefox', 'firefox.exe'),
	}[process.platform] ??
		'firefox');
const profile = await mkdtemp(join(tmpdir(), 'cast-firefox-'));
const browser = spawn(
	firefox,
	['--headless', '--new-instance', '--no-remote', '--profile', profile, '--remote-debugging-port', '0'],
	{ stdio: ['ignore', 'pipe', 'pipe'] },
);
const pending = new Map();
let socket,
	seq = 0;
const stopped = once(browser, 'close').catch(() => {});
const timeout = setTimeout(() => {
	console.error('Firefox timed out. Check Firefox version and PDF form support.');
	browser.kill();
}, 60000);
function request(method, params = {}) {
	return new Promise((resolve, reject) => {
		const id = ++seq;
		pending.set(id, { resolve, reject });
		socket.send(JSON.stringify({ id, method, params }));
	});
}
function endpoint() {
	return new Promise((resolve, reject) => {
		browser.once('error', reject);
		browser.once('exit', () => reject(new Error('Firefox quit before opening the document.')));
		for (const stream of [browser.stdout, browser.stderr]) {
			createInterface({ input: stream }).on('line', (message) => {
				const url = /WebDriver BiDi listening on (ws:\/\/(?:127\.0\.0\.1|localhost):\d+)/.exec(message);
				if (url) resolve(url[1] + '/session');
			});
		}
	});
}
async function render() {
	socket = new WebSocket(await endpoint());
	socket.onmessage = (e) => {
		const msg = JSON.parse(e.data),
			job = pending.get(msg.id);
		if (!job) return;
		pending.delete(msg.id);
		if (msg.type === 'error') job.reject(new Error(msg.message));
		else job.resolve(msg.result);
	};
	socket.onclose = () => {
		for (const job of pending.values()) job.reject(new Error('Firefox disconnected.'));
	};
	await once(socket, 'open');
	const session = await request('session.new', { capabilities: { alwaysMatch: {} } });
	console.log('Firefox', session.capabilities.browserVersion);
	const { context } = (await request('browsingContext.getTree')).contexts[0];
	const url = new URL('./Voice.pdf', import.meta.url).href;
	await request('browsingContext.navigate', { context, url, wait: 'complete' });
	async function read(expression) {
		const reply = await request('script.evaluate', {
			target: { context },
			expression,
			awaitPromise: true,
		});
		if (reply.type !== 'success') throw new Error(reply.exceptionDetails.text);
		return reply.result.value;
	}
	const act = (source) =>
		request('input.performActions', { context, actions: [{ id: source.type, ...source }] });
	async function ready(expression) {
		for (let i = 0; i < 150; i++) {
			if (await read(expression)) return;
			await delay(100);
		}
		throw new Error('The built-in PDF viewer did not respond. Check Firefox version and form support.');
	}
	// The page gets real keystrokes and a click. Never evaluate the input text.
	const form = 'document.querySelector(\'.annotationLayer textarea[name="line"]\')';
	const button = 'document.querySelector(".annotationLayer .pushButton")';
	await ready('!!' + form + ' && !!' + button);
	async function click(element) {
		await read(element + '.scrollIntoView({block:"center",behavior:"instant"})');
		await delay(200);
		const rect = JSON.parse(await read('JSON.stringify(' + element + '.getBoundingClientRect())'));
		const x = Math.round(rect.x + rect.width / 2),
			y = Math.round(rect.y + rect.height / 2);
		await act({
			type: 'pointer',
			parameters: { pointerType: 'mouse' },
			actions: [
				{ type: 'pointerMove', x, y, duration: 60 },
				{ type: 'pointerDown', button: 0 },
				{ type: 'pointerUp', button: 0 },
			],
		});
	}
	await click(form);
	const mod = process.platform === 'darwin' ? '\ue03d' : '\ue009';
	const key = (value) => [
		{ type: 'keyDown', value },
		{ type: 'keyUp', value },
	];
	await act({
		type: 'key',
		actions: [{ type: 'keyDown', value: mod }, ...key('a'), { type: 'keyUp', value: mod }],
	});
	await act({ type: 'key', actions: [...line].flatMap(key) });
	assert.equal(await read(form + '.value'), line);
	const field = (name) => 'document.querySelector(\'[name="' + name + '"]\')?.value';
	const initial = await read(field('result'));
	await click(button);
	await ready(field('result') + ' !== ' + JSON.stringify(initial));
	await delay(80);
	const receipt = await read(field('result'));
	console.log(receipt);
	const encoded = await read(field('pcm'));
	assert(encoded, receipt || 'No samples in the PDF form.');
	assert.equal(JSON.parse(await read(field('prompt')))[0], line);
	let hash = 2166136261;
	for (let i = 0; i < encoded.length; i++) hash = Math.imul(hash ^ encoded.charCodeAt(i), 16777619);
	assert(receipt.endsWith('#' + (hash >>> 0).toString(16).padStart(8, '0')));
	const pcm = Buffer.from(encoded, 'base64');
	assert(
		pcm.length > 0 &&
			pcm.length % 2 === 0 &&
			pcm.length <= 19.2 * 24000 * 2 &&
			receipt.includes(pcm.length / 2 + ' samples'),
	);
	// Ask the viewer to serialize its form, without invoking the OS file dialog.
	const saved = await read(
		'PDFViewerApplication.pdfDocument.saveDocument().then(bytes=>bytes.toBase64())',
	);
	const png = (await request('browsingContext.captureScreenshot', { context })).data;
	await request('session.end');
	return { pcm, png, saved };
}
try {
	const { pcm, png, saved } = await render();
	const wave = Buffer.alloc(44);
	wave.write('RIFF');
	wave.writeUInt32LE(36 + pcm.length, 4);
	wave.write('WAVEfmt ', 8);
	wave.writeUInt32LE(16, 16);
	wave.writeUInt16LE(1, 20);
	wave.writeUInt16LE(1, 22);
	wave.writeUInt32LE(24000, 24);
	wave.writeUInt32LE(48000, 28);
	wave.writeUInt16LE(2, 32);
	wave.writeUInt16LE(16, 34);
	wave.write('data', 36);
	wave.writeUInt32LE(pcm.length, 40);
	const wav = Buffer.concat([wave, pcm]);
	const digest = createHash('sha256').update(wav).digest('hex');
	assert(Buffer.from(saved, 'base64').subarray(0, 5).toString() === '%PDF-');
	const out = resolve('build');
	await mkdir(out, { recursive: true });
	const folder = await mkdtemp(join(out, 'firefox-'));
	await writeFile(join(folder, 'Listen.wav'), wav);
	await writeFile(join(folder, 'Filled.pdf'), Buffer.from(saved, 'base64'));
	await writeFile(join(folder, 'Receipt.png'), Buffer.from(png, 'base64'));
	console.log('WAV SHA-256', digest);
	console.log('Saved WAV, filled form and screenshot in', folder);
} finally {
	clearTimeout(timeout);
	socket?.close();
	if (browser.exitCode === null && browser.signalCode === null) browser.kill();
	await stopped;
	await rm(profile, { force: true, recursive: true, maxRetries: 4 });
}
