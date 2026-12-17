import { encodeTake, type EditableTake } from '../take.ts';
import { button, dialog, id, input, save, filename, errorIn } from './ui';

// Hold a snapshot of the selected reading, including its original settings.
// A newer draft or a different take must never leak into this export.
export function offerEditable(take: EditableTake) {
	const modal = dialog('editable-modal');
	const allowed = input('editable-rights');
	const download = button('export-editable');
	id('editable-text').textContent = take.text;
	id('editable-name').textContent = take.card.name;
	id('editable-direction').hidden = !take.direction;
	id('editable-direction').textContent = take.direction ? 'Direction · ' + take.direction : '';
	errorIn(modal);
	allowed.checked = false;
	allowed.disabled = false;
	download.disabled = true;
	allowed.onchange = () => {
		download.disabled = !allowed.checked;
	};
	download.onclick = async () => {
		if (!allowed.checked || !modal.open) return;
		allowed.disabled = download.disabled = true;
		try {
			const bytes = await encodeTake(take, { permission: true });
			if (!modal.open) return;
			save(filename(take.card.name) + '.take.wav', bytes);
			modal.close();
		} catch (e) {
			errorIn(modal, e);
			allowed.disabled = download.disabled = false;
		}
	};
	modal.onclose = () => {
		download.onclick = allowed.onchange = null;
		allowed.checked = false;
		for (const k of ['editable-text', 'editable-name', 'editable-direction']) id(k).textContent = '';
	};
	modal.showModal();
}
