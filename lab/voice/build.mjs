// SPDX-License-Identifier: Apache-2.0
// A single file that runs under file:// or HTTPS, with no runtime network access.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(here, process.env.CAST_ROOT || '../..');
const pdfjs = 'node_modules/pdfjs-dist/';
const read = (file) => readFile(resolve(here, file));
const source = async (file) => (await read(file)).toString('utf8');
const load = (name) => read(pdfjs + name);
const digits = process.argv.includes('--digits');
const mode = digits ? 'digits' : 'voice';
const name = digits ? 'Digits' : 'Voice';
const output = resolve(
	here,
	process.argv.slice(2).find((arg) => arg !== '--digits') || '../../docs/' + mode + '.html',
);
const sha = (bytes) => createHash('sha256').update(bytes).digest('base64');
const license = async (file) => (await source(file)).trim();

// Adapt only the loader. The upstream Sandbox class and its scripting API are
// unchanged. The module receives its WASM as bytes rather than fetching a URL.
const shell = await source(pdfjs + 'build/pdf.sandbox.mjs');
const cut = shell.indexOf('async function QuickJSSandbox(');
assert(cut > 0 && shell.slice(0, cut).includes('class Sandbox {'));
const quick = await source(pdfjs + 'wasm/quickjs-eval.js');
assert(quick.includes('export default QuickJS;'));
const worker = [
	shell.slice(0, cut),
	quick.replace('export default QuickJS;', '').replaceAll('import.meta.url', 'self.location.href'),
	await source('sandbox.js'),
].join('\n');

const font = 'node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2';
const pdf = await read(digits ? '../pdf/digits.pdf' : 'Voice.pdf');
// Use a classic worker for file://. Chromium can refuse a module worker
// created from an opaque blob origin. Keep PDF.js's own port initialization.
const parserSource = await source(pdfjs + 'build/pdf.worker.min.mjs');
assert(parserSource.includes('export{WorkerMessageHandler}'));
const parser =
	'"use strict";\n' +
	parserSource
		.replace('export{WorkerMessageHandler}', '')
		.replaceAll('import.meta.url', 'self.location.href');
const deferred = {
	pdf,
	renderer: await load('build/pdf.min.mjs'),
	parser,
	worker,
	quick: await load('wasm/quickjs-eval.wasm'),
	...(digits
		? {}
		: { writer: await read(resolve(root, 'node_modules/pdf-lib/dist/pdf-lib.esm.min.js')) }),
};
const tags = Object.entries(deferred)
	.map(([name, data]) => {
		const b64 = gzipSync(data, { level: 9 }).toString('base64');
		return `<script type="application/octet-stream" id="asset-${name}">${b64}</script>`;
	})
	.join('\n');
const notices = (
	await Promise.all(
		[
			...(digits
				? ['../pdf/NOTICE', '../pdf/LICENSE']
				: ['CREDITS.txt', resolve(root, 'LICENSE.fraunces'), resolve(root, 'LICENSE.pdf-lib.txt')]),
			resolve(root, 'LICENSE.geist'),
			pdfjs + 'LICENSE',
			pdfjs + 'wasm/LICENSE_QUICKJS',
			pdfjs + 'wasm/LICENSE_PDFJS_QUICKJS',
		].map(license),
	)
).join('\n\n');
const io = digits ? '' : (await source('documents.js')).trim();
const app = (await source('reader.js')).trim().replace('/*DOCUMENT_IO*/', () => io);
const style = (await source('reader.css')).replace(
	'@FONT@',
	(await read(resolve(root, font))).toString('base64'),
);
assert(!app.includes('</script>'));
const template = (await source('reader.html'))
	.replace(/<!--(voice|digits)-->([\s\S]*?)<!--\/\1-->/g, (_, target, block) =>
		target === mode ? block : '',
	)
	.replaceAll('@DOC@', name)
	.replace('@MODE@', mode);
assert(!template.includes('<!--'));
const page = template
	.replace('@HASH@', sha(app))
	.replace('@STYLE@', () => style)
	.replace('@LICENSES@', () => notices.replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
	.replace('@DATA@', () => tags)
	.replace('@APP@', () => app);
await writeFile(output, page);
console.log(name + '.pdf', pdf.length, 'bytes, SHA-256', createHash('sha256').update(pdf).digest('hex'));
console.log('Audio reader', Buffer.byteLength(page), 'bytes');
