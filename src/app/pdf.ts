import { fileDigest } from '../card.ts';
import { MAX_TAKE_BYTES } from '../take.ts';
import type { ScriptSheet, SavedScript } from '../sheet';
import { id } from './ui';

// Parse in an isolated worker and dispose of its entire document tree
// after one job. Never put PDF page contents or form markup in the DOM.
function processSheet<T>(request: unknown): Promise<T> {
	const code = id('sheet-code').textContent!;
	const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
	const worker = new Worker(url, { name: 'Cast script sheets' });
	URL.revokeObjectURL(url);
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => fail('Processing this PDF took too long.'), 15000);
		function finish() {
			clearTimeout(timer);
			worker.terminate();
		}
		function fail(message: string) {
			finish();
			reject(new Error(message));
		}
		worker.onerror = () => fail('Could not process this PDF in this browser.');
		worker.onmessage = ({ data }) => {
			if (data.error) {
				fail(data.error);
				return;
			}
			finish();
			resolve(data.result);
		};
		worker.postMessage(request);
	});
}

export function createSheet(sheet: ScriptSheet) {
	return processSheet<Uint8Array<ArrayBuffer>>({ op: 'export', sheet });
}
export async function parseSheet(file: File, voices: { bytes: Uint8Array<ArrayBuffer> }[]) {
	if (file.size > MAX_TAKE_BYTES + 500_000) throw new Error('Choose a Cast script PDF under 6 MB.');
	const result = await processSheet<SavedScript>({
		op: 'import',
		file: new Uint8Array(await file.arrayBuffer()),
	});
	if ('bytes' in result) return { ...result, relinked: false };
	const local = voices.find((v) => fileDigest(v.bytes) === result.id);
	if (!local)
		throw new Error(
			'The editor removed the voice. Import the original .cast.wav or unedited PDF, then open this copy again.',
		);
	return { bytes: local.bytes, text: result.text, relinked: true };
}
