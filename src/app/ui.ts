import { icon, type Icon } from './icon';
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, css = '', text = '') {
	const el = document.createElement(tag);
	el.className = css;
	if (text) el.textContent = text;
	return el;
}

export const id = <T extends HTMLElement = HTMLElement>(key: string) =>
	document.getElementById(key) as T;
export const button = (key: string) => id<HTMLButtonElement>(key);
export const input = (key: string) => id<HTMLInputElement>(key);
export const dialog = (key: string) => id<HTMLDialogElement>(key);
export const select = (key: string) => id<HTMLSelectElement>(key);
export function swap(btn: HTMLButtonElement, picture: Icon, label: string, text = '') {
	btn.replaceChildren(icon(picture));
	if (text) btn.append(text);
	btn.title = label;
	btn.setAttribute('aria-label', label);
}
export const filename = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^\p{L}\p{N}-]+/gu, '-')
		.replace(/^-+|-+$/g, '') || 'voice';
export function save(name: string, content: BlobPart, type = 'audio/wav') {
	const url = URL.createObjectURL(new Blob([content], { type }));
	const link = document.createElement('a');
	link.href = url;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 30000);
}
let noteTimer = 0;
export function notice(message: string, duration = 6500) {
	const target = id('message');
	clearTimeout(noteTimer);
	target.hidden = false;
	id('notice-text').textContent = message;
	button('dismiss').onclick = () => {
		target.hidden = true;
	};
	noteTimer = window.setTimeout(() => (target.hidden = true), duration);
}
export function errorMessage(e: unknown) {
	if (e instanceof Error && e.message === 'Failed to fetch')
		return 'Could not reach Hugging Face. Reconnect and retry to resume, or choose local files.';
	return e instanceof Error ? e.message : String(e);
}
export function errorIn(modal: HTMLDialogElement, error?: unknown) {
	const box = modal.querySelector<HTMLElement>('.error')!;
	box.textContent = error ? errorMessage(error) : '';
	box.hidden = !error;
}
export const clock = (seconds: number) =>
	Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
export const megabytes = (n: number) =>
	n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : Math.ceil(n / 1e6) + ' MB';

export function bindControls() {
	for (const btn of document.querySelectorAll<HTMLButtonElement>('.close')) {
		btn.onclick = () => btn.closest('dialog')!.close();
	}
	// Position native popovers inside narrow viewports as well as on desktop.
	for (const btn of document.querySelectorAll<HTMLButtonElement>('[popovertarget]')) {
		const popup = btn.popoverTargetElement as HTMLElement;
		const place = () => {
			const box = btn.getBoundingClientRect();
			const top =
				box.bottom + 8 + popup.offsetHeight > innerHeight - 10
					? box.top - popup.offsetHeight - 8
					: box.bottom + 8;
			popup.style.top = Math.max(8, Math.min(innerHeight - popup.offsetHeight - 8, top)) + 'px';
			popup.style.left =
				Math.max(8, Math.min(innerWidth - popup.offsetWidth - 8, box.right - popup.offsetWidth)) + 'px';
		};
		popup.addEventListener('beforetoggle', (event) => {
			if ((event as ToggleEvent).newState === 'open') {
				requestAnimationFrame(place);
				window.addEventListener('resize', place);
				window.addEventListener('scroll', place);
			} else {
				window.removeEventListener('resize', place);
				window.removeEventListener('scroll', place);
			}
		});
		popup.addEventListener('click', (e) => {
			if ((e.target as HTMLElement).closest('button')) popup.hidePopover();
		});
	}
}
