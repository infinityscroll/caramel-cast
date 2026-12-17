// One editable field and one uncompressed WAV. A playable sheet uses that
// same WAV for a standard media annotation. Cast never executes PDF actions.
import {
	PDFDocument,
	PDFArray,
	PDFDict,
	PDFName,
	PDFRawStream,
	PDFString,
	PDFHexString,
	StandardFonts,
	rgb,
	type PDFFont,
} from 'pdf-lib';
import { fileDigest, decodeCard, encodeCard, MAX_CARD_BYTES, RATE } from './card.ts';
import { decodeTake, looksLikeTake, MAX_TAKE_BYTES } from './take.ts';

const key = PDFName.of;
export const MAX_SHEET_BYTES = MAX_TAKE_BYTES + 500_000;
export type ScriptSheet = { bytes: Uint8Array<ArrayBuffer>; text: string };
export type SavedScript = ScriptSheet | { id: string; text: string };
const subject = 'Caramel Cast C2V1 ';
const takeSubject = 'Caramel Cast C2T1 ';
const digest = /^[0-9a-f]{64}$/;
function checkText(text: string) {
	if (text.length > 600 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text))
		throw new Error('A script PDF accepts up to 600 characters of plain text.');
}

export async function readSheet(data: Uint8Array<ArrayBuffer>): Promise<SavedScript> {
	const invalid =
		'Choose a Cast PDF with one editable script and a voice card or saved take. Printing can remove them.';
	if (data.byteLength > MAX_SHEET_BYTES || String.fromCharCode(...data.subarray(0, 5)) !== '%PDF-')
		throw new Error(invalid);
	let text: string,
		bytes: Uint8Array<ArrayBuffer> | undefined,
		id: string | undefined,
		takeId: string | undefined;
	try {
		const pdf = await PDFDocument.load(data, { updateMetadata: false });
		const form = pdf.getForm();
		if (form.getFields().length !== 1) throw new Error();
		const field = form.getTextField('cast_script');
		const meta = pdf.getSubject();
		if (meta?.startsWith(subject)) {
			id = meta.slice(subject.length);
			if (!digest.test(id)) throw new Error();
		} else if (meta?.startsWith(takeSubject)) {
			const ids = meta.slice(takeSubject.length).split(' ');
			if (ids.length !== 2 || !ids.every((value) => digest.test(value))) throw new Error();
			[takeId, id] = ids;
		}
		text = (field.getText() ?? '').replace(/\r\n?/g, '\n');
		// Apple PDFKit can drop the whole attachment tree when saving
		// a filled form. A matching card must already exist in Cast in that case.
		const registry = pdf.catalog.lookupMaybe(key('Names'), PDFDict);
		if (registry?.has(key('EmbeddedFiles'))) {
			const tree = registry.lookup(key('EmbeddedFiles'), PDFDict);
			const names = tree.lookup(key('Names'), PDFArray);
			if (names.size() !== 2) throw new Error();
			const spec = names.lookup(1, PDFDict);
			const stream = spec.lookup(key('EF'), PDFDict).lookup(key('F'));
			if (!(stream instanceof PDFRawStream)) throw new Error();
			// Both Cast writers attach the original bytes, without a compression
			// filter. Reject arbitrary embedded archive data rather than inflating it.
			const limit = takeId ? MAX_TAKE_BYTES : MAX_CARD_BYTES;
			if (stream.dict.has(key('Filter')) || stream.getContentsSize() > limit) throw new Error();
			bytes = new Uint8Array(stream.getContents());
		}
	} catch {
		throw new Error(invalid);
	}
	checkText(text);
	if (!bytes) {
		if (id) return { text, id };
		throw new Error(invalid);
	}
	if (takeId) {
		const take = await decodeTake(bytes.buffer);
		if (takeId !== fileDigest(bytes) || id !== fileDigest(await encodeCard(take.card)))
			throw new Error('The saved take does not match this PDF. Use the original file.');
		return { bytes, text };
	}
	await decodeCard(bytes.buffer);
	if (id && id !== fileDigest(bytes))
		throw new Error('The attached voice does not match the script PDF. Use the original sheet.');
	return { bytes, text };
}

const ink = rgb(0.125, 0.125, 0.117),
	gray = rgb(0.33, 0.33, 0.31),
	orange = rgb(0.94, 0.31, 0.1);
const accent = rgb(0.68, 0.19, 0.035),
	line = rgb(0.84, 0.84, 0.81);

function shortName(font: PDFFont, name: string) {
	try {
		const letters = [...name];
		while (letters.length && font.widthOfTextAtSize(letters.join('') + '...', 46) > 500) letters.pop();
		return letters.length === [...name].length ? name : letters.join('') + '...';
	} catch {
		return 'Voice card';
	}
}
export async function writeSheet({ bytes, text }: ScriptSheet) {
	checkText(text);
	const take = looksLikeTake(bytes.buffer) ? await decodeTake(bytes.buffer) : undefined;
	const card = take?.card ?? (await decodeCard(bytes.buffer));
	if (take && text.trim() !== take.text.trim())
		throw new Error('The selected reading has a different script. Restore its text or make a new take.');
	const pdf = await PDFDocument.create({ updateMetadata: false });
	pdf.setTitle('Caramel Cast / ' + card.name);
	pdf.setSubject(
		take
			? takeSubject + fileDigest(bytes) + ' ' + fileDigest(await encodeCard(card))
			: subject + fileDigest(bytes),
	);
	pdf.setProducer('Caramel Cast');
	pdf.setCreator('Caramel Cast');
	const page = pdf.addPage([612, 792]);
	const [body, bold, title, mono] = await Promise.all(
		[
			StandardFonts.Helvetica,
			StandardFonts.HelveticaBold,
			StandardFonts.TimesRoman,
			StandardFonts.Courier,
		].map((font) => pdf.embedFont(font)),
	);
	const draw = (s: string, x: number, y: number, size: number, font = body, color = ink) =>
		page.drawText(s, { x, y, size, font, color });
	const rule = (y: number) =>
		page.drawLine({ start: { x: 43, y }, end: { x: 569, y }, color: line, thickness: 0.8 });
	const bar = (x: number, y: number, h: number, t: number) =>
		page.drawLine({ start: { x, y: y - h }, end: { x, y: y + h }, color: orange, thickness: t });
	[3, 6, 9, 5, 2].forEach((v, i) => bar(44 + 4 * i, 741, v, 2.6));
	draw('Caramel Cast', 68, 736, 16, bold);
	draw(take ? 'SAVED READING' : 'VOICE & SCRIPT', 487, 738, 10, bold, accent);
	rule(715);
	draw(shortName(title, card.name), 42, 652, 46, title);
	const wave = take?.audio ?? card.samples,
		bars = take ? 82 : 174;
	const peaks: number[] = [];
	for (let i = 0; i < bars; i++) {
		let peak = 0;
		const end = Math.floor(((i + 1) * wave.length) / bars);
		for (let j = Math.floor((i * wave.length) / bars); j < end; j++)
			peak = Math.max(peak, Math.abs(wave[j]));
		peaks.push(peak);
	}
	const max = Math.max(0.001, ...peaks);
	peaks.forEach((p, i) =>
		bar(45 + i * ((take ? 246 : 522) / (bars - 1)), 609, Math.max(1, (p / max) ** 0.62 * 23), 1.8),
	);
	draw(take ? 'TAKE' : 'REFERENCE', 43, 563, 10, bold, accent);
	draw(
		(wave.length / RATE).toFixed(2) +
			(take ? ' s    /    48 kHz    /    Caramel-2' : ' seconds    /    48 kHz mono    /    Caramel-2'),
		take ? 84 : 120,
		563,
		11,
		body,
		gray,
	);
	if (take) {
		draw('Play in Firefox or open the attached WAV.', 327, 563, 11, body, gray);
	}
	rule(540);
	draw('Script', 43, 494, 30, title);
	draw('EDITABLE FIELD', 486, 497, 10, bold, accent);
	text = text.replace(/\r\n?/g, '\n').replaceAll('\t', '    ');
	checkText(text);
	try {
		body.encodeText(text.replaceAll('\n', ' '));
	} catch {
		throw new Error(
			'Script PDFs use a Latin font. Remove unsupported symbols or export the voice card alone.',
		);
	}
	const field = pdf.getForm().createTextField('cast_script');
	field.enableMultiline();
	field.setMaxLength(600);
	field.setText(text);
	field.addToPage(page, {
		x: 43,
		y: 284,
		width: 526,
		height: 187,
		textColor: ink,
		backgroundColor: rgb(1, 0.995, 0.98),
		borderColor: line,
		borderWidth: 0.8,
		font: body,
	});
	let size = 16;
	// Allow for wrapped paragraphs and manual line breaks in common readers.
	const lines = (size: number) =>
		text
			.split('\n')
			.reduce((n, r) => n + Math.max(1, Math.ceil(body.widthOfTextAtSize(r, size) / 474)), 0);
	while (size > 10 && lines(size) * size * 1.3 > 174) size--;
	if (lines(size) * size * 1.3 > 174)
		throw new Error('Use fewer line breaks so the script fits on the PDF.');
	field.setFontSize(size);
	field.updateAppearances(body);
	draw('Use <p:500> for a half-second pause. Short English lines work best.', 43, 262, 11, body, gray);
	draw(take ? 'Give this voice a new line' : 'From page to voice', 43, 215, 21, title);
	if (take) draw('Open Caramel Cast  >', 451, 217, 11, bold, accent);
	const instructions = take
		? [
				'Edit the script and save a copy with changes. The WAV keeps the original reading.',
				'Drop the PDF into Caramel Cast to recover the voice, timing and settings.',
				'Choose Generate speech for the revised line. Use a voice you have permission to share.',
			]
		: [
				'Edit the field above. Save a copy with changes. Keep the original file.',
				'Drop the saved PDF into Cast. If your editor removed the voice, import its card first.',
				'Review the line, then choose Generate speech. The speech model runs in Cast.',
			];
	instructions.forEach((s, i) => {
		draw('0' + (i + 1), 43, 186 - 22 * i, 11, bold, accent);
		draw(s, 69, 186 - 22 * i, 11.5);
	});
	rule(117);
	const slug =
		card.name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '') || 'voice';
	const filename = slug + (take ? '.take.wav' : '.cast.wav');
	draw(take ? 'ATTACHED TAKE' : 'ATTACHED CARD', 43, 93, 10, bold, accent);
	draw(filename, 151, 93, 10, mono);
	draw(
		'This file includes a recording and reusable voice data. Only share it with permission.',
		43,
		69,
		11.5,
	);
	draw('Caramel-2 by Cloudy   /   Voice cards by Caramel Cast', 43, 43, 10, body, gray);
	const context = pdf.context;
	const stream = context.stream(bytes, {
		Type: 'EmbeddedFile',
		Subtype: 'audio/wav',
		Params: { Size: bytes.length },
	});
	const embedded = context.register(stream);
	const spec = context.register(
		context.obj({
			Type: 'Filespec',
			F: PDFString.of(filename),
			UF: PDFHexString.fromText(filename),
			Desc: PDFHexString.fromText(take ? 'Caramel Cast editable take' : 'Caramel Cast voice card'),
			EF: { F: embedded },
		}),
	);
	pdf.catalog.set(
		key('Names'),
		context.obj({ EmbeddedFiles: { Names: [PDFString.of(filename), spec] } }),
	);
	if (take) {
		// One Filespec, two readers. Firefox plays the ordinary PCM portion.
		// Cast also verifies and reads the tAKE chunk behind it.
		const screen = context.obj({
			Type: 'Annot',
			Subtype: 'Screen',
			Rect: [324, 580, 569, 638],
			P: page.ref,
			F: 0,
			T: PDFString.of(filename),
			Contents: PDFString.of('Play the saved take'),
		});
		const ref = context.register(screen);
		screen.set(
			key('A'),
			context.obj({
				S: 'Rendition',
				OP: 0,
				AN: ref,
				R: {
					Type: 'Rendition',
					S: 'MR',
					C: {
						Type: 'MediaClip',
						S: 'MCD',
						N: PDFString.of(filename),
						CT: PDFString.of('audio/wav'),
						D: spec,
					},
				},
			}),
		);
		page.node.addAnnot(ref);
		page.node.addAnnot(
			context.register(
				context.obj({
					Type: 'Annot',
					Subtype: 'Link',
					Rect: [448, 212, 571, 232],
					Border: [0, 0, 0],
					A: { S: 'URI', URI: PDFString.of('https://infinityscroll.github.io/caramel-cast/') },
				}),
			),
		);
	}
	return new Uint8Array(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
}
