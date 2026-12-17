// 24px outline icons. Only this fixed set is ever interpreted as markup.
const shapes = {
	plus: '<path d="M12 5v14M5 12h14"/>',
	up: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
	down: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
	play: '<path d="M6.5 4.75q0-2 1.8-1l12 7.2q1.8 1.05 0 2.1l-12 7.2q-1.8 1-1.8-1z" fill="currentColor" stroke="none"/>',
	stop: '<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/>',
	pause: '<path d="M8 5v14m8-14v14" stroke-width="4"/>',
	check: '<path d="m4.5 12 5 5 10-10" stroke-width="2.5"/>',
	x: '<path d="M6 6l12 12M18 6 6 18"/>',
	chev: '<path d="m6 9 6 6 6-6"/>',
	arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
	help: '<circle cx="12" cy="12" r="9.25"/><path d="M9.35 9a2.7 2.7 0 1 1 4.35 2.15C12.6 12 12 12 12 13.5M12 16.8v.05" stroke-width="1.9"/>',
	clock: '<circle cx="12" cy="12" r="9.25"/><path d="M12 6.5v6l4 2.5"/>',
	cpu: '<rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/><path d="M9.5 9.5h5v5h-5z"/>',
	voice: '<path stroke-width="2.2" d="M2.5 10v4M7.2 6v12M12 2.5v19M16.8 7v10M21.5 10v4"/>',
	mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-3 0h6"/>',
	lock: '<rect x="5" y="10" width="14" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4.5v2"/>',
	file: '<path d="M5 5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2zM14 3v5h5M9 13h6m-6 4h4"/>',
	sliders:
		'<path d="M3 7h3m6 0h9M3 17h9m6 0h3"/><circle cx="9" cy="7" r="2.75"/><circle cx="15" cy="17" r="2.75"/>',
	captions:
		'<rect x="2" y="4.5" width="20" height="15" rx="3"/><path d="M10 10h-1.5a2.4 2.4 0 0 0 0 4.8H10m7-4.8h-1.5a2.4 2.4 0 0 0 0 4.8H17"/>',
	tone: '<path d="M2 12c3.5 0 3.5-6 6-6 5 0 3 12 8 12 3 0 3-6 6-6"/>',
	more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.7"/>',
	trash: '<path d="M4 6h16m-11.5 0V3h7v3m-10 0 1 13a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7"/>',
	dice: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 8h.01M16 8h.01M12 12h.01M8 16h.01M16 16h.01" stroke-width="2.5"/>',
	replay: '<path d="M3 4v6h6"/><path d="M3 10a9 9 0 1 1 .5 6"/>',
} as const;
export type Icon = keyof typeof shapes;
export function icon(name: Icon) {
	const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	element.setAttribute('viewBox', '0 0 24 24');
	element.setAttribute('class', 'icon');
	element.setAttribute('aria-hidden', 'true');
	element.setAttribute('stroke-width', '1.8');
	element.setAttribute('stroke-linecap', 'round');
	element.setAttribute('stroke-linejoin', 'round');
	element.setAttribute('stroke', 'currentColor');
	element.setAttribute('fill', 'none');
	element.innerHTML = shapes[name];
	return element;
}
export function icons() {
	document
		.querySelectorAll<HTMLElement>('[data-icon]')
		.forEach((el) => el.replaceWith(icon(el.dataset.icon as Icon)));
}
