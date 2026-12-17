// Stage the browser library as a local npm package. The standalone studio,
// model files, test fixtures and app internals do not belong in the package.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const dir = 'dist/sdk';
const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
if (config.error) throw Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
const program = ts.createProgram(['src/index.ts'], {
	...options,
	noEmit: false,
	declaration: true,
	emitDeclarationOnly: true,
	noEmitOnError: true,
	rootDir: process.cwd(),
	outDir: resolve(dir, 'types'),
});
const all = new Map();
const result = program.emit(undefined, (name, code) => all.set(resolve(name), code));
// The imported checkpoint JSON emits no declaration. Check diagnostics
// and require all referenced declaration files below.
const diagnostics = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics];
if (diagnostics.length)
	throw Error(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'));

// Follow the declaration graph from the public entry point. Use explicit
// ESM suffixes so NodeNext and bundler resolution see the same types.
const files = [];
async function include(file) {
	const source = all.get(file);
	if (!source) throw Error('Missing SDK type ' + file);
	const rel = relative(resolve(dir), file).split(sep).join('/');
	if (files.includes(rel)) return;
	files.push(rel);
	const deps = new Set();
	const body = source.replace(/(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/g, (_, open, spec, close) => {
		const name = spec.replace(/\.ts$/, '');
		deps.add(resolve(dirname(file), name + '.d.ts'));
		return open + name + '.js' + close;
	});
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, body);
	for (const dep of deps) await include(dep);
}
await include(resolve(dir, 'types/src/index.d.ts'));
for (const file of ['cast.js', 'credits.txt', 'LICENSE', 'NOTICE', 'README.md']) {
	const src =
		file === 'README.md'
			? 'docs/sdk.md'
			: file === 'cast.js' || file === 'credits.txt'
				? 'dist/' + file
				: file;
	await copyFile(src, dir + '/' + file);
	files.push(file);
}
const sdk = {
	name: pkg.name,
	version: pkg.version,
	license: pkg.license,
	private: true,
	description: 'Create, read and speak Caramel-2 voice cards with WebGPU.',
	type: 'module',
	main: './cast.js',
	types: './types/src/index.d.ts',
	exports: { '.': { types: './types/src/index.d.ts', import: './cast.js' } },
	sideEffects: false,
	files: files.sort(),
};
await writeFile(dir + '/package.json', JSON.stringify(sdk, null, 2) + '\n');
console.log('Staged ' + sdk.name + '@' + sdk.version + ' in ' + dir + '.');
