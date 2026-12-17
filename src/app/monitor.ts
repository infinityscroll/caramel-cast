import { RATE } from '../card.ts';
import { watchAudioClock } from './audio-clock';

/**
 * Schedule raw PCM on the Web Audio clock. Keep a three-frame cushion
 * at startup and rebuffer on slower devices. The final download always
 * uses the independently mastered take returned by the worker.
 */
export class Monitor {
	private context: AudioContext | undefined;
	private head = 0;
	private queue: Float32Array[] = [];
	private done?: () => void;
	private started = false;
	private unwatch?: () => void;
	private stopped = false;
	constructor() {
		try {
			this.context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
			void this.context.resume().catch(() => this.close());
		} catch {
			this.close();
		}
	}

	add(pcm: Float32Array) {
		if (this.stopped || !this.context) return;
		if (pcm.some((x) => !Number.isFinite(x))) {
			this.close();
			return;
		}
		this.queue.push(pcm);
		if (this.context.state !== 'running') return;
		if (this.queue.length >= 3 || this.head > this.context.currentTime + 0.012) this.schedule();
	}

	private schedule() {
		const ctx = this.context!;
		this.head = Math.max(ctx.currentTime + 0.025, this.head);
		for (const pcm of this.queue) {
			const node = ctx.createBufferSource();
			const buffer = ctx.createBuffer(1, pcm.length, RATE);
			buffer.getChannelData(0).set(pcm);
			node.buffer = buffer;
			node.connect(ctx.destination);
			node.start(this.head);
			if (!this.started) {
				this.unwatch = watchAudioClock(ctx, () => {
					// Don't make a finished render wait on a dead output device.
					// Let the standard preview try the mastered WAV instead.
					this.started = false;
					this.close();
				});
			}
			this.started = true;
			this.head += buffer.duration;
			const end = this.head;
			node.onended = () => {
				node.disconnect();
				if (this.head === end) this.done?.();
			};
		}
		this.queue = [];
	}
	async finish() {
		const ctx = this.context;
		if (this.stopped && this.started) return true;
		if (!ctx || !this.started || ctx.state !== 'running') return false;
		if (this.queue.length) this.schedule();
		const pending = this.head - ctx.currentTime;
		if (pending > 0)
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, pending * 1000 + 500);
				this.done = () => {
					clearTimeout(timer);
					resolve();
				};
			});
		this.close();
		return this.started;
	}
	close() {
		this.unwatch?.();
		this.unwatch = undefined;
		this.stopped = true;
		this.done?.();
		this.done = undefined;
		this.queue = [];
		void this.context?.close().catch(() => {});
		this.context = undefined;
	}
}
