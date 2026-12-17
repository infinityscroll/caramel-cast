// Build the speaker prefix that Caramel normally loads from voices.safetensors.
// This implements VoxCPM2's isolated reference mode, with Caramel's shorter
// stacks. Cloudy's first-layer value vectors exactly match IDs 103 and 104.
import { Program, UniformArena, view, rows, cols } from './gpu/gpu';
import type { AcousticModel, Stack, VoicePrefix } from './gpu/model';
import { checkPatches } from './card.ts';
import { bf16Bits } from './random.ts';

const REF_START = 103;
const REF_END = 104;

/** Same activity filter as Caramel's take ranker. */
export function timbre(latents: Float32Array): Float32Array {
	const powers: number[] = [];
	for (let i = 0; i < latents.length; i += 64) {
		let power = 0;
		for (let j = 0; j < 64; j++) power += latents[i + j] ** 2;
		powers.push(power);
	}
	const sorted = powers.slice().sort((a, b) => a - b);
	const floor = sorted[Math.ceil((powers.length - 1) * 0.25)];
	const mean = new Float32Array(64);
	for (let i = 0; i < powers.length; i++) {
		if (powers[i] < floor) continue;
		for (let j = 0; j < 64; j++) mean[j] += latents[64 * i + j];
	}
	const norm = Math.hypot(...mean) + 1e-8;
	return mean.map((x) => x / norm);
}

/**
 * One batched encoder pass, then the two causal passes. We only copy the four
 * finished key/value stacks to host memory. All scratch is freed before return.
 */
export async function compileVoice(m: AcousticModel, latents: Float32Array): Promise<VoicePrefix> {
	const n = checkPatches(latents);
	const len = n + 2;
	const { gpu: g, ops, cfg: c } = m;
	const h = m.base.hidden,
		e = m.encoder.hidden,
		p = c.patch_size;
	const special = await m.embed([REF_START, REF_END]);
	const owned: GPUBuffer[] = [];
	const arena = new UniformArena(g);
	const prog = new Program();
	function buffer(size: number, label: string) {
		const b = g.f32(size, label);
		owned.push(b);
		return b;
	}
	function scratch(stack: Stack, count: number, scores: number) {
		const s = m.scratch(stack, count, scores);
		owned.push(...Object.values(s));
		return s;
	}
	function cache(stack: Stack) {
		const layerSize = len * stack.kvh * 128;
		const layers = stack.layers.map(() => ({
			k: buffer(layerSize, 'voice_k'),
			v: buffer(layerSize, 'voice_v'),
		}));
		// Read each stack as one contiguous transfer.
		async function read(which: 'k' | 'v') {
			const merged = buffer(layerSize * layers.length, 'voice_read');
			const cmd = g.device.createCommandEncoder();
			layers.forEach((pair, i) =>
				cmd.copyBufferToBuffer(pair[which], 0, merged, i * layerSize * 4, layerSize * 4),
			);
			g.device.queue.submit([cmd.finish()]);
			return g.readF32(merged, layerSize * layers.length);
		}
		return { kv: { caches: layers, len, pos: 0, S: len }, read };
	}
	try {
		const base = cache(m.base),
			res = cache(m.residual);
		const source = buffer(latents.length, 'voice_input');
		g.write(source, 0, latents);
		const mixed = buffer(len * h, 'voice_mixed');
		g.write(mixed, 0, special.subarray(0, h));
		g.write(mixed, (len - 1) * h * 4, special.subarray(h));
		const seq = buffer(n * (p + 1) * e, 'voice_enc_input');
		const encoded = buffer(n * (p + 1) * e, 'voice_enc_output');
		const fused = buffer(len * h * 2, 'voice_fusion');
		const hidden = buffer(len * h, 'voice_base');
		const q = buffer(n * c.fsq_dim, 'voice_quantized');
		const residual = buffer(len * h, 'voice_residual');
		const encScratch = scratch(m.encoder, n * (p + 1), n * m.encoder.heads * (p + 1) ** 2);
		const lmScratch = scratch(m.base, len, m.base.heads * len * len);
		ops.withArena(arena, () => {
			// A separate [CLS, f0, f1, f2, f3] sequence per 160 ms patch.
			const tmp = buffer(n * p * e, 'voice_projected');
			ops.copy(prog, view(m.enc.special, 0), view(seq, (p + 1) * e), n, e);
			ops.linear(prog, view(source, c.feat_dim), m.enc.inProj, view(tmp, e), n * p);
			ops.copy(prog, view(tmp, p * e), view(seq, (p + 1) * e, e), n, p * e);
			m.recordStack(prog, m.encoder, view(seq, e), view(encoded, e), encScratch, {
				B: n,
				L: p + 1,
				rope: m.localRope,
				ropePos: 0,
				causal: false,
				past: 0,
			});
			const audio = rows(view(mixed, h), 1);
			ops.linear(prog, view(encoded, (p + 1) * e), m.encToLm, audio, n);
			const joined = view(fused, 2 * h);
			// Save audio embeddings in the second half *before* the in-place stack.
			// Sentinel rows have no audio and keep their zero-initialized second half.
			ops.copy(prog, audio, cols(rows(joined, 1), h), n, h);
			const common = { B: 1, L: len, ropePos: 0, causal: true, past: 0 };
			m.recordStack(prog, m.base, view(mixed, h), view(hidden, h), lmScratch, {
				...common,
				rope: m.lmRope,
				kv: base.kv,
			});
			// FSQ applies only to audio, never to the boundary text tokens.
			ops.copy(prog, view(hidden, h), joined, len, h);
			ops.linear(prog, rows(view(hidden, h), 1), m.fsqIn, view(q, c.fsq_dim), n, {
				act: 'fsq',
				fsqScale: c.fsq_scale,
			});
			ops.linear(prog, view(q, c.fsq_dim), m.fsqOut, rows(joined, 1), n);
			ops.linear(prog, joined, m.fusion, view(residual, h), len);
			m.recordStack(prog, m.residual, view(residual, h), view(hidden, h), lmScratch, {
				...common,
				rope: c.backbone.residual_no_rope ? null : m.lmRope,
				kv: res.kv,
			});
		});
		await prog.run(g);
		const [bk, bv, rk, rv] = await Promise.all([
			base.read('k'),
			base.read('v'),
			res.read('k'),
			res.read('v'),
		]);
		if (![bk, bv, rk, rv].every((a) => a.every(Number.isFinite)))
			throw new Error('Could not build the voice on this GPU.');
		return { len, bk, bv, rk, rv, vec: timbre(latents) };
	} finally {
		arena.destroy();
		for (const b of owned) g.release(b);
	}
}

/** Interop: a single speaker in Cloudy's voices.safetensors layout. */
export function exportPrefix(prefix: VoicePrefix, id = 'cast'): Uint8Array<ArrayBuffer> {
	if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || !prefix.vec || prefix.len < 6)
		throw new Error('Invalid voice profile.');
	const tensors: Record<string, unknown> = {};
	const arrays: Uint8Array[] = [];
	let offset = 0;
	for (const key of ['vec', 'bk', 'bv', 'rk', 'rv'] as const) {
		const data = prefix[key]!;
		const vector = key === 'vec';
		const shape = vector ? [64] : [key[0] === 'b' ? 14 : 4, 1, 2, prefix.len, 128];
		if (data.length !== shape.reduce((a, b) => a * b, 1))
			throw new Error('Inconsistent cache dimensions.');
		const bytes = new Uint8Array(data.length * (vector ? 4 : 2));
		const d = new DataView(bytes.buffer);
		data.forEach((x, i) => {
			if (vector) d.setFloat32(i * 4, x, true);
			else d.setUint16(i * 2, bf16Bits(x), true);
		});
		tensors[id + '.' + key] = {
			dtype: vector ? 'F32' : 'BF16',
			shape,
			data_offsets: [offset, offset + bytes.length],
		};
		offset += bytes.length;
		arrays.push(bytes);
	}
	const json = new TextEncoder().encode(JSON.stringify(tensors));
	const padded = Math.ceil(json.length / 8) * 8;
	const output = new Uint8Array(8 + padded + offset);
	const view = new DataView(output.buffer);
	view.setBigUint64(0, BigInt(padded), true);
	output.fill(32, 8, 8 + padded);
	output.set(json, 8);
	let i = 8 + padded;
	for (const arr of arrays) {
		output.set(arr, i);
		i += arr.length;
	}
	return output;
}
