import type { ScriptSheet } from '../sheet';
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
export async function parseSheet(file: File) {
	if (file.size > 2_500_000) throw new Error('Choose a script PDF from Caramel Cast under 2.5 MB.');
	return processSheet<ScriptSheet>({ op: 'import', file: new Uint8Array(await file.arrayBuffer()) });
}
