// The page owns playback and file pickers. A single, disposable worker
// owns the GPU and any requests for public model weights.
import { selection } from '../selected-file.ts';
import type { Request } from '../worker';
import { encoder, totalBytes, type Progress, type Format, type LoadRequest } from '../weights.ts';
import { button, dialog, element, id, input, errorIn, notice, megabytes, errorMessage } from './ui';

type Cache = Record<Format | 'encoder', number>;
type Hooks = { progress?: (p: Progress) => void; frame?: (pcm: Float32Array, ms: number) => void };
let worker: Worker | undefined;
let loaded: Format | undefined;
let sessionEncoder: File | undefined;
// Token embedding rows are read lazily during later prefills.
let modelReaders: ReturnType<typeof selection> | undefined;
function releaseReaders() {
	modelReaders?.close();
	modelReaders = undefined;
}
export const localEncoder = () => sessionEncoder;
let cached: Cache | null = null;
let waiting: Promise<void> = Promise.resolve();
let pendingTask: (() => void) | undefined;
let loading = false;
export const ready = () => loaded;
let gpuAvailable = false;
export async function checkGPU() {
	if (gpuAvailable) return true;
	if (!navigator.gpu) return false;
	gpuAvailable = await run<boolean>({ op: 'gpu' }).catch(() => false);
	return gpuAvailable;
}
export const gpuHelp =
	'WebGPU is unavailable. Open this file in desktop Chrome or Edge with GPU acceleration. You can still play examples, edit scripts and save cards here.';
export const encoderReady = () => cached?.encoder === encoder.size;
export const cancelled = (error: unknown) =>
	error instanceof DOMException && error.name === 'AbortError';
export function abort() {
	worker?.postMessage({ op: 'cancel' });
}
export function reset() {
	releaseReaders();
	worker?.terminate();
	worker = undefined;
	gpuAvailable = false;
	loaded = undefined;
	sessionEncoder = undefined;
	showState();
}

function createWorker() {
	const blob = new Blob([id('worker-code').textContent!], { type: 'text/javascript' });
	const url = URL.createObjectURL(blob);
	try {
		return new Worker(url, { name: 'Caramel Cast' });
	} finally {
		URL.revokeObjectURL(url);
	}
}

export function run<T>(request: Request, hooks: Hooks = {}): Promise<T> {
	const job = waiting.then(
		() =>
			new Promise<T>((resolve, reject) => {
				const w = (worker ??= createWorker());
				if (request.op === 'load' || request.op === 'clear' || request.op === 'unload') releaseReaders();
				const files = selection();
				const finish = () => {
					if (modelReaders !== files) files.close();
					w.onmessage = w.onmessageerror = w.onerror = null;
				};
				const failed = () => {
					finish();
					reset();
					reject(new Error('Speech worker stopped. Reload the model and try a shorter line.'));
				};
				w.onerror = w.onmessageerror = failed;
				w.onmessage = ({ data: { type, value } }) => {
					if (type === 'progress') {
						hooks.progress?.(value);
						return;
					}
					if (type === 'frame') {
						hooks.frame?.(value.pcm, value.elapsed);
						return;
					}
					if (type === 'result' && request.op === 'load' && files.transfers.length) modelReaders = files;
					finish();
					if (type === 'result') resolve(value);
					else if (type === 'cancelled') reject(new DOMException('Cancelled', 'AbortError'));
					else reject(new Error(String(value)));
				};
				try {
					let task = request;
					if (location.protocol === 'file:') {
						if (request.op === 'load' && request.source.files)
							task = {
								op: 'load',
								source: { ...request.source, files: request.source.files.map(files.send) },
							};
						if (request.op === 'encode' && request.local)
							task = { ...request, local: files.send(request.local) };
					}
					w.postMessage(task, files.transfers);
				} catch (e) {
					finish();
					reject(e);
				}
			}),
	);
	waiting = job.then(
		() => {},
		() => {},
	);
	return job;
}

export async function refresh() {
	try {
		cached = await run<Cache | null>({ op: 'status' });
	} catch {
		cached = null;
	}
	showState();
}
function current() {
	return document.querySelector<HTMLInputElement>('input[name=size]:checked')!.value as Format;
}
function showState() {
	id('model-state').textContent = loaded ? 'Model ready' : 'Load model';
	id('model').toggleAttribute('data-ready', !!loaded);
	id('model-heading').textContent = loaded ? 'Caramel-2 is ready' : 'Load Caramel-2';
	id('model-select').hidden = !!loaded || loading || !gpuAvailable;
	id('model-reason').hidden = !gpuAvailable;
	button('load').disabled = !gpuAvailable;
	id('unload').hidden = !loaded || loading;
	id('clear').hidden = loading || !(cached && (cached.q8 || cached.bf16 || cached.encoder));
	id('model-reason').textContent = loaded
		? (loaded === 'q8' ? 'Compact INT8' : 'Original BF16') +
			' is loaded on your GPU. Release it to switch models or free memory. Clearing the cache also removes any stored encoder.'
		: 'Generate speech on this device with WebGPU. Get the model from Hugging Face once, then reuse the verified copy in this browser.';
	for (const key of ['q8', 'bf16'] as const) {
		const got = cached?.[key] ?? 0;
		id(key + '-status').textContent =
			got === totalBytes(key) ? 'Saved' : got ? megabytes(totalBytes(key) - got) + ' left' : '';
	}
	const mb = cached?.[current()] ?? 0;
	id('load').textContent =
		mb === totalBytes(current()) ? 'Load from cache' : mb ? 'Resume and load' : 'Download and load';
}

export function transfer(modal: HTMLDialogElement, name: string) {
	const box = modal.querySelector<HTMLElement>('.transfer')!;
	const heading = element('strong', '', name);
	const bar = element('progress');
	const detail = element('p', '', 'Preparing GPU…');
	const cancel = element('button', 'btn light full', 'Cancel');
	cancel.onclick = () => {
		cancel.disabled = true;
		cancel.textContent = 'Cancelling…';
		abort();
	};
	box.replaceChildren(heading, bar, detail, cancel);
	const close = modal.querySelector<HTMLButtonElement>('.close')!;
	close.hidden = true;
	box.hidden = false;
	errorIn(modal);
	const intercept = (e: Event) => {
		e.preventDefault();
		cancel.click();
	};
	modal.addEventListener('cancel', intercept);
	const progress = (p: Progress) => {
		const action = { download: 'Downloading', verify: 'Checking files', load: 'Loading on GPU' }[
			p.phase
		];
		const ratio = p.loaded / p.total;
		const small = p.total < 100;
		heading.textContent = (small ? p.detail : action) + ' · ' + Math.floor(ratio * 100) + '%';
		bar.max = 1;
		bar.value = ratio;
		detail.textContent = small
			? 'Building the voice card…'
			: p.detail + ' · ' + megabytes(p.loaded) + ' of ' + megabytes(p.total);
	};
	return {
		progress,
		done() {
			box.hidden = true;
			close.hidden = false;
			modal.removeEventListener('cancel', intercept);
			box.replaceChildren();
		},
	};
}

async function load(source: LoadRequest) {
	const modal = dialog('model-modal');
	loading = true;
	loaded = undefined;
	sessionEncoder = undefined;
	showState();
	const task = transfer(modal, 'Loading Caramel-2');
	try {
		await run({ op: 'load', source }, task);
		loaded = source.format;
		sessionEncoder = source.files?.find(
			(file): file is File => file instanceof File && file.name === encoder.name,
		);
	} catch (e) {
		if (!cancelled(e)) errorIn(modal, e);
	} finally {
		loading = false;
		task.done();
		showState();
		void refresh();
	}
	if (loaded) {
		const next = pendingTask;
		pendingTask = undefined;
		modal.close();
		if (next) next();
		else notice('Caramel-2 is ready. Write a line and generate speech.');
	}
}
async function openModel(next?: () => void) {
	const modal = dialog('model-modal');
	pendingTask = next;
	errorIn(modal);
	showState();
	modal.showModal();
	const pending = id('gpu-check');
	pending.hidden = gpuAvailable;
	const supported = await checkGPU();
	pending.hidden = true;
	if (!modal.open) return;
	showState();
	if (!supported) errorIn(modal, gpuHelp);
}
export function withModel(fn: () => void) {
	if (loaded) fn();
	else openModel(fn);
}
export function setupCompute() {
	const modal = dialog('model-modal');
	button('model').onclick = () => openModel();
	modal.onclose = () => {
		pendingTask = undefined;
	};
	document.querySelectorAll<HTMLInputElement>('[name=size]').forEach((el) => (el.onchange = showState));
	button('load').onclick = () => void load({ format: current() });
	button('choose-weights').onclick = () => input('weights').click();
	input('weights').onchange = () => {
		const files = Array.from(input('weights').files ?? []);
		input('weights').value = '';
		const model = files.find((f) => f.name === 'model.safetensors');
		if (files.length) void load({ format: model && model.size < 2e9 ? 'q8' : 'bf16', files });
	};
	button('unload').onclick = async () => {
		try {
			await run({ op: 'unload' });
			loaded = undefined;
			sessionEncoder = undefined;
			showState();
			errorIn(modal);
		} catch (e) {
			errorIn(modal, e);
		}
	};
	button('clear').onclick = async () => {
		if (
			!confirm(
				'Remove downloaded model files, including partial downloads and the encoder, from this browser? This releases the GPU.',
			)
		)
			return;
		try {
			loaded = undefined;
			sessionEncoder = undefined;
			await run({ op: 'clear' });
			await refresh();
			errorIn(modal);
		} catch (e) {
			errorIn(modal, errorMessage(e));
		}
	};
	void refresh();
}
