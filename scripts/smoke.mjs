// Use an isolated offline browser context. All samples are synthetic.
// CARAMEL_WEIGHTS and CARAMEL_ENCODER opt in to the real WebGPU tests.
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { decodeCard, wav, encodeCard } from '../src/card.ts';
import { decodeTake, encodeTake } from '../src/take.ts';
import { readSheet } from '../src/sheet.ts';

const file = (path) => fileURLToPath(new URL('../' + path, import.meta.url));
const weights = process.env.CARAMEL_WEIGHTS,
	encoder = process.env.CARAMEL_ENCODER;
const browser = await chromium.launch({
	channel: process.env.CAST_BROWSER || 'chrome',
	headless: true,
	args: [
		'--enable-gpu',
		// Keep the real media clock and decoder, independent of host audio
		// hardware. An unavailable device can stall even muted headless tabs.
		'--disable-audio-output',
		'--no-first-run',
		'--disable-background-networking',
		'--use-fake-ui-for-media-stream',
		'--use-fake-device-for-media-stream',
		'--use-file-for-fake-audio-capture=' + file('public/demos/emil.wav'),
	],
});
const temp = await mkdtemp(join(tmpdir(), 'cast-test-'));
const context = await browser.newContext({
	viewport: { width: 1280, height: 820 },
	offline: true,
	acceptDownloads: true,
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
const byId = (key) => page.locator('#' + key);
const click = (key) => byId(key).click();
const view = (key) => byId(key).waitFor({ state: 'visible' });
const closed = async (key) => {
	await page.waitForFunction(
		(key) => {
			const dialog = document.getElementById(key);
			return !dialog.open || dialog.querySelector('.error:not([hidden])');
		},
		key,
		{ timeout: 90000 },
	);
	const error = await byId(key).locator('.error:not([hidden])').allTextContents();
	assert.equal(error.join(''), '');
};
const waitVoice = (name) =>
	page.waitForFunction((name) => document.getElementById('voice-name').textContent === name, name);
const issues = [];
page.on('pageerror', (e) => issues.push(e.message));
page.on('console', (m) => {
	if (m.type() === 'error') issues.push(m.text().slice(0, 180));
});
context.on('request', (r) => {
	if (/^https?:/.test(r.url())) issues.push('Unexpected network request');
});
page.on('dialog', (d) => d.accept());
async function download(id) {
	const [item] = await Promise.all([page.waitForEvent('download'), click(id)]);
	return new Uint8Array(await readFile(await item.path()));
}
async function menu(id) {
	await click('more');
	return download(id);
}
async function exportEditable() {
	await click('more');
	await click('save-editable');
	await view('editable-modal');
	assert.ok(await byId('export-editable').isDisabled());
	assert.ok(await byId('export-reading').isDisabled());
	assert.equal(await byId('editable-rights').isChecked(), false);
	await byId('editable-rights').check();
	return download('export-editable');
}
async function loaded() {
	await byId('loading').waitFor({ state: 'detached' });
	await page.evaluate(() => document.fonts.ready);
}
async function size(width, height) {
	await page.setViewportSize({ width, height });
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
	const dims = await page.evaluate(() => ({
		width: document.documentElement.scrollWidth,
		clipped: [...document.querySelectorAll('.panel,.cover,.bottom,button.btn,.actions')]
			.filter((e) => e.scrollWidth > e.clientWidth + 1)
			.map((e) => e.id || e.className),
	}));
	assert.equal(dims.width, width);
	assert.deepEqual(dims.clipped, []);
}

try {
	await page.goto(pathToFileURL(file('dist/index.html')).href);
	await loaded();
	assert.equal(await page.locator('.cover').count(), 4);
	for (const width of [320, 360, 390, 430, 768, 840, 1024, 1440]) await size(width, 850);
	await click('reference');
	await byId('tone').selectOption('thinking');
	for (const width of [320, 370, 390, 407, 420, 826, 900, 1280]) await size(width, 844);
	await byId('tone').selectOption('normal');
	await click('take');
	console.log('Example and original views fit 320–1440 px.');
	await byId('seek').focus();
	await page.keyboard.press('Tab');
	assert.equal(
		await page.evaluate(() => document.activeElement === document.querySelector('#words .word')),
		true,
	);
	await page.keyboard.press('ArrowRight');
	assert.equal(
		await page.evaluate(() => document.activeElement === document.getElementById('words').children[1]),
		true,
	);
	await page.keyboard.press('Tab');
	assert.equal(await page.evaluate(() => document.activeElement.closest('#words') === null), true);
	await click('help');
	await view('guide');
	await page.keyboard.press('Escape');
	await click('choose-1');
	await waitVoice('Emil');
	await click('play');
	await page.waitForFunction(() => Number(document.getElementById('seek').value) > 10);
	await click('play');
	await byId('seek').fill('500');
	await click('both');
	assert.equal(await byId('reference').getAttribute('aria-pressed'), 'true');
	await page.waitForFunction(
		() => document.getElementById('take').getAttribute('aria-pressed') === 'true',
	);
	await page.waitForFunction(() => document.querySelector('#words .bright'));
	await click('play');
	assert.deepEqual(
		await download('save'),
		new Uint8Array(await readFile(file('public/demos/emil.wav'))),
	);
	assert.match(new TextDecoder().decode(await menu('save-vtt')), /^WEBVTT\n\n1/);
	assert.match(new TextDecoder().decode(await menu('save-srt')), /00:00:/);
	assert.equal(JSON.parse(new TextDecoder().decode(await menu('save-json'))).length, 14);
	const card = await menu('save-card');
	assert.deepEqual(card, new Uint8Array(await readFile(file('public/voices/emil.cast.wav'))));
	console.log('Original → new line, audio, card, word marks, SRT and WebVTT passed.');
	await byId('script').fill('Hello.');
	await click('pause');
	await page.locator('[data-pause="500"]').click();
	assert.equal(await byId('script').inputValue(), 'Hello.<p:500>');
	await click('settings');
	await byId('direction').fill('A quiet voice');
	await click('apply-settings');
	assert.equal(await byId('tone-label').textContent(), 'Custom');
	await byId('tone').selectOption('serious');
	assert.equal(await byId('tone-label').textContent(), 'Serious');
	await click('script-pdf');
	const sheet = await readSheet(await download('export-pdf'));
	assert.deepEqual(sheet, { text: 'Hello.<p:500>', bytes: card });
	await byId('card-file').setInputFiles(file('lab/pdf/ada-script.pdf'));
	await view('replace-modal');
	await click('keep-draft');
	assert.equal(await byId('script').inputValue(), 'Hello.<p:500>');
	assert.equal(await byId('voice-name').textContent(), 'Emil');
	await byId('card-file').setInputFiles(file('lab/pdf/ada-script.pdf'));
	await view('replace-modal');
	await click('replace-draft');
	await waitVoice('Ada');
	assert.equal(await byId('tone-label').textContent(), 'Serious');
	await byId('tone').selectOption('normal');
	await click('take');
	await view('stale');
	assert.equal(await byId('take').textContent(), 'Example');
	for (const width of [320, 390, 860, 1280]) await size(width, 850);
	await click('dismiss');
	assert.equal(
		await byId('script').inputValue(),
		'I left the blue envelope on the kitchen table.\n<p:500> You know what to do.',
	);
	const damaged = card.slice();
	damaged[45] ^= 1;
	await byId('card-file').setInputFiles({
		name: 'damaged.cast.wav',
		mimeType: 'audio/wav',
		buffer: Buffer.from(damaged),
	});
	await page.waitForFunction(() =>
		document.getElementById('message').textContent.includes('changed after export'),
	);
	assert.equal(await byId('voice-name').textContent(), 'Ada');

	const gpuApi = await page.evaluate(
		async () => !!(await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })),
	);
	if (weights || encoder) assert.ok(gpuApi, 'WebGPU is required for the requested inference fixtures');
	if (gpuApi) {
		await click('model');
		await page.locator('#model-modal details summary').click();
		await byId('weights').setInputFiles({
			name: 'config.json',
			mimeType: 'application/json',
			buffer: Buffer.from('{}'),
		});
		await page.locator('#model-modal .error:not([hidden])').waitFor();
		await page.keyboard.press('Escape');
		console.log('Script PDF import/export, bad checksum and missing local weights handled.');
		await click('new');
		await view('creation');
		await byId('recording').setInputFiles(file('public/demos/emil.wav'));
		await view('clip');
		await byId('name').fill('Studio');
		assert.ok(await byId('create').isDisabled());
		await byId('rights').check();
		assert.ok(await byId('create').isEnabled());
		await click('replace');
		assert.equal(await byId('rights').isChecked(), false);
		if (process.env.CAST_TEST_MIC === '1') {
			await click('record');
			await page.waitForFunction(() =>
				/Stop · (?:2\.[3-9]|[3-9]\.)/.test(document.getElementById('record').textContent),
			);
			await click('record');
			await view('clip');
			console.log('Synthetic microphone input passed.');
		}
		if (encoder) {
			await byId('recording').setInputFiles(file('public/voices/ada.cast.wav'));
			await view('clip');
			assert.ok(await byId('create').isDisabled());
			await byId('rights').check();
			await byId('local-encoder').setInputFiles(resolve(encoder));
			await click('create');
			await closed('new-modal');
			await waitVoice('Studio');
			const cast = await download('save');
			assert.equal((await decodeCard(cast.buffer)).name, 'Studio');
			const cardPath = join(temp, 'studio.cast.wav');
			await writeFile(cardPath, cast);
			await click('next');
			await click('previous');
			await page.reload();
			await loaded();
			await byId('card-file').setInputFiles(cardPath);
			await waitVoice('Studio');
			for (const width of [320, 390, 856, 1280]) await size(width, 820);
			console.log('WebGPU encoder → card → reload → import passed.');
		} else await page.keyboard.press('Escape');
	}
	if (weights) {
		const data = (
			await build({
				entryPoints: [file('test/sampler.web.ts')],
				bundle: true,
				write: false,
				format: 'iife',
				globalName: 'shaderTest',
			})
		).outputFiles[0].text;
		const testPage = await context.newPage();
		await testPage.goto(pathToFileURL(file('LICENSE')).href);
		await testPage.addScriptTag({ content: data });
		await testPage.evaluate(() => shaderTest.run());
		await testPage.close();
		await byId('script').fill('I left the blue envelope on the kitchen table.');
		await click('generate');
		await view('model-modal');
		await view('model-select');
		await byId('weights').setInputFiles(
			['config.json', 'tokenizer.json', 'voices.safetensors', 'model.safetensors', 'vocoder.safetensors']
				.map((f) => resolve(weights, f))
				.concat(encoder ? [resolve(encoder)] : []),
		);
		await closed('model-modal');
		const done = async (name) => {
			await byId('busy-preview').waitFor({ state: 'hidden', timeout: 90000 });
			assert.equal(await byId('kind').textContent(), name, await byId('message').textContent());
		};
		await done('Take 01');
		if (encoder) {
			await click('new');
			await view('creation');
			assert.match(
				await byId('encoder-info').textContent(),
				/Using audiovae.safetensors from your device/,
			);
			await page.keyboard.press('Escape');
		}
		const speech = await download('save');
		assert.ok(speech.length > 48000);
		const portable = await decodeTake((await exportEditable()).buffer);
		assert.deepEqual(wav(portable.audio), speech);
		assert.equal(portable.text, await byId('script').inputValue());
		const profile = await menu('cache-export');
		const n = Number(new DataView(profile.buffer).getBigUint64(0, true));
		const header = JSON.parse(new TextDecoder().decode(profile.subarray(8, 8 + n)));
		for (const part of ['bk', 'bv', 'rk', 'rv', 'vec']) assert.ok(header['cast.' + part]);
		await click('generate');
		await view('busy-preview');
		await click('stop');
		await done('Take 01');
		assert.match(await byId('message').textContent(), /stopped/);
		await click('settings');
		await byId('steps').selectOption('fast');
		await byId('listen-live').check();
		await click('apply-settings');
		await click('generate');
		await view('busy-preview');
		await done('Take 02');
		await click('history');
		await page.locator('#takes button').nth(1).click();
		await done('Take 01');
		assert.deepEqual(await download('save'), speech);
		await click('model');
		await click('unload');
		await page.waitForFunction(
			() => document.getElementById('model-state').textContent === 'Load model',
		);
		console.log('WGSL, standard, profile export, cancellation, fast, take history and unload passed.');
	}
	// A fresh tab can edit, play and export a take without a GPU or loaded weights.
	await page.reload();
	await loaded();
	const fixture = new Uint8Array(await readFile(file('docs/saturn.take.wav')));
	const captain = await decodeTake(fixture.buffer);
	const playFile = async (bytes) =>
		byId('card-file').setInputFiles({
			name: 'renamed.wav',
			mimeType: 'audio/wav',
			buffer: Buffer.from(bytes),
		});
	await byId('script').fill('Keep this draft.');
	await playFile(fixture);
	await view('replace-modal');
	await click('keep-draft');
	assert.equal(await byId('script').inputValue(), 'Keep this draft.');
	assert.equal(await byId('voice-name').textContent(), 'Ada');
	await playFile(fixture);
	await view('replace-modal');
	await click('replace-draft');
	await waitVoice('Captain');
	assert.equal(await byId('script').inputValue(), captain.text);
	assert.equal(await byId('kind').textContent(), 'Imported 01');
	assert.deepEqual(await download('save'), wav(captain.audio));
	assert.deepEqual(await menu('save-card'), await encodeCard(captain.card));
	assert.deepEqual(JSON.parse(new TextDecoder().decode(await menu('save-json'))), captain.marks);
	await byId('script').fill('Do not include this private draft.');
	await byId('tone').selectOption('serious');
	await click('more');
	await click('save-editable');
	await view('editable-modal');
	assert.equal(await byId('editable-text').textContent(), captain.text);
	await byId('editable-rights').check();
	for (const width of [320, 390, 860, 1280]) await size(width, 740);
	await page.keyboard.press('Escape');
	assert.deepEqual(await exportEditable(), fixture);
	const different = await encodeTake(
		{ ...captain, tone: 'excited', direction: 'Slowly', steps: 7, seed: 42 },
		{ permission: true },
	);
	await playFile(different);
	await view('replace-modal');
	await click('replace-draft');
	await page.waitForFunction(() => document.getElementById('kind').textContent === 'Imported 02');
	assert.equal(await byId('tone-label').textContent(), 'Custom');
	await click('settings');
	for (const [id, value] of [
		['direction', 'Slowly'],
		['steps', '7'],
		['seed', '42'],
	])
		assert.equal(await byId(id).inputValue(), value);
	await click('apply-settings');
	const changed = fixture.slice();
	changed[851] ^= 2;
	await playFile(changed);
	await page.waitForFunction(() =>
		document.getElementById('notice-text').textContent.includes('changed after export'),
	);
	assert.equal(await byId('kind').textContent(), 'Imported 02');
	await playFile(fixture);
	await page.waitForFunction(() => document.getElementById('kind').textContent === 'Imported 01');
	assert.equal(await page.locator('#takes button').count(), 2);
	assert.equal(await byId('tone-label').textContent(), 'Natural');
	assert.equal(await byId('model-state').textContent(), 'Load model');
	console.log('Editable WAV, settings, permission reset, draft protection and plain export passed.');
	// No model download is required to make a playable reading and reopen its edits.
	await click('script-pdf');
	await view('include-take');
	await click('include-take');
	await view('editable-modal');
	assert(await byId('export-reading').isDisabled());
	await byId('editable-rights').check();
	const pdfReading = await download('export-reading');
	assert.deepEqual(pdfReading, new Uint8Array(await readFile(file('docs/saturn.pdf'))));
	const revised = await PDFDocument.load(pdfReading);
	const newLine = 'Next stop, the Moon.';
	revised.getForm().getTextField('cast_script').setText(newLine);
	await page.reload();
	await loaded();
	await byId('card-file').setInputFiles({
		name: 'captain.take.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from(await revised.save()),
	});
	await waitVoice('Captain');
	assert.equal(await byId('script').inputValue(), newLine);
	assert.equal(await byId('kind').textContent(), 'Imported 01');
	assert(await byId('stale').isVisible());
	assert.deepEqual(await download('save'), wav(captain.audio));
	assert.deepEqual(await exportEditable(), fixture);
	await click('script-pdf');
	assert(await byId('include-take').isHidden());
	const draft = await readSheet(await download('export-pdf'));
	assert.equal(draft.text, newLine);
	assert.deepEqual(draft.bytes, await encodeCard(captain.card));
	assert.equal(await byId('model-state').textContent(), 'Load model');
	console.log('Caramel-2 PDF take, single WAV, separate edits and permission reset passed.');
	const limited = await context.newPage();
	await limited.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
	await limited.goto(page.url());
	await limited.locator('#loading').waitFor({ state: 'detached' });
	for (const [button, hidden] of [
		['model', 'model-select'],
		['new', 'creation'],
	]) {
		await limited.locator('#' + button).click();
		assert.equal(await limited.locator('#' + hidden).isVisible(), false);
		await limited.locator('dialog[open] .error').waitFor({ state: 'visible' });
		assert.match(await limited.locator('dialog[open] .error').innerText(), /WebGPU is unavailable/);
		await limited.keyboard.press('Escape');
	}
	// Reproduce a disconnected output that still claims to be playing.
	// The normal playback assertions above run with an advancing media clock.
	await limited.evaluate(() => {
		const element = HTMLMediaElement.prototype;
		const native = Object.getOwnPropertyDescriptor(element, 'currentTime');
		Object.defineProperty(element, 'currentTime', { ...native, get: () => 0.021333 });
	});
	await limited.locator('#reference').click();
	await limited.locator('#play').click();
	await limited.waitForFunction(
		() =>
			document.getElementById('notice-text').textContent.startsWith('Playback stalled') &&
			document.getElementById('play').getAttribute('aria-label') === 'Play preview',
	);
	assert.equal(await limited.locator('#save').isEnabled(), true);
	await limited.close();
	console.log('WebGPU-free fallback and stalled audio output recovery passed.');
	assert.deepEqual(issues, []);
	console.log('No HTTP requests or uncaught page errors.');
} catch (e) {
	console.error((await page.locator('body').innerText()).slice(-780), issues);
	throw e;
} finally {
	await browser.close();
	await rm(temp, { recursive: true, force: true });
}
