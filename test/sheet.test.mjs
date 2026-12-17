import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFDict } from 'pdf-lib';
import { readSheet, writeSheet } from '../src/sheet.ts';

const voice = new Uint8Array(readFileSync(new URL('../public/voices/ada.cast.wav', import.meta.url)));
const sample = new Uint8Array(readFileSync(new URL('../lab/pdf/ada-script.pdf', import.meta.url)));

test('reads the script and exact WAV attachment from the independent Python writer', async () => {
	const { bytes, text } = await readSheet(sample);
	assert.deepEqual(bytes, voice);
	assert.equal(text, 'I left the blue envelope on the kitchen table.\n<p:500> You know what to do.');
});

test('data-only PDF with one editable field preserves the card through edits', async () => {
	const draft = "Don't panic. <p:900> The café closes at six.\nWe can still make it.";
	const bytes = await writeSheet({ bytes: voice, text: draft });
	const pdf = await PDFDocument.load(bytes);
	const form = pdf.getForm();
	assert.equal(form.getFields().length, 1);
	assert.equal(form.getTextField('cast_script').getText(), draft);
	assert.equal(pdf.catalog.has(PDFName.of('OpenAction')), false);
	assert.equal(pdf.catalog.lookup(PDFName.of('Names'), PDFDict).has(PDFName.of('JavaScript')), false);
	assert.deepEqual(await readSheet(bytes), { text: draft, bytes: voice });
	const edit = 'No, it closes at five.';
	form.getTextField('cast_script').setText(edit);
	const changed = new Uint8Array(await pdf.save());
	assert.deepEqual(await readSheet(changed), { text: edit, bytes: voice });
});

test('rejects invalid, unspeakable or oversized sheets and corrupted attachments', async () => {
	await assert.rejects(readSheet(new Uint8Array([0, 1, 2])));
	await assert.rejects(readSheet(new Uint8Array(2500001)));
	await assert.rejects(writeSheet({ bytes: voice, text: 'a'.repeat(601) }));
	await assert.rejects(writeSheet({ bytes: voice, text: '🙂' }), /Latin font/);
	const broken = Buffer.from(sample);
	const start = broken.indexOf(voice);
	assert.ok(start > 0);
	broken[start + 60] ^= 1;
	await assert.rejects(readSheet(broken), /changed/);
});

test('saved forms can relink only to the exact original card digest', async () => {
	const sheet = await writeSheet({ bytes: voice, text: 'One more take.' });
	for (const original of [sheet, sample]) {
		const pdf = await PDFDocument.load(original);
		const field = pdf.getForm().getTextField('cast_script');
		field.setText('Edited in a PDF reader.');
		pdf.catalog.delete(PDFName.of('Names'));
		const edited = await pdf.save();
		assert.deepEqual(await readSheet(edited), {
			text: 'Edited in a PDF reader.',
			id: Buffer.from(voice.slice(-32)).toString('hex'),
		});
		pdf.setSubject('No card digest');
		await assert.rejects(readSheet(await pdf.save()));
	}
	const changed = await PDFDocument.load(sheet);
	changed.setSubject('Caramel Cast C2V1 ' + 'a'.repeat(64));
	await assert.rejects(readSheet(await changed.save()), /does not match/);
});

const takeFile = new Uint8Array(readFileSync(new URL('../docs/saturn.take.wav', import.meta.url)));
const takePDF = new Uint8Array(readFileSync(new URL('../docs/saturn.pdf', import.meta.url)));
const script = "If you look to your left, you'll see the rings of Saturn.";

test('one editable WAV serves as both PDF sound and the source for a fresh take', async () => {
	const sheet = await writeSheet({ bytes: takeFile, text: script });
	assert.deepEqual(sheet, takePDF, 'the published example must match the writer');
	assert.deepEqual(await readSheet(sheet), { text: script, bytes: takeFile });
	const doc = await PDFDocument.load(sheet);
	const key = PDFName.of;
	assert(!doc.catalog.has(key('OpenAction')));
	const names = doc.catalog.lookup(key('Names'));
	assert(!names.has(key('JavaScript')));
	const files = names.lookup(key('EmbeddedFiles')).lookup(key('Names'));
	assert.equal(files.size(), 2);
	const annotations = doc
		.getPage(0)
		.node.Annots()
		.asArray()
		.map((x) => doc.context.lookup(x));
	const player = annotations.find((n) => n.get(key('Subtype'))?.toString() === '/Screen');
	const action = player.lookup(key('A'));
	assert.equal(action.lookup(key('S')).toString(), '/Rendition');
	const clip = action.lookup(key('R')).lookup(key('C'));
	assert.equal(clip.get(key('D')).toString(), files.get(1).toString());
	assert.equal(clip.get(key('CT')).decodeText(), 'audio/wav');
	assert.deepEqual(
		new Uint8Array(clip.lookup(key('D')).lookup(key('EF')).lookup(key('F')).getContents()),
		takeFile,
	);
	const revised = 'Next stop, the Moon.';
	doc.getForm().getTextField('cast_script').setText(revised);
	assert.deepEqual(await readSheet(await doc.save()), { text: revised, bytes: takeFile });
	await assert.rejects(writeSheet({ text: revised, bytes: takeFile }), /different script/);
});

test('playable sheets verify the take and voice, and can re-link a stripped card', async () => {
	const changed = Buffer.from(takePDF);
	const start = changed.indexOf(takeFile);
	assert(start > 0);
	changed[start + 315] ^= 1;
	await assert.rejects(readSheet(new Uint8Array(changed)), /changed/);
	const doc = await PDFDocument.load(takePDF);
	const meta = doc.getSubject().split(' ');
	assert.equal(meta.length, 5);
	for (const index of [3, 4]) {
		const invalid = meta.slice();
		invalid[index] = '9'.repeat(64);
		doc.setSubject(invalid.join(' '));
		await assert.rejects(readSheet(await doc.save()), /does not match/);
	}
	doc.setSubject(meta.join(' '));
	doc.catalog.delete(PDFName.of('Names'));
	const recover = await readSheet(await doc.save());
	assert.deepEqual(recover, { text: script, id: meta[4] });
	const card = readFileSync(new URL('../docs/captain.cast.wav', import.meta.url));
	assert.equal(recover.id, card.subarray(-32).toString('hex'));
});
