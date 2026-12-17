/** Native word timing for Caramel-2. No waveform recognizer or second model pass.
 *  These are estimated display intervals for the script, not transcriptions. */
import { HOP, RATE } from './card.ts';
import type { TimedPrompt } from './tokenizer.ts';

export type WordMark = { word: string; start: number; end: number };

// Median lead in seconds of the four base-LM attention heads in gpu/model.ts.
// In order: (10,6), (11,4), (12,0), (12,14). A patch covers 160 ms.
const leads = [0.144, 0.138, 0.12, 0.015];
const patch = HOP / RATE;

/**
 * A cut between two words shifts one patch later. Its mismatch cost changes
 * by (attention to the right) minus (attention to the left). Average the
 * candidate cut times under softmax(-cost), then take the median over heads.
 */
export function onsets(prompt: TimedPrompt, frames: Float32Array[], ref: number): number[] {
	const { positions, ids } = prompt;
	const trim = Math.max(0, positions[0] - 1);
	const times = positions.map(() => [] as number[]);
	const mass = new Float64Array(ids.length + 1);
	for (let h = 0; h < leads.length; h++) {
		const costs = positions.map(() => new Float64Array(frames.length + 1));
		for (let f = 0; f < frames.length; f++) {
			const scores = frames[f];
			const offset = h * (scores.length / leads.length) + ref;
			let peak = -Infinity;
			for (let t = trim; t < ids.length; t++) peak = Math.max(peak, scores[offset + t]);
			for (let t = trim; t < ids.length; t++) {
				mass[t + 1] = mass[t] + Math.exp((scores[offset + t] - peak) / 0.8);
			}
			for (let w = 1; w < positions.length; w++) {
				const row = costs[w];
				row[f + 1] = row[f] + 1 - 2 * (mass[positions[w]] / mass[ids.length]);
			}
		}
		for (let w = 1; w < positions.length; w++) {
			const row = costs[w];
			const best = Math.min(...row);
			let weighted = 0,
				sum = 0;
			for (let i = 0; i < row.length; i++) {
				const p = Math.exp(best - row[i]);
				sum += p;
				weighted += (i - 0.5) * p;
			}
			times[w].push((weighted / sum) * patch + leads[h]);
		}
	}
	return times.map((row, i) => {
		if (i === 0) return 0;
		row.sort((a, b) => a - b);
		return (row[1] + row[2]) / 2;
	});
}

/** Least-squares nondecreasing fit. Subtract the minimum spacing first. */
function ordered(starts: number[], left: number, right: number): number[] {
	const step = Math.min(0.045, (right - left) / starts.length);
	const blocks: { mean: number; length: number }[] = [];
	for (let i = 0; i < starts.length; i++) {
		let mean = starts[i] - i * step;
		let length = 1;
		while (blocks.length && blocks[blocks.length - 1].mean > mean) {
			const prev = blocks.pop()!;
			mean = (prev.mean * prev.length + mean * length) / (prev.length + length);
			length += prev.length;
		}
		blocks.push({ mean, length });
	}
	const result: number[] = [];
	for (const block of blocks) {
		const base = Math.max(left, Math.min(right - starts.length * step, block.mean));
		for (let i = 0; i < block.length; i++) result.push(base + result.length * step);
	}
	return result;
}

/** Detect sustained gaps using a 10 ms power envelope on the mastered waveform. */
function speech(audio: Float32Array) {
	const hop = RATE / 100;
	const power = new Float64Array(Math.ceil(audio.length / hop));
	for (let i = 0; i < audio.length; i++) power[Math.floor(i / hop)] += audio[i] ** 2 / hop;
	const sorted = power.slice().sort();
	const p = (power.length - 1) * 0.9;
	const frac = p - Math.floor(p);
	const p90 = sorted[Math.floor(p)] * (1 - frac) + sorted[Math.ceil(p)] * frac;
	const floor = Math.max(1e-9, 0.004 * p90);
	const gaps: [number, number][] = [];
	let first = -1,
		last = -1;
	for (let i = 0; i < power.length; i++) {
		if (power[i] <= floor) continue;
		if (first === -1) first = i;
		else if (i - last >= 12) gaps.push([(last + 1) / 100, i / 100]);
		last = i;
	}
	const left = Math.max(first, 0) / 100;
	const right = Math.min(audio.length / RATE, last < 0 ? Infinity : (last + 1) / 100);
	return { left, right, gaps };
}

/** Each frame contains four attention rows. Skip the cached voice prefix. */
export function alignWords(
	prompt: TimedPrompt,
	frames: Float32Array[],
	audio: Float32Array,
	ref: number,
): WordMark[] {
	const { words } = prompt;
	if (!words.length) return [];
	const guesses = onsets(prompt, frames, ref);
	let { left, right, gaps } = speech(audio);
	// Keep millisecond cue boundaries distinct even on a clipped take.
	if (right - left < words.length / 1000) {
		left = 0;
		right = audio.length / RATE;
		gaps = [];
	}
	guesses[0] = left;
	for (const [a, b] of gaps) {
		// Correct early attention changes near the start of a long pause.
		const i = guesses.findLastIndex((t) => a - patch / 2 <= t && t <= b + patch / 2);
		if (i > 0) guesses[i] = b;
	}
	const starts = ordered(guesses, left, right);
	const ends = [...starts.slice(1), right];
	const step = Math.min(0.045, (right - left) / words.length);
	for (const [a, b] of gaps) {
		const i = ends.findIndex((t) => t >= b - 0.055);
		if (i >= 0 && starts[i] + step <= a && a <= ends[i] && ends[i] <= b + 0.1) ends[i] = a;
	}
	const seconds = (t: number) => Math.round(t * 1000) / 1000;
	return words.map((word, i) => ({ word, start: seconds(starts[i]), end: seconds(ends[i]) }));
}

/** Choose the lowest-cost sequence of readable lines. A greedy split can
 * strand the final word on screen for a fraction of a second. */
function phraseEnds(marks: readonly WordMark[]) {
	const joins = /^(a|an|and|at|but|by|for|from|in|just|of|on|or|the|to|when|while|with)$/i;
	const costs = new Float64Array(marks.length + 1);
	const ends = new Uint32Array(marks.length);
	for (let i = marks.length - 1; i >= 0; i--) {
		costs[i] = Infinity;
		ends[i] = i;
		let width = -1;
		for (let j = i; j < marks.length && j < i + 8; j++) {
			const mark = marks[j],
				next = marks[j + 1];
			width += mark.word.length + 1;
			const duration = mark.end - marks[i].start;
			if (j > i && (width > 42 || duration > 5)) break;
			const pause = next ? next.start - mark.end : 0;
			let natural = pause;
			if (/[,;:—]["”']?$/.test(mark.word)) natural = 0.5;
			else if (joins.test(mark.word)) natural = -0.4;
			else if (next && joins.test(next.word)) natural = 0.25;
			// Prefer even widths, pauses, and at least one second to read.
			const cost =
				costs[j + 1] + 1 + ((42 - width) / 42) ** 2 + 2 * Math.max(0, 1 - duration) ** 2 - natural;
			if (cost < costs[i]) {
				ends[i] = j;
				costs[i] = cost;
			}
			if (pause >= 0.45 || /[.?!…]["”']?$/.test(mark.word)) break;
		}
	}
	return ends;
}

/** Group a take into readable phrases. Karaoke adds WebVTT inline word times. */
export function subtitles(
	marks: readonly WordMark[],
	format: 'srt' | 'vtt' | 'karaoke' = 'vtt',
): string {
	const srt = format === 'srt';
	if (srt && !marks.length) return '';
	const lines: string[] = srt ? [] : ['WEBVTT', ''];
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	function stamp(t: number) {
		const ms = Math.round(t * 1000);
		return (
			pad(Math.floor(ms / 3600000)) +
			':' +
			pad(Math.floor(ms / 60000) % 60) +
			':' +
			pad(Math.floor(ms / 1000) % 60) +
			(srt ? ',' : '.') +
			pad(ms % 1000, 3)
		);
	}
	const ends = phraseEnds(marks);
	let index = 1;
	for (let first = 0; first < marks.length; first = ends[first] + 1) {
		const i = ends[first],
			mark = marks[i];
		const text = marks
			.slice(first, i + 1)
			.map(({ start, word }, j) => {
				const tag = format === 'karaoke' && j > 0 ? '<' + stamp(start) + '>' : '';
				// FFmpeg passes literal ampersands through SubRip.
				const text = srt ? word : word.replaceAll('&', '&amp;');
				return tag + text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
			})
			.join(' ');
		lines.push(String(index++), stamp(marks[first].start) + ' --> ' + stamp(mark.end), text, '');
	}
	return lines.join('\n') + '\n';
}
