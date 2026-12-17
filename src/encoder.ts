import type { SelectedFile } from './selected-file.ts';
// VoxCPM2 AudioVAE encoder, re-expressed with existing WebGPU primitives.
// Reference: OpenBMB/VoxCPM audio_vae_v2.py (Apache-2.0). Only the mean
// projection is used. No sampling, ASR or training.
import { layout } from './encoder-layout';
import { Gpu, Program, UniformArena, view } from './gpu/gpu';
import { Ops, type Linear } from './gpu/ops';
import type { ByteSource } from './gpu/safetensors';
import { prepareEncoder, type Report } from './weights.ts';
import { checkPatches } from './card.ts';

export const INPUT_RATE = 16000;
export const MIN_SECONDS = 2;
export const MAX_SECONDS = 12;
const STRIDES = [2, 5, 8, 8];
const BLOCK = 2560; // Four 640-sample latent frames.

export function validateRecording(input: Float32Array) {
	if (input.length < MIN_SECONDS * INPUT_RATE || input.length > MAX_SECONDS * INPUT_RATE)
		throw new Error('Choose 2–12 seconds of clean speech from one speaker.');
	let energy = 0,
		peak = 0;
	for (const x of input) {
		energy += x * x;
		peak = Math.max(peak, Math.abs(x));
	}
	if (!Number.isFinite(energy) || energy / input.length < 1e-7 || peak < 0.002)
		throw new Error('The clip is too quiet or empty. Try a clearer recording.');
}

/** Normalized 1-D convolution. PyTorch stores [output, input, kernel].
 * Transpose to [output, kernel * input] and combine weight_g and weight_v.
 * Adjacent strided rows of the input overlap: no im2col expansion is needed.
 */
async function conv(
	get: (key: string) => Promise<Float32Array>,
	upload: (data: Float32Array) => GPUBuffer,
	key: string,
): Promise<Linear> {
	const [n, channels, width] = layout[key + '.weight_v'][2];
	const [v, g, b] = await Promise.all(
		['weight_v', 'weight_g', 'bias'].map((part) => get(key + '.' + part)),
	);
	const k = width * channels;
	const matrix = new Float32Array(v.length);
	for (let o = 0; o < n; o++) {
		const base = o * k;
		let norm = 0;
		for (let j = base; j < base + k; j++) norm += v[j] * v[j];
		const scale = g[o] / Math.sqrt(norm);
		for (let c = 0; c < channels; c++) {
			for (let i = 0; i < width; i++) matrix[base + i * channels + c] = v[base + c * width + i] * scale;
		}
	}
	return { fmt: 'f32', K: k, N: n, w: upload(matrix), bias: upload(b) };
}

async function runEncoder(
	g: Gpu,
	ops: Ops,
	source: ByteSource,
	pcm: Float32Array,
	report: Report,
	signal: AbortSignal,
) {
	const owned: GPUBuffer[] = [];
	const arena = new UniformArena(g);
	const alloc = (n: number) => {
		const b = g.f32(n, 'encoder');
		owned.push(b);
		return b;
	};
	const upload = (x: Float32Array) => {
		const b = alloc(x.length);
		g.write(b, 0, x);
		return b;
	};
	const get = async (name: string) => {
		signal.throwIfAborted();
		const [first, last] = layout[name];
		const data = await source.read(first, last - first);
		return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
	};
	const alpha = async (name: string) => upload(await get(name + '.alpha'));
	const layer = (key: string) => conv(get, upload, key);
	try {
		let t = Math.ceil(pcm.length / BLOCK) * BLOCK;
		// Largest activation is either stage zero or one. Reuse three buffers
		// through all four stages and release the entire encoder after import.
		const max = t * 128;
		const x = alloc(max),
			y = alloc(max),
			z = alloc(max + 8192);
		const zero = alloc(54 * 1024);
		const input = alloc(t + 6);
		g.write(input, 6 * 4, pcm);
		const first = await layer('block.0');
		let c = first.N;
		const init = new Program();
		ops.withArena(arena, () => ops.linear(init, view(input, 1), first, view(x, c), t));
		await init.run(g);

		// Copy a contiguous feature matrix after left padding. Four rows per
		// invocation keep the grid within 65535 workgroups for longer clips.
		const pad = (prog: Program, src: GPUBuffer, size: number) => {
			ops.copy(prog, view(zero, 0), view(z, 0), 1, size);
			ops.copy(prog, view(src, c * 4), view(z, c * 4, size), t / 4, c * 4);
		};
		for (let i = 0; i < STRIDES.length; i++) {
			report({ phase: 'load', loaded: i, total: 5, detail: 'Encoding voice' });
			const stride = STRIDES[i];
			const key = 'block.' + (i + 1) + '.block.';
			for (const [j, dil] of [1, 3, 9].entries()) {
				const block = key + j + '.block.';
				const [a0, depth, a2, point] = await Promise.all([
					alpha(block + '0'),
					layer(block + '1'),
					alpha(block + '2'),
					layer(block + '3'),
				]);
				const prog = new Program();
				ops.withArena(arena, () => {
					ops.snake(prog, x, y, t * c, c, a0);
					ops.dwconv(prog, y, zero, depth.w, depth.bias!, z, t, c, dil);
					ops.snake(prog, z, y, t * c, c, a2);
					ops.linear(prog, view(y, c), point, view(x, c), t, { acc: true });
				});
				await prog.run(g);
				signal.throwIfAborted();
			}
			const a = await alpha(key + '3');
			const down = await layer(key + '4');
			const prog = new Program();
			ops.withArena(arena, () => {
				ops.snake(prog, x, y, t * c, c, a);
				pad(prog, y, stride * c);
				ops.linear(prog, view(z, stride * c), down, view(x, down.N), t / stride);
			});
			await prog.run(g);
			c = down.N;
			t /= stride;
		}
		const mu = await layer('fc_mu');
		const proj = new Program();
		ops.withArena(arena, () => {
			pad(proj, x, 2 * c);
			ops.linear(proj, view(z, c), mu, view(y, mu.N), t);
		});
		await proj.run(g);
		const latents = await g.readF32(y, t * mu.N);
		checkPatches(latents);
		report({ phase: 'load', loaded: 5, total: 5, detail: 'Encoding voice' });
		return latents;
	} finally {
		arena.destroy();
		for (const b of owned) g.release(b);
	}
}

/** Generate a portable latent reference independently of the 1.1B TTS model. */
export async function encodeRecording(
	pcm: Float32Array,
	report: Report = () => {},
	signal = new AbortController().signal,
	local?: SelectedFile,
) {
	validateRecording(pcm);
	if (!navigator.gpu) throw new Error('WebGPU is required to encode a new recording.');
	const g = await Gpu.create(navigator.gpu);
	const ops = new Ops(g);
	try {
		const source = await prepareEncoder(report, signal, local);
		g.device.pushErrorScope('out-of-memory');
		g.device.pushErrorScope('validation');
		const out = await runEncoder(g, ops, source, pcm, report, signal);
		const invalid = await g.device.popErrorScope();
		const oom = await g.device.popErrorScope();
		if (oom) throw new Error('Insufficient GPU memory. Try a shorter clip.');
		if (invalid) throw new Error('Encoder GPU validation error. ' + invalid.message);
		return out;
	} finally {
		ops.arena.destroy();
		g.destroy();
	}
}
