// Test the actual tarball and the TypeScript examples that ship inside it.
// Run with npm run test:sdk so npm_execpath points at the current npm CLI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const read = (p) => readFile(p, 'utf8');
const { name, version } = JSON.parse(await read('package.json'));
const archive = resolve('dist', name + '-' + version + '.tgz');
const dir = await mkdtemp(resolve('dist', 'consumer-'));
try {
	await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', private: true }));
	execFileSync(
		process.execPath,
		[
			process.env.npm_execpath,
			'install',
			archive,
			'--offline',
			'--ignore-scripts',
			'--no-audit',
			'--no-fund',
		],
		{ cwd: dir, stdio: 'inherit' },
	);
	const root = join(dir, 'node_modules', name);
	const doc = await read(join(root, 'README.md'));
	const examples = [...doc.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]);
	assert.equal(examples.length, 3);
	const files = examples.map((_, i) => join(dir, 'consumer' + i + '.mts'));
	for (const [i, text] of examples.entries()) await writeFile(files[i], text);
	for (const module of [ts.ModuleKind.NodeNext, ts.ModuleKind.ESNext]) {
		const program = ts.createProgram(files, {
			target: ts.ScriptTarget.ES2022,
			strict: true,
			noEmit: true,
			types: [],
			module,
			moduleResolution:
				module === ts.ModuleKind.NodeNext
					? ts.ModuleResolutionKind.NodeNext
					: ts.ModuleResolutionKind.Bundler,
		});
		const diagnostics = ts.getPreEmitDiagnostics(program);
		assert.equal(
			diagnostics.length,
			0,
			diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'),
		);
	}
	const entry = join(dir, 'entry.mjs');
	await writeFile(entry, "export * from 'caramel-cast';\n");
	const sdk = await import(pathToFileURL(entry).href);
	const bytes = await readFile('docs/captain.cast.wav');
	const card = await sdk.decodeCard(Uint8Array.from(bytes).buffer);
	assert.equal(card.name, 'Captain');
	assert.deepEqual(Buffer.from(await sdk.encodeCard(card)), bytes);
	const editable = await readFile('docs/saturn.take.wav');
	const take = await sdk.decodeTake(Uint8Array.from(editable).buffer);
	assert.deepEqual(Buffer.from(sdk.wav(take.audio)), await readFile('docs/saturn.wav'));
	assert.deepEqual(Buffer.from(await sdk.encodeCard(take.card)), bytes);
	assert.deepEqual(Buffer.from(await sdk.encodeTake(take, { permission: true })), editable);
	const clip = new Blob([bytes], { type: 'audio/wav' });
	const options = { name: 'Captain', permission: true };
	await assert.rejects(sdk.createCard(clip, { ...options, permission: false }), /permission/);
	await assert.rejects(sdk.createCard(clip, { ...options, name: 'a/b' }), /voice a name/);
	await assert.rejects(sdk.createCard(clip, { ...options, signal: AbortSignal.abort() }), {
		name: 'AbortError',
	});
	await assert.rejects(sdk.createCard(new Blob([new Uint8Array(16 * 1024 * 1024)]), options), /15 MB/);
	assert.throws(() => sdk.validateRecording(new Float32Array(32000)), /quiet/);
	await read(join(root, 'credits.txt'));
	assert.deepEqual(await readFile(join(root, 'cast.js')), await readFile('dist/cast.js'));
	console.log(
		'SDK passed. Installed offline, typed all three examples and round-tripped the Captain card and Saturn take.',
	);
} finally {
	await rm(dir, { recursive: true, force: true });
}
