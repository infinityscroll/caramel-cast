// One manifest for the stock BF16 and the optional community INT8 checkpoint.
// All files, including local imports, pass the same size and SHA-256 checks.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { store, exclusive, type WeightStore } from './storage';
import checkpoints from '../models.json' with { type: 'json' };
import type { ByteSource } from './gpu/safetensors';
import { fileSource, type SelectedFile } from './selected-file.ts';

export type Format = 'bf16' | 'q8';
export type Progress = {
	phase: 'download' | 'verify' | 'load';
	loaded: number;
	total: number;
	detail: string;
};
export type Report = (event: Progress) => void;
type Weight = { name: string; size: number; hash: string; url: string; skip?: number };
const { shared, models } = checkpoints;
export const manifest = (format: Format) => [...shared, models[format]];
export const totalBytes = (format: Format) => manifest(format).reduce((n, f) => n + f.size, 0);

export async function cacheSize(format: Format | 'encoder') {
	const storage = await store();
	let total = 0;
	for (const f of format === 'encoder' ? [encoder] : manifest(format)) {
		const disk = await storage.read(f.hash);
		total += Math.min(f.size, disk.size);
	}
	return total;
}
export async function clearWeights() {
	await exclusive(async () => {
		await (await store()).clear();
	});
}

async function verified(spec: Weight, file: ByteSource, tick: (n: number) => void, signal: AbortSignal) {
	if (file.size !== spec.size) throw new Error(spec.name + ' has the wrong size for this checkpoint.');
	const hash = sha256.create();
	const block = 16 * 1024 * 1024;
	for (let offset = 0; offset < file.size; offset += block) {
		signal.throwIfAborted();
		const bytes = await file.read(offset, Math.min(block, file.size - offset));
		hash.update(bytes);
		tick(bytes.byteLength);
	}
	if (bytesToHex(hash.digest()) !== spec.hash)
		throw new Error(
			spec.name + ' failed verification. Use the pinned checkpoint or retry the download.',
		);
}

// Resume into the content-addressed store. The encoder begins in the
// middle of the VAE file, so HTTP offsets and stored offsets can differ.
async function download(
	dir: WeightStore,
	spec: Weight,
	progress: (n: number) => void,
	signal: AbortSignal,
) {
	const existing = await dir.read(spec.hash);
	if (existing.size === spec.size) {
		progress(existing.size);
		return existing;
	}
	let at = existing.size;
	if (at > spec.size) {
		await dir.remove(spec.hash);
		at = 0;
	}
	const skip = spec.skip ?? 0;
	const rangeStart = at + skip;
	const response = await fetch(spec.url, {
		signal,
		headers: rangeStart ? { Range: 'bytes=' + rangeStart + '-' } : {},
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
	});
	if (!response.ok || !response.body)
		throw new Error(
			'Download failed for ' + spec.name + ' (HTTP ' + response.status + '). Retry to resume.',
		);
	const reader = response.body.getReader();
	try {
		if (response.status === 200 && at) {
			await dir.remove(spec.hash);
			at = 0;
		}
		// Some caches ignore Range. Discard the unused decoder in that case.
		let discard = response.status === 200 ? skip : 0;
		if (response.status === 206) {
			const range = response.headers.get('Content-Range');
			if (
				range &&
				range !== 'bytes ' + rangeStart + '-' + (spec.size + skip - 1) + '/' + (spec.size + skip)
			)
				throw new Error('Unexpected checkpoint byte range.');
		}
		progress(at);
		const out = await dir.writer(spec.hash, at);
		try {
			for (;;) {
				signal.throwIfAborted();
				const { value, done } = await reader.read();
				if (done) break;
				const part = value.subarray(discard);
				discard = Math.max(0, discard - value.byteLength);
				if (!part.length) continue;
				if (at + part.byteLength > spec.size)
					throw new Error('Unexpected file size while downloading ' + spec.name);
				await out.append(part);
				at += part.byteLength;
				progress(at);
			}
		} finally {
			await out.close();
		}
		if (at !== spec.size) throw new Error('Download interrupted. Retry to resume ' + spec.name + '.');
	} finally {
		await reader.cancel().catch(() => {});
	}
	return dir.read(spec.hash);
}
export interface Weights {
	format: Format;
	config: ByteSource;
	tokenizer: ByteSource;
	voices: ByteSource;
	vocoder: ByteSource;
	model: ByteSource;
}
export interface LoadRequest {
	format: Format;
	files?: SelectedFile[];
}
/** No network requests are made if the caller supplies files. */
export async function prepareWeights(
	req: LoadRequest,
	report: Report,
	signal: AbortSignal,
): Promise<Weights> {
	const task = () => resolveWeights(req, report, signal);
	return req.files ? task() : exclusive(task, signal);
}
async function resolveWeights(req: LoadRequest, report: Report, signal: AbortSignal) {
	const local = req.files;
	const format =
		local?.find((f) => f.name === 'model.safetensors')?.size === models.q8.size
			? 'q8'
			: local
				? 'bf16'
				: req.format;
	const list = manifest(format);
	const dir = local ? null : await store();
	const total = totalBytes(format);
	let got = 0;
	const loaded: ByteSource[] = [];
	for (const spec of list) {
		signal.throwIfAborted();
		const f = dir
			? await download(
					dir,
					spec,
					(n) => report({ phase: 'download', loaded: got + n, total, detail: spec.name }),
					signal,
				)
			: local!.find((f) => f.name === spec.name);
		if (!f) throw new Error('Missing ' + spec.name + '. Select all five Caramel-2 files.');
		loaded.push('read' in f ? f : fileSource(f));
		got += f.size;
	}
	got = 0;
	for (let i = 0; i < list.length; i++) {
		const spec = list[i];
		try {
			await verified(
				spec,
				loaded[i],
				(n) => report({ phase: 'verify', loaded: (got += n), total, detail: spec.name }),
				signal,
			);
		} catch (e) {
			if (dir && !signal.aborted) await dir.remove(spec.hash).catch(() => {});
			throw e;
		}
	}
	const [config, tokenizer, voices, vocoder, model] = loaded;
	return { format, config, tokenizer, voices, vocoder, model };
}

// VoxCPM2's original FP32 encoder in safetensors format. Only the tail of
// the VAE file is needed, and we pin the digest of exactly that byte range.
export const encoder: Weight = { ...checkpoints.encoder, ...checkpoints.encoder.tail };
export async function prepareEncoder(report: Report, signal: AbortSignal, local?: SelectedFile) {
	const task = () => resolveEncoder(report, signal, local);
	return local ? task() : exclusive(task, signal);
}
async function resolveEncoder(report: Report, signal: AbortSignal, local?: SelectedFile) {
	const dir = local ? undefined : await store();
	const detail = 'Audio encoder';
	const total = encoder.size;
	const f = local
		? fileSource(local, local.size === total ? 0 : encoder.skip)
		: await download(
				dir!,
				encoder,
				(n) => report({ phase: 'download', loaded: n, total, detail }),
				signal,
			);
	let loaded = 0;
	try {
		await verified(
			encoder,
			f,
			(n) => report({ phase: 'verify', loaded: (loaded += n), total, detail }),
			signal,
		);
	} catch (e) {
		if (dir && !signal.aborted) await dir.remove(encoder.hash).catch(() => {});
		throw e;
	}
	return f;
}
