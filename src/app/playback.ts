import { RATE, wav } from '../card.ts';
import { watchAudioClock } from './audio-clock';
import type { WordMark } from '../marks.ts';
import { button, id, element, clock, swap, input, notice, errorMessage } from './ui';

export type Track = { audio: Float32Array; marks: WordMark[]; text: string };
const player = document.createElement('audio');
const canvas = () => id<HTMLCanvasElement>('peaks');
let source = '',
	track: Track,
	animation = 0,
	after: (() => void) | undefined;
let peaks: number[] = [];
let active = -1;
let unwatch: (() => void) | undefined;
let playState = (playing: boolean) => {};
let color = '';

function data(samples: Float32Array, count: number) {
	const result: number[] = [];
	for (let i = 0; i < count; i++) {
		const start = Math.floor((samples.length * i) / count);
		const end = Math.floor((samples.length * (i + 1)) / count);
		let peak = 0;
		for (let s = start; s < end; s++) peak = Math.max(peak, Math.abs(samples[s]));
		result.push(peak);
	}
	const max = Math.max(0.001, ...result);
	return result.map((x) => (x / max) ** 0.6);
}
function bars(c: HTMLCanvasElement, signal: number[], progress: number, tone: string) {
	const ctx = c.getContext('2d')!;
	const scale = Math.min(window.devicePixelRatio || 1, 3);
	const w = c.clientWidth,
		h = c.clientHeight;
	if (!w || !h) return;
	if (c.width !== Math.round(w * scale) || c.height !== Math.round(h * scale)) {
		c.width = Math.round(w * scale);
		c.height = Math.round(h * scale);
	}
	ctx.setTransform(scale, 0, 0, scale, 0, 0);
	ctx.clearRect(0, 0, w, h);
	const width = w / signal.length;
	ctx.lineWidth = Math.max(1.5, width * 0.65);
	ctx.lineCap = 'round';
	for (let i = 0; i < signal.length; i++) {
		const x = (i + 0.5) * width,
			amp = Math.max(0.6, (signal[i] * (h - 5)) / 2);
		ctx.strokeStyle = x / w <= progress ? '#201f1e' : tone;
		ctx.beginPath();
		ctx.moveTo(x, h / 2 - amp);
		ctx.lineTo(x, h / 2 + amp);
		ctx.stroke();
	}
}
export function incoming(samples: Float32Array) {
	const c = id<HTMLCanvasElement>('live');
	bars(c, data(samples, Math.max(64, Math.floor(c.clientWidth / 5))), 0, color);
}

function position(seconds: number) {
	if (!track) return;
	const duration = track.audio.length / RATE;
	const progress = Math.max(0, Math.min(1, seconds / duration));
	id('current').textContent = clock(seconds);
	const seek = input('seek');
	seek.value = String(Math.round(progress * 1000));
	seek.setAttribute('aria-valuetext', seconds.toFixed(1) + ' of ' + duration.toFixed(1) + ' seconds');
	bars(canvas(), peaks, progress, color);
	const index = track.marks.findIndex((t) => t.start <= seconds && seconds < t.end);
	if (index !== active) {
		const words = id('words');
		words.children[active]?.classList.remove('bright');
		const word = words.children[index] as HTMLElement | undefined;
		if (word) {
			word.classList.add('bright');
			const a = word.getBoundingClientRect(),
				b = words.getBoundingClientRect();
			if (a.top < b.top || a.bottom > b.bottom) words.scrollTop += a.top - b.top;
		}
		active = index;
	}
}
function resize() {
	if (!track) return;
	peaks = data(track.audio, Math.max(10, Math.round(canvas().clientWidth / 4.6)));
	position(player.currentTime);
}
function sync() {
	position(player.currentTime);
	if (!player.paused) animation = requestAnimationFrame(sync);
}
function state(playing: boolean) {
	cancelAnimationFrame(animation);
	unwatch?.();
	unwatch = undefined;
	if (playing && !player.paused) {
		unwatch = watchAudioClock(player, () => {
			if (player.paused || player.ended) return;
			stop();
			notice(
				'Playback stalled. Check your audio output and press Play again. You can still save the audio.',
				10000,
			);
		});
	}
	swap(button('play'), playing ? 'pause' : 'play', playing ? 'Pause preview' : 'Play preview');
	playState(playing);
	sync();
}
export const isPlaying = () => !player.paused;
export function stop() {
	unwatch?.();
	unwatch = undefined;
	after = undefined;
	player.pause();
}
export async function play(onEnd?: () => void) {
	after = onEnd;
	if (player.ended) player.currentTime = 0;
	try {
		await player.play();
	} catch (e) {
		if ((e as Error).name !== 'AbortError') notice(errorMessage(e));
	}
}
export function toggle() {
	if (player.paused) void play();
	else stop();
}

export function showTrack(next: Track, tone: string, onPlay: (listening: boolean) => void) {
	stop();
	if (source) URL.revokeObjectURL(source);
	track = next;
	color = tone;
	playState = onPlay;
	source = URL.createObjectURL(new Blob([wav(next.audio)], { type: 'audio/wav' }));
	player.src = source;
	const words = id('words');
	words.replaceChildren();
	words.scrollTop = 0;
	active = -1;
	for (const mark of track.marks) {
		const el = element('button', 'word', mark.word);
		el.title = 'Play from ' + mark.start.toFixed(2) + ' s';
		el.tabIndex = words.childElementCount ? -1 : 0;
		el.onfocus = () => {
			const previous = words.querySelector<HTMLButtonElement>('button[tabindex="0"]');
			if (previous) previous.tabIndex = -1;
			el.tabIndex = 0;
		};
		el.onkeydown = (event) => {
			let target: Element | null;
			switch (event.key) {
				case 'ArrowLeft':
					target = el.previousElementSibling;
					break;
				case 'ArrowRight':
					target = el.nextElementSibling;
					break;
				case 'Home':
					target = words.firstElementChild;
					break;
				case 'End':
					target = words.lastElementChild;
					break;
				default:
					return;
			}
			event.preventDefault();
			if (target instanceof HTMLButtonElement) target.focus();
		};
		el.onclick = () => {
			player.currentTime = mark.start;
			void play();
		};
		words.append(el, document.createTextNode(' '));
	}
	if (!track.marks.length) words.textContent = track.text;
	id('duration').textContent = clock(Math.round(next.audio.length / RATE));
	state(false);
	resize();
}

export function setupPlayback() {
	player.addEventListener('playing', () => state(true));
	player.addEventListener('pause', () => {
		if (player.paused) state(false);
	});
	player.addEventListener('ended', () => {
		if (!player.ended) return;
		const fn = after;
		after = undefined;
		player.currentTime = 0;
		state(false);
		fn?.();
	});
	button('play').onclick = toggle;
	input('seek').oninput = () => {
		const time = (Number(input('seek').value) * track.audio.length) / (RATE * 1000);
		player.currentTime = time;
		position(time);
	};
	new ResizeObserver(resize).observe(canvas());
}
