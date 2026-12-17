// A single HTML file for people, and a browser ESM bundle for developers.
import { build, transform } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const root = 'src/app/';
const file = (path) => readFile(path, 'utf8');
const data = (path) => readFile(path, 'base64');
const font = (name) =>
	data('node_modules/@fontsource-variable/' + name + '/files/' + name + '-latin-wght-normal.woff2');
const hash = (text) => createHash('sha256').update(text).digest('base64');
const logo =
	'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><path d="M4 16v8M12 10v20M20 4v32M28 12v16M36 17v6" stroke="#f5551b" stroke-linecap="round" stroke-width="5.4"/></svg>';
const examples = await Promise.all(
	Object.entries({
		ada: 'Soft & airy',
		emil: 'Low & mellow',
		rue: 'Warm & clear',
		felix: 'Bright & direct',
	}).map(async ([name, description]) => ({
		name,
		description,
		card: await data('public/voices/' + name + '.cast.wav'),
		audio: await data('public/demos/' + name + '.wav'),
		...JSON.parse(await file('public/demos/' + name + '.json')),
	})),
);
const licenses = (
	await Promise.all(
		[
			'THIRD_PARTY.md',
			'NOTICE',
			'LICENSE',
			'LICENSE.noble',
			'LICENSE.pdf-lib.txt',
			'native/LICENSE.mlx',
			'LICENSE.geist',
			'LICENSE.fraunces',
		].map(file),
	)
).join('\n\n');
const options = {
	bundle: true,
	target: 'es2022',
	platform: 'browser',
	minify: true,
	legalComments: 'inline',
	charset: 'utf8',
};
async function inline(entry) {
	const result = await build({ ...options, entryPoints: [entry], format: 'iife', write: false });
	return result.outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script');
}
const [app, worker, template, sheet] = await Promise.all([
	inline(root + 'studio.ts'),
	inline('src/worker.ts'),
	file(root + 'index.html'),
	inline('src/sheet-worker.ts'),
]);
const css = (await transform(await file(root + 'studio.css'), { loader: 'css', minify: true })).code
	.replace('__GEIST__', await font('geist'))
	.replace('__FRAUNCES__', await font('fraunces'));
const replacements = {
	__ICON__: encodeURIComponent(logo),
	__MARK__: logo,
	'/*__STYLE__*/': css,
	__WORKER__: worker,
	__SHEET__: sheet,
	__APP__: app,

	__MEDIA__: JSON.stringify({ examples, licenses }).replaceAll('<', '\\u003c'),
};
// Hash the actual script body, including indentation in the source document.
const page = template
	.replace(/\r\n?/g, '\n')
	.replace(
		/__ICON__|__MARK__|\/\*__STYLE__\*\/|__SHEET__|__WORKER__|__APP__|__MEDIA__/g,
		(key) => replacements[key],
	);
const js = page.match(/<script>([\s\S]*?)<\/script>/)?.[1];
if (!js || !js.includes(app) || !page.includes('__DIGEST__'))
	throw new Error('Invalid studio script template.');
const html = page.replace('__DIGEST__', () => hash(js));
await mkdir('dist', { recursive: true });
await writeFile('dist/index.html', html);
if (process.argv.includes('--bundle')) await writeFile('docs/index.html', html);
await build({
	...options,
	format: 'esm',
	entryPoints: ['src/index.ts'],
	outfile: 'dist/cast.js',
	minify: false,
});
await writeFile('dist/credits.txt', licenses);
console.log(
	'Built dist/index.html (' + (Buffer.byteLength(html) / 1e6).toFixed(2) + ' MB) and dist/cast.js.',
);
if (process.argv.includes('--serve')) {
	const types = {
		'/': 'text/html',
		'/index.html': 'text/html',
		'/cast.js': 'text/javascript',
		'/credits.txt': 'text/plain',
	};
	const port = Number(process.env.PORT || 4173);
	const server = createServer(async (req, res) => {
		const key = req.url.split('?')[0];
		if (!Object.hasOwn(types, key) || !['GET', 'HEAD'].includes(req.method)) {
			res.writeHead(404);
			res.end();
			return;
		}
		res.setHeader('Content-Type', types[key] + '; charset=utf-8');
		res.setHeader('Cache-Control', 'no-store');
		res.setHeader('X-Content-Type-Options', 'nosniff');
		res.setHeader('X-Frame-Options', 'DENY');
		res.end(key === '/' || key === '/index.html' ? html : await readFile('dist' + key));
	});
	server.listen(port, '127.0.0.1', () =>
		console.log('Open http://127.0.0.1:' + server.address().port + '/'),
	);
}
