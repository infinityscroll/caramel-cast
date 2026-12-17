// SPDX-License-Identifier: Apache-2.0
// Exports are always based on the bundled page. Imported fields are inert data.
function applyLink() {
	if (!location.hash.startsWith('#line=') || location.hash.length > 3000) return;
	const p = new URLSearchParams(location.hash.slice(1));
	try {
		setInput(p.get('line'), p.get('tempo') || '1', p.get('pitch') || '0');
		report('Opened a shared line. Press Speak to hear it.');
	} catch {
		report('The shared line was invalid. Try writing your own.', 'error');
	}
}
function dataStamp(text, tempo, pitch) {
	return JSON.stringify([text, Number(tempo), Number(pitch)]);
}
function askToSave() {
	if (work) {
		report('Wait for the voice to finish before saving.', 'busy');
		return;
	}
	if (sound) pause();
	$('included').textContent = take
		? 'The model stays in the PDF with your editable text. A reader like Firefox can play the saved reading. A separate Listen.wav is attached too.'
		: 'This will keep your text, settings and the model. To include a recording, close this dialog and press Speak first.';
	$('includeLink').checked = false;
	$('export').showModal();
}
async function storePDF() {
	const text = line.value,
		recording = take,
		link = $('includeLink').checked;
	const tempo = $('tempo').value,
		pitch = $('pitch').value;
	const { PDFDocument, PDFName, PDFString, PDFHexString, StandardFonts, rgb } = await (writer ||= asset(
		'writer',
	).then((b) => import(script(b))));
	const pdf = await PDFDocument.load(data.slice(), { updateMetadata: false });
	const form = pdf.getForm();
	const scriptField = form.getTextField('line');
	const font = await pdf.embedFont(StandardFonts.Helvetica);
	try {
		scriptField.setText(text);
		scriptField.updateAppearances(font);
	} catch {
		throw new Error('PDF export needs plain English text. Remove emoji or unusual symbols.');
	}
	const hidden = (key, value) => form.getTextField(key).acroField.setValue(PDFHexString.fromText(value));
	hidden('tempo', tempo);
	hidden('pitch', pitch);
	if (recording) {
		hidden('marks', JSON.stringify(recording.words));
		hidden('prompt', dataStamp(text, tempo, pitch));
		const result = form.getTextField('result');
		result.setText(recording.result);
		result.updateAppearances(font);
		await pdf.attach(wav(recording.bytes), 'Listen.wav', {
			mimeType: 'audio/wav',
			description: 'The saved reading, at 24 kHz.',
		});
	}
	const page = pdf.getPage(0);
	const names = (key) => PDFName.of(key);
	// A URL fragment is local to the destination browser. It is still readable
	// in history, so the link carries no user content without an explicit opt-in.
	const uri = link ? root + '#' + new URLSearchParams({ line: text, tempo, pitch }) : root;
	for (const ref of page.node.Annots().asArray()) {
		const a = pdf.context.lookup(ref).lookup(names('A'));
		if (a?.lookup(names('URI'))?.decodeText() === root) a.set(names('URI'), PDFString.of(uri));
	}
	if (recording) {
		// The Screen annotation references the same WAV file specification as
		// the attachment, so a reader with media support can play the snapshot.
		const face = await pdf.embedFont(StandardFonts.HelveticaBold);
		const bg = rgb(1, 254 / 255, 249 / 255);
		const accent = rgb(0.65, 0.22, 0.065),
			ink = rgb(0.21, 0.19, 0.16);
		page.drawRectangle({ x: 210, y: 9, width: 357, height: 70, color: bg });
		page.drawRectangle({ x: 30, y: 9, width: 182, height: 35, color: bg });
		page.drawText(link ? 'The link opens your saved line.' : 'Open the reader first for live audio.', {
			x: 35,
			y: 29,
			font,
			size: 11.5,
			color: ink,
		});
		page.drawText('Saved reading', { font: face, size: 11.5, color: accent, x: 218, y: 54 });
		page.drawText('Also attached as', { font, size: 10.5, color: ink, x: 218, y: 37 });
		page.drawText('Listen.wav', { font: face, size: 10.5, color: ink, x: 218, y: 23 });
		await pdf.flush();
		const files = pdf.catalog
			.lookup(names('Names'))
			.lookup(names('EmbeddedFiles'))
			.lookup(names('Names'));
		let file;
		for (let i = 0; i < files.size(); i += 2) {
			if (files.lookup(i).decodeText() === 'Listen.wav') file = files.get(i + 1);
		}
		if (!file) throw new Error('Could not add the recording to the PDF.');
		const ctx = pdf.context;
		const annotation = ctx.obj({
			Type: 'Annot',
			Subtype: 'Screen',
			Rect: [312, 19, 565, 69],
			P: page.ref,
			T: PDFString.of('Listen.wav'),
			Contents: PDFString.of('Play the saved recording'),
			F: 0,
		});
		const ref = ctx.register(annotation);
		annotation.set(
			names('A'),
			ctx.obj({
				S: 'Rendition',
				OP: 0,
				AN: ref,
				R: {
					Type: 'Rendition',
					S: 'MR',
					C: {
						Type: 'MediaClip',
						S: 'MCD',
						N: PDFString.of('Listen.wav'),
						CT: PDFString.of('audio/wav'),
						D: file,
					},
				},
			}),
		);
		page.node.addAnnot(ref);
	} else if (link) {
		page.drawRectangle({ x: 32, y: 18, width: 536, height: 21, color: rgb(1, 254 / 255, 249 / 255) });
		page.drawText('The link opens the saved line. Changes you make in this PDF stay in the file.', {
			font,
			size: 12.5,
			x: 35,
			y: 27,
			color: rgb(0.13, 0.12, 0.1),
		});
	}
	const bytes = await pdf.save({ updateFieldAppearances: false });
	save(bytes, 'My-Voice.pdf', 'application/pdf');
}

function encoded(samples) {
	let s = '';
	for (let i = 0; i < samples.length; i += 8192)
		s += String.fromCharCode(...samples.subarray(i, i + 8192));
	return btoa(s);
}
function checkAudio(samples) {
	if (!samples || samples.length < 46 || samples.length > capacity * 2 + 44 || samples.length % 2)
		return '';
	const raw = samples.subarray(44);
	const header = wav(raw);
	for (let i = 0; i < 44; i++) if (samples[i] !== header[i]) return '';
	return encoded(raw);
}
async function readOnly(file) {
	if (file.size > 4_000_000) throw new Error('Use a Voice.pdf file under 4 MB.');
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-')
		throw new Error('Choose a saved Voice.pdf file.');
	try {
		return await parsePDF(bytes, async (imported) => {
			if (imported.numPages !== 1) throw new Error();
			const fields = await imported.getFieldObjects();
			// Never pass imported objects or scripts to the scripting worker.
			const value = (name) => {
				const item = fields?.get(name)?.[0];
				if (item?.type !== 'text' || typeof item.value !== 'string') throw new Error();
				return item.value;
			};
			const text = value('line').replace(/\r\n?/g, '\n'),
				tempo = value('tempo'),
				pitch = value('pitch');
			const out = { text, tempo, pitch };
			if (value('prompt') !== dataStamp(text, tempo, pitch)) return out;
			const result = value('result'),
				marks = value('marks');
			let pcm = value('pcm');
			if (!pcm) {
				const attachments = await imported.getAttachments();
				if (attachments?.has('Listen.wav'))
					pcm = checkAudio(await imported.getAttachmentContent('Listen.wav'));
			}
			if (pcm && result.length <= 110 && marks.length <= 16384) out.output = { result, marks, pcm };
			return out;
		});
	} catch {
		throw new Error('Choose a saved Voice.pdf. Printed and flattened copies lose the form.');
	}
}
async function restore(file) {
	const { text, tempo, pitch, output } = await readOnly(file);
	setInput(text, tempo, pitch);
	if (output) {
		try {
			showReady(output, true);
			report('Saved audio restored. Press Play to listen.');
			return;
		} catch {
			discard();
		}
	}
	report('Saved text restored. Press Speak to hear it.');
}
