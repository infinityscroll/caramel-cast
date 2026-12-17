import type { SelectedFile } from './selected-file.ts';
import {
	Cast,
	encodeRecording,
	cacheSize,
	clearWeights,
	type LoadRequest,
	type RenderRequest,
} from './index';

export type Request =
	| { op: 'load'; source: LoadRequest }
	| { op: 'encode'; pcm: Float32Array; local?: SelectedFile }
	| { op: 'render'; request: RenderRequest }
	| { op: 'profile'; latents: Float32Array }
	| { op: 'gpu' | 'clear' | 'cancel' | 'unload' | 'status' };

let engine: Cast | undefined;
let current: AbortController | undefined;

const post = (type: string, value?: unknown) => self.postMessage({ type, value });
const needed = () => {
	if (!engine) throw new Error('Load Caramel-2 before generating a take.');
	return engine;
};

async function serve(msg: Request, signal: AbortSignal) {
	switch (msg.op) {
		case 'gpu':
			return !!(await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }));
		case 'status': {
			try {
				const [q8, bf16, encoder] = await Promise.all([
					cacheSize('q8'),
					cacheSize('bf16'),
					cacheSize('encoder'),
				]);
				return { q8, bf16, encoder };
			} catch {
				return null;
			}
		}
		case 'clear':
		case 'unload':
			engine?.destroy();
			engine = undefined;
			if (msg.op === 'clear') await clearWeights();
			return;
		case 'encode': {
			let last = 0;
			return encodeRecording(
				msg.pcm,
				(p) => {
					const now = performance.now();
					if (now - last > 80 || p.loaded === p.total) {
						post('progress', p);
						last = now;
					}
				},
				signal,
				msg.local,
			);
		}
		case 'load':
			engine?.destroy();
			engine = undefined;
			let last = 0;
			engine = await Cast.load(
				msg.source,
				(p) => {
					const now = performance.now();
					if (now - last > 80 || p.loaded === p.total) {
						post('progress', p);
						last = now;
					}
				},
				signal,
			);
			return;
		case 'render':
			return needed().render(msg.request, {
				signal,
				onChunk: (pcm, elapsed) => post('frame', { pcm, elapsed }),
			});
		case 'profile':
			return needed().exportVoice(msg.latents);
	}
}

self.onmessage = async ({ data: msg }: MessageEvent<Request>) => {
	if (msg.op === 'cancel') {
		current?.abort();
		return;
	}
	if (current) {
		post('error', 'Another operation is still running.');
		return;
	}
	const controller = new AbortController();
	current = controller;
	try {
		const value = await serve(msg, controller.signal);
		if (controller.signal.aborted) post('cancelled');
		else post('result', value);
	} catch (error) {
		if (controller.signal.aborted) post('cancelled');
		else {
			const e = error as Error;
			post(
				'error',
				e.name === 'QuotaExceededError'
					? 'Browser storage is full. Leave private mode, clear the model cache or choose local files.'
					: e.message || String(e),
			);
		}
	} finally {
		current = undefined;
	}
};
