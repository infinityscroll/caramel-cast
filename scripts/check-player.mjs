// The PDF emits raw PCM16. Verify seeking and a byte-for-byte WAV round trip
// from a real Firefox render. No network, browser plugins or PDF scripts here.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';

const url = (name) => new URL('../lab/pdf/' + name, import.meta.url);
const wav = await readFile(url('measured.wav'));
const channel = process.env.CAST_BROWSER || 'chrome';
const browser =
	channel === 'firefox'
		? await firefox.launch()
		: channel === 'webkit'
			? await webkit.launch()
			: await chromium.launch({ channel, args: ['--disable-audio-output'] });
try {
	const page = await browser.newPage({ offline: true, viewport: { width: 850, height: 820 } });
	const errors = [];
	page.on('pageerror', (e) => errors.push(e.message));
	page.on('request', (r) => {
		if (/^https?:/.test(r.url())) errors.push(r.url());
	});
	await page.goto(url('player.html').href);
	const play = page.locator('#play'),
		box = page.locator('#payload'),
		seek = page.locator('#seek');
	await box.fill('not a complete payload');
	assert.ok((await play.isDisabled()) && (await seek.isDisabled()));
	assert.ok(await page.locator('#download').isHidden());
	const payload = wav.subarray(44).toString('base64');
	await box.fill(payload);
	await page.waitForSelector('#seek:enabled', { state: 'attached' });
	await box.fill('');
	// The viewer may wrap a copied field into thousands of short lines.
	// Generate an isolated DOM event without reading the system clipboard.
	await box.evaluate(
		(el, text) => {
			const event = new Event('paste', { cancelable: true });
			Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
			el.dispatchEvent(event);
		},
		payload.replace(/.{80}/g, '$&\r\n'),
	);
	assert.equal((await box.inputValue()).length, payload.length);
	await page.waitForSelector('#seek:enabled', { state: 'attached' });
	assert.equal(Number(await seek.getAttribute('max')), 2.91);
	await seek.focus();
	await seek.press('ArrowRight');
	assert.equal(Number(await seek.inputValue()), 0.01);
	await seek.press('Home');
	await play.click();
	await page.waitForFunction(() => document.getElementById('audio').currentTime > 0.02);
	await play.click();
	assert.ok(await page.locator('audio').evaluate((el) => el.paused));
	await seek.fill('1.50');
	assert.ok(Math.abs((await page.locator('audio').evaluate((el) => el.currentTime)) - 1.5) < 0.02);
	const [item] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
	assert.deepEqual(await readFile(await item.path()), wav);
	await page.setViewportSize({ width: 320, height: 766 });
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320));
	await box.fill('');
	assert.ok((await play.isDisabled()) && (await seek.isDisabled()));
	assert.equal(await page.locator('#elapsed').textContent(), '');
	assert.deepEqual(errors, []);
	console.log('Offline player passed. Keyboard, playback, seek, narrow layout and exact WAV.');
} finally {
	await browser.close();
}
