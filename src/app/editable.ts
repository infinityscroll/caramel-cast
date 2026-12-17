import { encodeTake, type EditableTake } from '../take.ts';
import { createSheet } from './pdf';
import { button, dialog, id, input, save, filename, errorIn } from './ui';

// Hold a snapshot of the selected reading. A newer draft or a different take
// must never leak into either export.
export function offerEditable(take: EditableTake) {
	const modal = dialog('editable-modal');
	const allowed = input('editable-rights');
	const wave = button('export-editable');
	const pdf = button('export-reading');
	id('editable-text').textContent = take.text;
	id('editable-name').textContent = take.card.name;
	id('editable-direction').hidden = !take.direction;
	id('editable-direction').textContent = take.direction ? 'Direction · ' + take.direction : '';
	errorIn(modal);
	allowed.checked = false;
	allowed.disabled = false;
	wave.disabled = pdf.disabled = true;
	allowed.onchange = () => {
		wave.disabled = pdf.disabled = !allowed.checked;
	};
	const download = async (sheet: boolean) => {
		if (!allowed.checked || allowed.disabled || !modal.open) return;
		allowed.disabled = wave.disabled = pdf.disabled = true;
		try {
			const bytes = await encodeTake(take, { permission: true });
			const result = sheet ? await createSheet({ bytes, text: take.text }) : bytes;
			// A user may have closed and reopened this dialog during the export.
			if (!modal.open || pdf.onclick !== saveSheet) return;
			save(
				filename(take.card.name) + (sheet ? '.take.pdf' : '.take.wav'),
				result,
				sheet ? 'application/pdf' : 'audio/wav',
			);
			modal.close();
		} catch (e) {
			if (!modal.open || pdf.onclick !== saveSheet) return;
			errorIn(modal, e);
			allowed.disabled = wave.disabled = pdf.disabled = false;
		}
	};
	const saveSheet = () => download(true);
	wave.onclick = () => download(false);
	pdf.onclick = saveSheet;
	modal.onclose = () => {
		if (modal.open) return;
		wave.onclick = pdf.onclick = allowed.onchange = null;
		allowed.checked = false;
		for (const k of ['editable-text', 'editable-name', 'editable-direction']) id(k).textContent = '';
	};
	modal.showModal();
}
