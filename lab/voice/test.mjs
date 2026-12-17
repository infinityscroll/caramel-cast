// SPDX-License-Identifier: Apache-2.0
// Exercise the exact file we distribute. No server, model fetch or audio device.
import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pdfLib from 'pdf-lib';

const { PDFDocument, PDFName } = pdfLib;
const dir = fileURLToPath(new URL('.', import.meta.url));
const artifact = resolve(dir, '../../docs/voice.html');
const html = await readFile(artifact, 'utf8');
const original = await readFile(join(dir, 'Voice.pdf'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const tags = /<script type="application\/octet-stream" id="asset-(\w+)">([a-zA-Z0-9+/=]+)<\/script>/g;
const payloads = (page) =>
	Object.fromEntries(
		[...page.matchAll(tags)].map(([, name, b64]) => [name, gunzipSync(Buffer.from(b64, 'base64'))]),
	);
const payload = payloads(html);
assert.deepEqual(Object.keys(payload), ['pdf', 'renderer', 'parser', 'worker', 'quick', 'writer']);
assert.equal(sha(payload.pdf), sha(original));
assert(original.length < 1_000_000);
assert(!html.includes('speechSynthesis'));
const pinned = await readFile(resolve(dir, '../reader/Pins.h'), 'utf8');
assert(pinned.includes(sha(original)));
function checkFiles(html, payload, fresh) {
	assert.equal(sha(html.replace(tags, '')), sha(fresh.replace(tags, '')));
	const sources = payloads(fresh);
	for (const name of Object.keys(payload)) assert.equal(sha(payload[name]), sha(sources[name]), name);
}
const digitsPath = resolve(dir, '../../docs/digits.html');
const digitsHTML = await readFile(digitsPath, 'utf8');
const digitData = payloads(digitsHTML);
const digitsPDF = await readFile(resolve(dir, '../pdf/digits.pdf'));
assert.equal(sha(digitData.pdf), sha(digitsPDF));
assert(pinned.includes(sha(digitsPDF)));
assert.deepEqual(Object.keys(digitData), ['pdf', 'renderer', 'parser', 'worker', 'quick']);
if (process.argv[2]) checkFiles(html, payload, await readFile(process.argv[2], 'utf8'));
if (process.argv[3]) checkFiles(digitsHTML, digitData, await readFile(process.argv[3], 'utf8'));
const which = process.env.CAST_BROWSER || 'chrome';
const driver = { firefox, webkit }[which] || chromium;
const b = await driver.launch(
	driver === chromium
		? {
				channel: which,
				headless: true,
				args: ['--disable-audio-output', '--disable-background-networking'],
			}
		: { headless: true },
);
const folder = await mkdtemp(join(tmpdir(), 'voice-pdf-'));
try {
	const errors = [],
		external = [];
	const p = await b.newPage({
		offline: true,
		viewport: { width: 1110, height: 820 },
		acceptDownloads: true,
	});
	p.setDefaultTimeout(35000);
	p.on('pageerror', (e) => errors.push(e.message.slice(0, 90)));
	p.on('console', (m) => {
		if (m.type() === 'error') errors.push(m.text().slice(0, 120));
	});
	p.on('request', (r) => {
		if (/^https?:/i.test(r.url())) external.push(r.url().slice(0, 96));
	});
	const by = (id) => p.locator('#' + id);
	const click = (id) => by(id).click();
	const waitFor = async (id, pattern) =>
		p.waitForFunction(
			([id, re]) => new RegExp(re).test(document.getElementById(id).textContent),
			[id, pattern],
		);
	const download = async (btn, name) => {
		const d = p.waitForEvent('download');
		await click(btn);
		const result = await d;
		assert.equal(result.suggestedFilename(), name);
		const path = join(folder, name);
		await result.saveAs(path);
		return readFile(path);
	};
	const speak = async () => {
		await click('speak');
		await p.waitForFunction(() => document.body.dataset.phase !== 'busy');
		assert(await by('saveWav').isEnabled(), await by('feedback').textContent());
	};
	await p.goto(pathToFileURL(artifact).href);
	await by('form').waitFor();
	assert.match(await by('line').inputValue(), /speak for myself/);
	assert(await by('saveWav').isDisabled());
	await click('downloads');
	assert.equal(sha(await download('savePDF', 'Voice.pdf')), sha(original));
	await click('explain');
	await by('help').waitFor();
	await click('close');
	// A real stock Firefox save stores PCM in a form field. The corresponding
	// playable PDF stores it in a WAV. Restore both without a synthesis click.
	const measured = await readFile(resolve(dir, '../../docs/paper.wav'));
	assert.equal(sha(measured), '978ce61fd7d24a6981f2c8be4f3134b5a9c66985c5b86d9626c054e2adc2cbcb');
	for (const sample of ['filled.pdf', '../../docs/paper.pdf']) {
		await by('line').fill('Wait for the saved recording.');
		await by('selectPDF').setInputFiles(resolve(dir, sample));
		await waitFor('feedback', 'Saved audio restored');
		assert.equal(await by('line').inputValue(), 'What does a piece of paper sound like?');
		assert.match(await by('details').textContent(), /47616 samples.*#52bac824/);
		assert.equal(sha(await download('saveWav', 'Voice.wav')), sha(measured));
	}
	// These samples are generated from the actual PDF field, after editing.
	const probe = 'A brave new day.';
	await by('line').fill(probe);
	await speak();
	assert.match(await by('details').textContent(), /28160 samples.*#76cd7e84/);
	if (driver === chromium) {
		await p.waitForFunction(() => +document.getElementById('seek').value > 0.02);
		await waitFor('speak', 'Replay');
		assert.equal(await by('seek').inputValue(), '1');
	}
	const first = await download('saveWav', 'Voice.wav');
	assert.equal(first.length, 44 + 28160 * 2);
	assert.equal(first.readUInt32LE(24), 24000);
	assert.equal(first.readUInt16LE(22), 1);
	assert.equal(first.readUInt16LE(34), 16);
	assert.equal(sha(first), 'fa46ed0346eb2619bef41baae9f9b6847d18ed5f2f0e1636bd2d0a76ae571c9b');
	await click('downloads');
	await click('saveCopy');
	assert(!(await by('includeLink').isChecked()));
	const saved = await download('confirm', 'My-Voice.pdf');
	const doc = await PDFDocument.load(saved);
	const name = PDFName.of,
		page = doc.getPage(0);
	assert.equal(doc.getForm().getTextField('line').getText(), probe);
	const ann = page.node
		.Annots()
		.asArray()
		.map((ref) => doc.context.lookup(ref));
	const screen = ann.find((x) => x.get(name('Subtype'))?.toString() === '/Screen');
	const file = screen.lookup(name('A')).lookup(name('R')).lookup(name('C')).lookup(name('D'));
	assert.equal(file.lookup(name('F')).decodeText(), 'Listen.wav');
	assert.equal(
		ann
			.find((x) => x.get(name('Subtype'))?.toString() === '/Link')
			.lookup(name('A'))
			.lookup(name('URI'))
			.decodeText(),
		'https://infinityscroll.github.io/caramel-cast/voice.html',
	);
	await by('line').fill('A different line.');
	assert(await by('saveWav').isDisabled());
	await by('selectPDF').setInputFiles(join(folder, 'My-Voice.pdf'));
	await waitFor('feedback', 'Saved audio restored');
	assert.equal(await by('line').inputValue(), probe);
	assert.equal(sha(await download('saveWav', 'Voice.wav')), sha(first));
	// Changing a field must invalidate a previously stored recording.
	const changed = 'The fox left seven keys under the red door.';
	doc.getForm().getTextField('line').setText(changed);
	await by('selectPDF').setInputFiles({
		name: 'revised.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from(await doc.save()),
	});
	await waitFor('feedback', 'Saved text restored');
	assert.equal(await by('line').inputValue(), changed);
	assert(await by('saveWav').isDisabled());
	// A string that resembles markup is just text. The saved reader carries no input.
	await by('line').fill('<b>One</b>');
	assert.equal(await by('edit').locator('b').count(), 0);
	await by('line').fill('...');
	await click('speak');
	await waitFor('feedback', 'Enter a short line');
	await by('line').fill(changed);
	await by('pitch').selectOption('-2');
	await by('tempo').selectOption('1.15');
	await click('speak');
	await click('speak');
	await waitFor('feedback', 'Stopped');
	assert(await by('saveWav').isDisabled());
	await speak();
	assert.match(await by('details').textContent(), /54528 samples.*#e0c10cc9/);
	const second = await download('saveWav', 'Voice.wav');
	assert.notEqual(sha(first), sha(second));
	if (driver === chromium) {
		if ((await by('speak').textContent()).trim() !== 'Pause') await click('speak');
		await by('follow').getByText('keys', { exact: true }).click();
		assert(+(await by('seek').inputValue()) > 0.2);
		await click('speak');
		assert.match(await by('speak').textContent(), /Resume/);
		await by('seek').focus();
		await by('seek').press('Home');
		assert.equal(await by('seek').inputValue(), '0');
	}
	await click('downloads');
	await click('saveCopy');
	await by('includeLink').check();
	const linked = await download('confirm', 'My-Voice.pdf');
	const linkedPDF = await PDFDocument.load(linked);
	const link = linkedPDF
		.getPage(0)
		.node.Annots()
		.asArray()
		.map((r) => linkedPDF.context.lookup(r))
		.find((a) => a.get(name('Subtype'))?.toString() === '/Link');
	const uri = new URL(link.lookup(name('A')).lookup(name('URI')).decodeText());
	assert.equal(new URLSearchParams(uri.hash.slice(1)).get('line'), changed);
	await click('downloads');
	const standalone = await download('saveApp', 'Voice.html');
	assert(!standalone.includes(changed));
	await p.goto(pathToFileURL(join(folder, 'Voice.html')).href + uri.hash);
	await by('form').waitFor();
	assert.equal(await by('line').inputValue(), changed);
	assert.equal(await by('pitch').inputValue(), '-2');
	for (const width of [320, 390, 640, 768, 1440]) {
		await p.setViewportSize({ width, height: 800 });
		assert(
			await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
			'overflow at ' + width,
		);
	}
	await by('line').focus();
	await by('line').press('Control+Enter');
	await p.waitForFunction(() => !document.getElementById('saveWav').disabled);
	assert.equal(sha(await download('saveWav', 'Voice.wav')), sha(second));
	// Exercise the unchanged Caramel-2 form and compare with a recording
	// independently extracted from a stock Firefox run of the original.
	await p.goto(pathToFileURL(digitsPath).href);
	await by('form').waitFor();
	assert.equal(await by('line').inputValue(), '2048');
	await by('line').fill('314159');
	await speak();
	const pi = await download('saveWav', 'Digits.wav');
	assert.equal(pi.readUInt32LE(24), 48000);
	assert.equal(sha(pi), sha(await readFile(resolve(dir, '../pdf/pi.wav'))));
	await by('line').fill('007');
	await speak();
	assert.match(await by('details').textContent(), /0 0 7.*86400 samples/);
	await by('line').fill('1234567');
	await click('speak');
	await waitFor('feedback', 'one to six digits');
	assert(await by('saveWav').isDisabled());
	await click('downloads');
	assert.equal(sha(await download('savePDF', 'Digits.pdf')), sha(digitsPDF));
	assert.deepEqual(errors, []);
	assert.deepEqual(external, []);
	console.log(
		which,
		b.version(),
		'offline Voice and Digits, saved recording, edited copy, mobile layout and downloads passed',
	);
} finally {
	await b.close();
	await rm(folder, { recursive: true, force: true });
}
