// Public inference API. The transformer, Euler sampler and vocoder primitives in
// ./gpu come from khromov/caramel-2. See THIRD_PARTY.md.
import { Gpu } from './gpu/gpu';
import { alignWords, type WordMark } from './marks.ts';
import { AcousticModel, Generator, type CaramelConfig, type VoicePrefix } from './gpu/model';
import { Ops } from './gpu/ops';
import { openSafetensors } from './gpu/safetensors';
import { Vocoder, type VocoderStream } from './gpu/vocoder';
import { masterAudio } from './gpu/master';
import { HOP, RATE, PATCH, checkPatches } from './card.ts';
import { compileVoice, exportPrefix } from './prefix.ts';
import { noise } from './random.ts';
import { Tokenizer, tones, type Tone } from './tokenizer.ts';
import { readText } from './selected-file.ts';
import { prepareWeights, type LoadRequest, type Report } from './weights.ts';

const CUSTOM = '__card__';

export type Speaker = { stock: 'female' | 'male' } | { latents: Float32Array };

export type RenderRequest = {
	text: string;
	speaker: Speaker;
	tone?: Tone;
	seed?: number;
	direction?: string;
	/** Numeric schedules use Euler. 'fast' uses six calibrated flow evaluations. */
	steps?: number | 'fast';
};

export type RenderHooks = {
	signal?: AbortSignal;
	/** Successive 160 ms, mono, 48 kHz frames before final mastering. */
	onChunk?: (pcm: Float32Array, elapsedMs: number) => void;
};
export type Take = {
	marks: WordMark[];
	audio: Float32Array;
	latents: Float32Array;
	seed: number;
	steps: number | 'fast';
	seconds: number;
	firstChunkMs: number;
	totalMs: number;
};

export class Cast {
	private gpu: Gpu;
	private model: AcousticModel;
	private tokenizer: Tokenizer;
	private voc: VocoderStream;
	private gen?: Generator;
	private busy = false;
	private invalid = '';
	private last?: { data: Float32Array; prefix: VoicePrefix };

	private constructor(model: AcousticModel, tokenizer: Tokenizer, vocoder: Vocoder) {
		this.gpu = model.gpu;
		this.model = model;
		this.tokenizer = tokenizer;
		this.voc = vocoder.stream(4);
		this.gpu.device.lost.then(() => {
			this.invalid = 'The GPU session ended. Reload the model.';
		});
		this.gpu.device.addEventListener('uncapturederror', (e) => {
			this.invalid = e.error.message;
		});
	}

	static async load(
		request: LoadRequest,
		report: Report = () => {},
		signal = new AbortController().signal,
	): Promise<Cast> {
		if (!navigator.gpu)
			throw new Error('WebGPU unavailable. Use desktop Chrome or Edge on HTTPS or localhost.');
		const gpu = await Gpu.create(navigator.gpu);
		try {
			const weights = await prepareWeights(request, report, signal);
			const cfg = JSON.parse(await readText(weights.config)) as CaramelConfig;
			const tok = new Tokenizer(await readText(weights.tokenizer));
			const ops = new Ops(gpu);
			const [model, voices, voc] = await Promise.all(
				[weights.model, weights.voices, weights.vocoder].map((f) => openSafetensors(f)),
			);
			gpu.device.pushErrorScope('out-of-memory');
			gpu.device.pushErrorScope('validation');
			let bytes = 0;
			const am = await AcousticModel.load(
				gpu,
				ops,
				cfg,
				model,
				voices,
				weights.format,
				(loaded, total) => {
					bytes = total;
					report({
						phase: 'load',
						loaded,
						total: total + weights.vocoder.size,
						detail: 'Acoustic model',
					});
				},
				signal,
			);
			const decoder = await Vocoder.load(
				gpu,
				ops,
				voc,
				cfg.vocoder_rates,
				(n, total) =>
					report({ phase: 'load', loaded: bytes + n, total: bytes + total, detail: 'Vocoder' }),
				signal,
			);
			await gpu.device.queue.onSubmittedWorkDone();
			const invalid = await gpu.device.popErrorScope();
			const oom = await gpu.device.popErrorScope();
			if (oom) throw new Error('Insufficient GPU memory. Try the 8-bit model.');
			if (invalid) throw new Error('GPU validation failed. ' + invalid.message);
			signal.throwIfAborted();
			return new Cast(am, tok, decoder);
		} catch (e) {
			gpu.destroy();
			throw e;
		}
	}

	private async profile(data: Float32Array) {
		checkPatches(data);
		if (this.last?.data.length === data.length && data.every((v, i) => v === this.last!.data[i]))
			return this.last.prefix;
		const prefix = await compileVoice(this.model, data);
		this.last = { data: data.slice(), prefix };
		return prefix;
	}

	private check() {
		if (this.invalid) throw new Error(this.invalid);
	}
	private async exclusive<T>(run: () => Promise<T>) {
		this.check();
		if (this.busy) throw new Error('Wait for the current take to finish.');
		this.busy = true;
		try {
			return await run();
		} finally {
			this.busy = false;
		}
	}

	async exportVoice(latents: Float32Array, id = 'cast') {
		return this.exclusive(async () => exportPrefix(await this.profile(latents), id));
	}

	/** One take per call. Keep the same engine for repeated takes and speaker changes. */
	async render(request: RenderRequest, hooks: RenderHooks = {}): Promise<Take> {
		return this.exclusive(() => this.generate(request, hooks));
	}

	private async generate(req: RenderRequest, { signal, onChunk }: RenderHooks): Promise<Take> {
		const t0 = performance.now();
		const { model: m, gpu: g, voc } = this;
		const { speaker, text, tone = 'normal', seed = 697, steps = 10 } = req;
		signal?.throwIfAborted();
		if (steps !== 'fast' && (!Number.isInteger(steps) || steps < 4 || steps > 16))
			throw new Error('Use 4–16 flow steps or fast.');
		if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
			throw new Error('Choose a valid unsigned seed.');
		if (!Object.hasOwn(tones, tone)) throw new Error('Unknown tone.');
		const hint = req.direction?.trim() || tones[tone];
		if (hint.length > 180 || /[()]/.test(hint))
			throw new Error('Use a short voice direction without parentheses.');
		const prompt = this.tokenizer.withOffsets(text, hint);
		const { ids } = prompt;
		const key = 'latents' in speaker ? CUSTOM : 'caramel-2-' + speaker.stock;
		if ('latents' in speaker) m.voices.set(CUSTOM, await this.profile(speaker.latents));
		const { ref, prefixLen, cap, cacheLen } = m.limits(ids.length, key);
		const limit = Math.min(250, cap);
		if (prefixLen + limit >= m.cfg.max_length)
			throw new Error('Line too long. Split it into shorter sentences.');
		if (!this.gen || this.gen.cacheLen !== cacheLen || this.gen.steps !== steps) {
			this.gen?.destroy();
			this.gen = undefined;
			this.gen = new Generator(m, cacheLen, steps);
		}
		const gen = this.gen;
		await gen.buildTables();
		signal?.throwIfAborted();
		// Keep the full noise shape even when the user-facing length limit is
		// smaller. MLX's split counter layout depends on the requested shape.
		gen.setNoise(noise(seed, cap * PATCH));
		const pre = await gen.prefill(ids, key);
		g.release(pre.encOut);
		g.release(pre.resOut);
		voc.reset();
		const decode = voc.program(4);
		const samples = new Float32Array(limit * HOP);
		const frames: Float32Array[] = [];
		const scoreSize = gen.wordScores.size;
		const read = g.device.createBuffer({
			size: (HOP + 1) * 4 + scoreSize,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		let firstChunkMs = 0,
			n = 0;
		try {
			for (let i = 0; i < limit; i++) {
				this.check();
				signal?.throwIfAborted();
				m.ops.setPos(prefixLen + i, i);
				const cmd = g.device.createCommandEncoder();
				const flow = cmd.beginComputePass();
				gen.flowProgram.encode(flow);
				flow.end();
				cmd.copyBufferToBuffer(gen.x, 0, voc.lat, 0, PATCH * 4);
				const pass = cmd.beginComputePass();
				decode.encode(pass);
				pass.end();
				cmd.copyBufferToBuffer(gen.stopFlags, i * 4, read, 0, 4);
				cmd.copyBufferToBuffer(voc.audio, 0, read, 4, HOP * 4);
				// The prefill predicts patch zero. Each AR pass replaces the scores for the next one.
				cmd.copyBufferToBuffer(gen.wordScores, 0, read, (HOP + 1) * 4, scoreSize);
				const ar = cmd.beginComputePass();
				gen.arProgram.encode(ar);
				ar.end();
				g.device.queue.submit([cmd.finish()]);
				await read.mapAsync(GPUMapMode.READ);
				const buf = read.getMappedRange();
				const stop = new Uint32Array(buf, 0, 1)[0];
				samples.set(new Float32Array(buf, 4, HOP), i * HOP);
				frames.push(new Float32Array(buf, (HOP + 1) * 4).slice());
				read.unmap();
				signal?.throwIfAborted();
				const elapsed = performance.now() - t0;
				if (!i) firstChunkMs = elapsed;
				onChunk?.(samples.slice(i * HOP, (i + 1) * HOP), elapsed);
				if (i > 2 && stop === 1) {
					n = i + 1;
					break;
				}
			}
		} finally {
			read.destroy();
		}
		this.check();
		if (!n) throw new Error('This take ran past the limit. Try a shorter line or another seed.');
		const [latents, tail] = await Promise.all([
			g.readF32(gen.patches, n * PATCH),
			g.readF32(gen.wordScores, scoreSize / 4),
		]);
		frames.push(tail);
		const audio = masterAudio(samples.slice(0, n * HOP));
		signal?.throwIfAborted();
		let peak = 0;
		for (const x of audio) peak = Math.max(peak, Math.abs(x));
		if (!Number.isFinite(peak) || peak < 0.001)
			throw new Error('This take was silent or unstable. Try another seed.');
		const marks = alignWords(prompt, frames, audio, ref);
		return {
			audio,
			latents,
			marks,
			seed,
			steps,
			seconds: audio.length / RATE,
			firstChunkMs,
			totalMs: performance.now() - t0,
		};
	}

	destroy() {
		this.invalid = 'This session has ended.';
		this.gen?.destroy();
		this.model.ops.arena.destroy();
		this.gpu.destroy();
		this.last = undefined;
	}
}
