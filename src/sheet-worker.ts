import { readSheet, writeSheet, type ScriptSheet } from './sheet.ts';
type Job = { op: 'import'; file: Uint8Array<ArrayBuffer> } | { op: 'export'; sheet: ScriptSheet };
self.onmessage = async ({ data }: MessageEvent<Job>) => {
	try {
		const result = data.op === 'import' ? await readSheet(data.file) : await writeSheet(data.sheet);
		self.postMessage({ result });
	} catch (e) {
		self.postMessage({ error: (e as Error).message });
	}
};
