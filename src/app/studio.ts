import { offerEditable } from './editable';
import { decodeTake, looksLikeTake, MAX_TAKE_BYTES } from '../take.ts';
import type { Format } from '../weights.ts';
import { Monitor } from './monitor';
import { parseSheet, createSheet } from './pdf';
import {
	decodeCard,
	encodeCard,
	fileDigest,
	MAX_CARD_BYTES,
	RATE,
	wav,
	type VoiceCard,
} from '../card.ts';
import { subtitles, type WordMark } from '../marks.ts';
import type { Tone } from '../tokenizer.ts';
import type { Take } from '../engine';
import { icons, icon } from './icon';
import { cover } from './art';
import {
	button,
	id,
	input,
	select,
	swap,
	element,
	dialog,
	save,
	filename,
	clock,
	notice,
	bindControls,
	errorMessage,
	errorIn,
} from './ui';
import {
	incoming,
	setupPlayback,
	showTrack,
	stop,
	isPlaying,
	toggle,
	play,
	type Track,
} from './playback';
import { abort, setupCompute, run, cancelled, withModel, ready, reset } from './compute';
import { openRecording, setupRecording } from './record';

type Reading = Track & {
	format: Format;
	imported?: string;
	name: string;
	seed: number;
	steps: Take['steps'];
	tone: Tone;
	direction: string;
	source: string;
};
type Voice = {
	card: VoiceCard;
	bytes: Uint8Array<ArrayBuffer>;
	theme: number;
	description: string;
	builtin: boolean;
	takes: Reading[];
	selected: number;
	serial: number;
};
type Example = {
	name: string;
	card: string;
	description: string;
	audio: string;
	text: string;
	seed: number;
	steps: number;
	marks: WordMark[];
};

const script = id<HTMLTextAreaElement>('script');
const referenceText =
	'It was almost dark when we made it back to the house. The lights were still on upstairs.';
const voices: Voice[] = [];
let voice: Voice;
let original = false;
let working = false;
let listenLive = false;
let monitor: Monitor | undefined;
let transferCounter = 0;
let savedText = '';

// Protect drafts when restoring a take or opening a script sheet.
async function mayReplace(text: string) {
	if (!script.value.trim() || script.value === savedText || script.value === text) return true;
	const modal = dialog('replace-modal');
	if (modal.open) return false;
	return new Promise<boolean>((resolve) => {
		// The browser queues close events. A second import can already be
		// showing this same dialog when the first one's event arrives.
		const closed = () => {
			if (!modal.open) finish(false);
		};
		const finish = (replace: boolean) => {
			modal.removeEventListener('close', closed);
			if (modal.open) modal.close();
			resolve(replace);
		};
		button('keep-draft').onclick = () => finish(false);
		button('replace-draft').onclick = () => finish(true);
		modal.addEventListener('close', closed);
		modal.showModal();
	});
}
let visibleStart = 0;
function slide(start: number) {
	visibleStart = Math.max(0, Math.min(start, voices.length - 4));
	Array.from(id('cards').children).forEach(
		(child, i) => ((child as HTMLElement).hidden = i < visibleStart || i >= visibleStart + 4),
	);
	id('range').textContent =
		visibleStart + 1 + '–' + Math.min(voices.length, visibleStart + 4) + ' of ' + voices.length;
	button('previous').disabled = visibleStart === 0;
	button('next').disabled = visibleStart + 4 >= voices.length;
}
let params: { steps: Take['steps']; seed: number; direction: string } = {
	steps: 10,
	seed: 123,
	direction: '',
};

const reading = (): Reading | undefined => voice.takes[voice.selected];
const ref = (): Track => ({
	audio: voice.card.samples,
	marks: [],
	text: voice.builtin
		? referenceText
		: 'Original clip · ' +
			voice.card.name +
			' · ' +
			(voice.card.samples.length / RATE).toFixed(2) +
			' seconds',
});
const tone = () => select('tone').value as Tone;

function saveCard(v: Voice) {
	save(filename(v.card.name) + '.cast.wav', v.bytes);
}
function saveTake() {
	if (original) {
		saveCard(voice);
		return;
	}
	const take = reading();
	if (take) save(filename(voice.card.name) + '-' + filename(take.name) + '.wav', wav(take.audio));
}

function setPlaying(playing: boolean) {
	for (const [i, v] of voices.entries()) {
		const btn = button('sample-' + i);
		if (!btn) continue;
		const active = v === voice && original && playing;
		swap(
			btn,
			active ? 'pause' : 'play',
			(active ? 'Pause ' : 'Play ') + v.card.name + ' original',
			clock(Math.round(v.card.samples.length / RATE)),
		);
	}
}
function choose(v: Voice, source = false) {
	voice = v;
	const index = voices.indexOf(v);
	if (index < visibleStart || index >= visibleStart + 4) slide(index);
	for (const [i, c] of voices.entries()) {
		button('choose-' + i).setAttribute('aria-pressed', String(c === voice));
	}
	id('voice-name').textContent = voice.card.name;
	const style = getComputedStyle(id('choose-' + voices.indexOf(v)));
	for (const key of ['--tone', '--light', '--type'])
		document.documentElement.style.setProperty(key, style.getPropertyValue(key));
	display(source || !reading());
}
function library() {
	const root = id('cards');
	root.replaceChildren();
	voices.forEach((v, i) => {
		const wrap = element('div', 'cover theme' + v.theme);
		const canvas = element('canvas');
		canvas.setAttribute('aria-hidden', 'true');
		cover(canvas, v.theme);
		const pick = element('button', 'select');
		pick.id = 'choose-' + i;
		pick.setAttribute('aria-label', 'Choose ' + v.card.name);
		const active = element('span', 'active');
		active.append(icon('check'));
		pick.append(
			element('span', 'name', v.card.name),
			element('span', 'description', v.description),
			active,
		);
		pick.onclick = () => choose(v);
		const actions = element('div', 'controls');
		const sample = element('button', 'card-btn');
		sample.id = 'sample-' + i;
		sample.onclick = () => {
			if (v === voice && original) toggle();
			else {
				choose(v, true);
				void play();
			}
		};
		const download = element('button', 'card-btn');
		swap(download, 'down', 'Download ' + v.card.name + ' voice card');
		download.onclick = () => saveCard(v);
		actions.append(sample, download);
		if (!v.builtin) {
			const remove = element('button', 'card-btn remove');
			swap(remove, 'trash', 'Remove ' + v.card.name);
			remove.onclick = () => {
				if (
					!confirm(
						'Remove ' +
							v.card.name +
							' and its takes from this tab? Save the card first if you want to keep it.',
					)
				)
					return;
				voices.splice(i, 1);
				library();
				choose(voice === v ? voices[0] : voice);
			};
			actions.append(remove);
		}
		wrap.append(canvas, pick, actions);
		root.append(wrap);
	});
	id('custom-tip').hidden = voices.every((c) => c.builtin);
	slide(visibleStart);
}

function display(useOriginal: boolean) {
	const current = reading();
	original = useOriginal || !current;
	const target = original ? ref() : current!;
	button('reference').setAttribute('aria-pressed', String(original));
	button('take').setAttribute('aria-pressed', String(!original));
	button('take').disabled = !current;
	button('take').title = current ? 'Listen to a new line' : 'Generate a take for this voice first';
	showTrack(target, getComputedStyle(id('using')).getPropertyValue('--tone').trim(), setPlaying);
	id('kind').textContent = original ? (voice.builtin ? 'Synthetic' : 'Voice card') : current!.name;
	id('kind').title = original ? voice.card.name : current!.source;
	previewState();
	id('format').textContent = original ? 'Save card' : 'WAV';
	button('save').title = original ? 'Download the original voice card' : 'Download plain 48 kHz audio';
	for (const k of ['save-vtt', 'save-srt', 'save-json', 'use-script', 'save-editable'])
		button(k).disabled = original;
	id('both').hidden = !current;
	id('history').hidden = voice.takes.length < 2;
	const takes = id('takes');
	takes.replaceChildren();
	for (const [i, take] of voice.takes.entries()) {
		const option = element('button', '', take.name);
		option.title = take.text + ' · ' + take.source;
		option.append(element('span', '', clock(take.audio.length / RATE)));
		option.onclick = () => {
			voice.selected = i;
			display(false);
		};
		takes.append(option);
	}
}

function previewState() {
	const take = reading();
	const stale = !!take && script.value.trim() !== take.text.trim();
	id('stale').hidden = original || !stale;
	button('take').textContent = stale
		? take?.name === 'Example take'
			? 'Example'
			: 'Last take'
		: 'New line';
	button('save').setAttribute(
		'aria-label',
		original ? 'Save voice card' : stale ? 'Save earlier script as WAV' : 'Save new line as WAV',
	);
}
function textChanged() {
	previewState();
	id('count').textContent = script.value.length + ' / ' + script.maxLength;
	button('generate').disabled = working || !script.value.replace(/<p:(200|500|900)>/g, '').trim();
}
function toneChanged() {
	id('tone-label').textContent = params.direction
		? 'Custom'
		: select('tone').selectedOptions[0].textContent;
	button('settings').title = params.direction || 'Take settings';
}
function changeScript(text: string) {
	script.value = text;
	textChanged();
}
function insertPause(tag: string) {
	const begin = script.selectionStart,
		end = script.selectionEnd;
	if (script.value.length - (end - begin) + tag.length > script.maxLength) {
		notice('Make room for the pause first.');
		return;
	}
	script.setRangeText(tag, begin, end, 'end');
	script.focus();
	textChanged();
}
function settings() {
	const modal = dialog('settings-modal');
	input('seed').value = String(params.seed);
	// SDK files may use numeric samplers outside the three studio presets.
	const options = select('steps');
	options.querySelector('[data-imported]')?.remove();
	if (!Array.from(options.options).some((option) => option.value === String(params.steps))) {
		const option = new Option(String(params.steps) + ' steps', String(params.steps));
		option.dataset.imported = '';
		options.add(option);
	}
	options.value = String(params.steps);
	input('direction').value = params.direction;
	input('listen-live').checked = listenLive;
	errorIn(modal);
	modal.showModal();
}
function apply() {
	const modal = dialog('settings-modal');
	const direction = input('direction').value.trim();
	if (!input('seed').reportValidity()) return;
	if (/[()]/.test(direction)) {
		errorIn(modal, 'Use a short direction without parentheses.');
		return;
	}
	const steps = select('steps').value;
	listenLive = input('listen-live').checked;
	params = {
		seed: Number(input('seed').value),
		direction,
		steps: steps === 'fast' ? 'fast' : Number(steps),
	};
	toneChanged();
	modal.close();
}

function busy(value: boolean) {
	working = value;
	id('cards').inert = value;
	id('custom-tip').inert = value;
	id('take-controls').inert = value;
	for (const name of [
		'new',
		'model',
		'import',
		'generate',
		'history',
		'pause',
		'settings',
		'tone',
		'script-pdf',
	])
		id<HTMLButtonElement>(name).disabled = value;
	button('reference').disabled = value;
	button('take').disabled = value || !reading();
	script.readOnly = value;
	textChanged();
}
function reportError(e: unknown) {
	const message = errorMessage(e);
	if (/GPU session ended|device (lost|destroyed)|device was lost/i.test(message)) reset();
	notice(message, 9500);
}
async function render() {
	if (working || button('generate').disabled) return;
	stop();
	busy(true);
	monitor = listenLive ? new Monitor() : undefined;
	const previous = original;
	const text = script.value.trim();
	const format = ready()!;
	const request = { text, speaker: { latents: voice.card.latents }, tone: tone(), ...params };
	const live = id('busy-preview');
	id('preview').hidden = true;
	live.hidden = false;
	id('kind').textContent = voice.card.name;
	id('timing').textContent = 'Preparing ' + voice.card.name + '…';
	id('busy-text').textContent = 'Generating speech…';
	button('stop').disabled = false;
	let n = 0;
	const frames = new Float32Array(250 * 7680);
	incoming(frames.subarray(0, 1));
	let first = 0;
	try {
		const take = await run<Take>(
			{ op: 'render', request },
			{
				frame: (pcm, ms) => {
					if (n === 0) first = ms;
					monitor?.add(pcm);
					frames.set(pcm, n);
					n += pcm.length;
					incoming(frames.subarray(0, n));
					id('timing').textContent =
						(n / RATE).toFixed(1) + ' s rendered · ' + Math.round(first) + ' ms to first audio';
				},
			},
		);
		const serial = ++voice.serial;
		const source =
			(format === 'q8' ? 'INT8' : 'BF16') +
			' · ' +
			(take.steps === 'fast' ? 'Fast' : take.steps + ' steps') +
			' · seed ' +
			take.seed +
			' · ' +
			Math.round(take.firstChunkMs) +
			' ms first audio · ' +
			((take.seconds * 1000) / take.totalMs).toFixed(2) +
			'× real time';
		keepTake({
			format,
			name: 'Take ' + String(serial).padStart(2, '0'),
			text,
			audio: take.audio,
			marks: take.marks,
			...params,
			tone: request.tone,
			source,
		});
		if (monitor) id('busy-text').textContent = 'Finishing live preview…';
		const heard = await monitor?.finish();
		display(false);
		notice(source, 4600);
		if (!heard) void play();
	} catch (e) {
		display(previous);
		if (cancelled(e)) notice('Generation stopped.');
		else reportError(e);
	} finally {
		monitor?.close();
		monitor = undefined;
		id('preview').hidden = false;
		live.hidden = true;
		busy(false);
	}
}
function generate() {
	if (working || button('generate').disabled) return;
	withModel(() => void render());
}
async function exportProfile() {
	busy(true);
	try {
		const bytes = await run<Uint8Array<ArrayBuffer>>({ op: 'profile', latents: voice.card.latents });
		save(filename(voice.card.name) + '.safetensors', bytes, 'application/octet-stream');
	} catch (e) {
		reportError(e);
	} finally {
		busy(false);
	}
}
function exportSub(format: 'json' | 'vtt' | 'srt') {
	const take = reading();
	if (!take || original) return;
	const name = filename(voice.card.name) + '-' + filename(take.name) + '.' + format;
	const text =
		format === 'json'
			? JSON.stringify(take.marks, null, 2) + '\n'
			: subtitles(take.marks, format === 'srt' ? 'srt' : 'karaoke');
	save(
		name,
		text,
		format === 'json' ? 'application/json' : format === 'srt' ? 'application/x-subrip' : 'text/vtt',
	);
}

function keepTake(item: Reading) {
	voice.takes.unshift(item);
	// Keep the demonstration take in addition to the last eight readings.
	if (voice.takes.length > (voice.builtin ? 9 : 8)) voice.takes.splice(8, 1);
	voice.selected = 0;
}

function restoreScript(item: Reading, draft = item.text) {
	savedText = draft;
	params = { seed: item.seed, steps: item.steps, direction: item.direction };
	select('tone').value = item.tone;
	toneChanged();
	changeScript(draft);
	script.focus();
}

async function openEditable(bytes: Uint8Array<ArrayBuffer>, draft?: string) {
	const { card, ...saved } = await decodeTake(bytes.buffer);
	const original = await encodeCard(card);
	if (working || document.querySelector('dialog[open]') || !(await mayReplace(draft ?? saved.text)))
		return;
	await addCard(original);
	const imported = fileDigest(bytes);
	const index = voice.takes.findIndex((t) => t.imported === imported);
	if (index < 0) {
		const label = saved.format === 'q8' ? 'INT8' : 'BF16';
		const sampler = saved.steps === 'fast' ? 'Fast' : saved.steps + ' steps';
		keepTake({
			...saved,
			imported,
			name: 'Imported ' + String(++voice.serial).padStart(2, '0'),
			source: label + ' · ' + sampler + ' · seed ' + saved.seed,
		});
	} else voice.selected = index;
	const item = reading()!;
	restoreScript(item, draft);
	display(false);
	if (draft !== undefined && draft.trim() !== item.text.trim()) {
		notice(
			'Opened your PDF edits. Preview plays the saved reading. Generate speech to hear the new script.',
		);
		return;
	}
	const different = ready() && ready() !== item.format;
	notice(
		'Opened ' +
			card.name +
			' · ' +
			item.source +
			'. ' +
			(different ? 'A different model is loaded.' : 'Edit the script to try a new line.'),
	);
}

async function addCard(bytes: Uint8Array<ArrayBuffer>) {
	const card = await decodeCard(bytes.buffer);
	if (working) throw new Error('Wait for the current take to finish.');
	const known = voices.find(
		(v) =>
			v.bytes.length === bytes.length &&
			v.bytes.subarray(-32).every((b, i) => b === bytes[bytes.length - 32 + i]),
	);
	if (known) {
		choose(known);
		notice('Selected ' + known.card.name + ' from the library.');
		return;
	}
	const v: Voice = {
		bytes,
		card,
		theme: (4 + transferCounter++) % 6,
		description: card.origin === 'recording' ? 'Recording' : 'Generated',
		builtin: false,
		takes: [],
		selected: 0,
		serial: 0,
	};
	voices.unshift(v);
	visibleStart = 0;
	library();
	choose(v);
	notice(card.name + ' is ready. Download the card to keep it.');
}
async function importFile(file: File, dropped = false) {
	if (working || document.querySelector('dialog[open]')) return;
	try {
		if (file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf') {
			const { text, bytes, relinked } = await parseSheet(file, voices);
			if (looksLikeTake(bytes.buffer)) {
				await openEditable(bytes, text);
				return;
			}
			if (working || document.querySelector('dialog[open]') || !(await mayReplace(text))) return;
			await addCard(bytes);
			savedText = text;
			changeScript(text);
			display(true);
			script.focus();
			notice(
				relinked
					? 'The editor removed the attachment. Reconnected your saved script to ' +
							voice.card.name +
							' from this library.'
					: 'Opened ' +
							voice.card.name +
							' and the saved PDF script. Review the line before generating.',
			);
			return;
		}
		const cast = file.name.toLowerCase().endsWith('.cast.wav');
		const editable = file.name.toLowerCase().endsWith('.take.wav');
		// Bound allocation even on renamed files. Inspect the WAV signature
		// before using MAX_CARD_BYTES because an editable WAV can be larger.
		const bytes = file.size <= MAX_TAKE_BYTES ? new Uint8Array(await file.arrayBuffer()) : null;
		if (editable && !bytes)
			throw new Error('This editable WAV is too large. Use an original file saved by Cast.');
		if (bytes && (editable || looksLikeTake(bytes.buffer))) {
			await openEditable(bytes);
			return;
		}
		if (!bytes || file.size > MAX_CARD_BYTES) {
			if (dropped && !cast) {
				openRecording(file);
				return;
			}
			throw new Error('A voice card is at most 1.6 MB. To use a recording, choose New voice.');
		}
		if (!cast && dropped && !(bytes.length > 44 && bytes[0] === 82 && bytes[8] === 87)) {
			openRecording(file);
			return;
		}
		if (
			!cast &&
			dropped &&
			bytes.length >= 44 &&
			new DataView(bytes.buffer).getUint32(40, true) + 44 >= bytes.length
		) {
			openRecording(file);
			return;
		}
		await addCard(bytes);
	} catch (e) {
		reportError(e);
	}
}
function importControls() {
	button('import').onclick = () => input('card-file').click();
	input('card-file').onchange = () => {
		const file = input('card-file').files?.[0];
		input('card-file').value = '';
		if (file) void importFile(file);
	};
	window.addEventListener('dragover', (e) => {
		if (!e.dataTransfer?.types.includes('Files')) return;
		e.preventDefault();
		if (!working && !document.querySelector('dialog[open]')) id('drop').hidden = false;
	});
	window.addEventListener('dragleave', (e) => {
		if (!e.relatedTarget) id('drop').hidden = true;
	});
	window.addEventListener('drop', (e) => {
		e.preventDefault();
		id('drop').hidden = true;
		const file = e.dataTransfer?.files[0];
		if (file) void importFile(file, true);
	});
}
function setupControls() {
	bindControls();
	importControls();
	setupPlayback();
	setupRecording(addCard);
	button('previous').onclick = () => slide(visibleStart - 4);
	button('next').onclick = () => slide(visibleStart + 4);
	button('help').onclick = () => dialog('guide').showModal();
	button('reference').onclick = () => display(true);
	button('take').onclick = () => display(false);
	button('save').onclick = saveTake;
	button('save-card').onclick = () => saveCard(voice);
	button('both').onclick = () => {
		display(true);
		void play(() => {
			display(false);
			void play();
		});
	};
	button('use-script').onclick = async () => {
		const item = reading();
		if (!item || !(await mayReplace(item.text))) return;
		restoreScript(item);
	};
	button('save-editable').onclick = () => {
		const item = reading();
		if (!item || original) return;
		offerEditable({ ...item, card: voice.card });
	};
	button('script-pdf').onclick = () => {
		id('sheet-name').textContent = voice.card.name;
		const item = reading();
		button('include-take').hidden = !item || script.value.trim() !== item.text.trim();
		errorIn(dialog('share-modal'));
		dialog('share-modal').showModal();
	};
	button('include-take').onclick = () => {
		const item = reading();
		if (!item || item.text.trim() !== script.value.trim()) return;
		dialog('share-modal').close();
		offerEditable({ ...item, card: voice.card });
	};
	button('export-pdf').onclick = async () => {
		const modal = dialog('share-modal');
		const name = filename(voice.card.name);
		button('export-pdf').disabled = true;
		try {
			const pdf = await createSheet({ bytes: voice.bytes, text: script.value });
			save(name + '-script.pdf', pdf, 'application/pdf');
			modal.close();
		} catch (e) {
			errorIn(modal, e);
		} finally {
			button('export-pdf').disabled = false;
		}
	};
	button('cache-export').onclick = () => withModel(() => void exportProfile());
	for (const fmt of ['json', 'vtt', 'srt'] as const)
		button('save-' + fmt).onclick = () => exportSub(fmt);
	button('settings').onclick = settings;
	button('shuffle').onclick = () =>
		(input('seed').value = String(crypto.getRandomValues(new Uint32Array(1))[0]));
	button('apply-settings').onclick = apply;
	button('generate').onclick = generate;
	button('stop').onclick = () => {
		button('stop').disabled = true;
		id('busy-text').textContent = 'Stopping…';
		monitor?.close();
		abort();
	};
	select('tone').onchange = () => {
		params.direction = '';
		toneChanged();
	};
	script.oninput = textChanged;
	document
		.querySelectorAll<HTMLButtonElement>('[data-pause]')
		.forEach((btn) => (btn.onclick = () => insertPause('<p:' + btn.dataset.pause + '>')));
	document.addEventListener('keydown', (e) => {
		if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !document.querySelector('dialog[open]')) {
			e.preventDefault();
			generate();
		}
		if (e.key === 'Escape' && working && !button('stop').disabled) button('stop').click();
		if (e.key === 'Escape' && isPlaying()) stop();
	});
}
function bytes(s: string) {
	const data = atob(s);
	const result = new Uint8Array(data.length);
	for (let i = 0; i < data.length; i++) result[i] = data.charCodeAt(i);
	return result;
}
async function start() {
	icons();
	const media: { examples: Example[]; licenses: string } = JSON.parse(id('media').textContent!);
	id('media').remove();
	id('licenses').textContent = media.licenses;
	for (const [i, m] of media.examples.entries()) {
		const raw = bytes(m.card);
		const card = await decodeCard(raw.buffer);
		const audio = Float32Array.from(new Int16Array(bytes(m.audio).buffer, 44), (x) => x / 32768);
		voices.push({
			card,
			bytes: raw,
			theme: i,
			description: m.description,
			builtin: true,
			selected: 0,
			serial: 0,
			takes: [
				{
					audio,
					name: 'Example take',
					format: 'q8',
					marks: m.marks,
					text: m.text,
					steps: m.steps,
					seed: m.seed,
					tone: 'normal',
					direction: '',
					source: 'Pre-rendered with Caramel-2 · WebGPU INT8 · 10 steps · seed 123',
				},
			],
		});
	}
	setupControls();
	library();
	choose(voices[0]);
	savedText = media.examples[0].text;
	changeScript(savedText);
	id('loading').remove();
	setupCompute();
}
start().catch((e) => {
	console.error(e);
	const target = document.getElementById('loading');
	if (target)
		target.textContent =
			'Could not open the studio. Use a recent browser with a secure origin. ' + errorMessage(e);
});
