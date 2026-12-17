import { HOP, PATCH, RATE, encodeCard, wav } from '../card.ts';
import {
	run,
	refresh,
	transfer,
	encoderReady,
	cancelled,
	gpuHelp,
	localEncoder,
	checkGPU,
} from './compute';
import { button, dialog, id, input, errorIn, swap } from './ui';
import { stop } from './playback';

const sampleRate = 16000;
const maxBytes = 15 * 1024 * 1024;
let audio: Float32Array | undefined;
let player: HTMLAudioElement | undefined;
let recorder: MediaRecorder | undefined;
let encoder: File | undefined;
let timer = 0;
let version = 0;
let recording = false;
let accept: (bytes: Uint8Array<ArrayBuffer>) => Promise<void>;
const modal = () => dialog('new-modal');
const canRecord = () => !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

function controls() {
	id('inputs').hidden = !!audio;
	id('clip').hidden = !audio;
	button('record').hidden = !canRecord();
	button('choose-recording').disabled = recording;
	button('create').disabled =
		!audio || !input('name').value.trim() || !input('rights').checked || recording;
	const saved = encoderReady();
	id('encoder-info').textContent = encoder
		? 'Using ' + encoder.name + ' from your device.'
		: saved
			? 'Your audio encoder is cached. No download needed.'
			: 'Get the 194 MB voice encoder from Hugging Face. Your browser will cache it. The speech model is separate.';
	id('pick-encoder').textContent = encoder ? 'Use browser cache or download' : 'Use a local encoder';
	button('create').textContent = encoder || saved ? 'Make voice card' : 'Download encoder and make card';
}

function endRecording() {
	if (recorder && recorder.state !== 'inactive') recorder.stop();
	recorder?.stream.getTracks().forEach((track) => track.stop());
	clearInterval(timer);
	recorder = undefined;
	recording = false;
	swap(button('record'), 'mic', 'Record a voice clip', 'Record');
}
function resetClip() {
	version++;
	endRecording();
	if (player) {
		player.pause();
		URL.revokeObjectURL(player.src);
		player = undefined;
	}
	audio = undefined;
	input('rights').checked = false;
	errorIn(modal());
	controls();
}
async function readClip(blob: Blob, name: string) {
	resetClip();
	const current = version;
	try {
		if (blob.size > maxBytes) throw new Error('Use a clip under 15 MB and 2–12 seconds long.');
		const ctx = new OfflineAudioContext(1, 1, sampleRate);
		const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
		if (version !== current) return;
		if (decoded.length < sampleRate * 2 || decoded.length > sampleRate * 12)
			throw new Error('Choose 2–12 seconds of clean speech from one person.');
		const data = new Float32Array(decoded.length);
		const channels = decoded.numberOfChannels;
		for (let ch = 0; ch < channels; ch++) {
			const x = decoded.getChannelData(ch);
			for (let i = 0; i < x.length; i++) data[i] += x[i] / channels;
		}
		let energy = 0,
			peak = 0;
		for (const n of data) {
			energy += n * n;
			peak = Math.max(peak, Math.abs(n));
		}
		if (!Number.isFinite(energy) || energy / data.length < 1e-7 || peak < 0.002)
			throw new Error('That clip is too quiet. Try another recording.');
		audio = data;
		const preview = await upsample(data, data.length * 3);
		if (version !== current) return;
		player = new Audio(URL.createObjectURL(new Blob([wav(preview)], { type: 'audio/wav' })));
		const set = (playing: boolean) =>
			swap(
				button('audition'),
				playing ? 'pause' : 'play',
				playing ? 'Pause recording' : 'Play recording',
			);
		player.onplay = () => set(true);
		player.onpause = () => set(false);
		set(false);
		id('clip-title').textContent = name;
		id('clip-length').textContent = decoded.duration.toFixed(1) + ' s';
		if (!input('name').value.trim()) input('name').focus();
		controls();
	} catch (e) {
		if (version === current) {
			audio = undefined;
			controls();
			errorIn(
				modal(),
				e instanceof DOMException ? 'Could not decode this audio. Try a short WAV file.' : e,
			);
		}
	}
}
async function upsample(input: Float32Array, length: number) {
	const ctx = new OfflineAudioContext(1, length, RATE);
	const source = ctx.createBufferSource();
	const buffer = ctx.createBuffer(1, input.length, sampleRate);
	buffer.getChannelData(0).set(input);
	source.buffer = buffer;
	source.connect(ctx.destination);
	source.start();
	return (await ctx.startRendering()).getChannelData(0);
}
async function record() {
	if (recording) {
		if (recorder) endRecording();
		else resetClip();
		controls();
		return;
	}
	resetClip();
	const current = version;
	let stream: MediaStream | undefined;
	try {
		recording = true;
		controls();
		swap(button('record'), 'stop', 'Cancel microphone request', 'Cancel');
		stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
		if (current !== version) {
			stream.getTracks().forEach((track) => track.stop());
			return;
		}
		const parts: Blob[] = [];
		const mic = new MediaRecorder(stream);
		recorder = mic;
		mic.ondataavailable = (e) => {
			if (e.data.size) parts.push(e.data);
		};
		mic.onstop = () => {
			mic.stream.getTracks().forEach((track) => track.stop());
			if (current === version) void readClip(new Blob(parts, { type: mic.mimeType }), 'Microphone');
		};
		mic.onerror = () => {
			resetClip();
			errorIn(modal(), 'Recording failed. Choose a file or try again.');
		};
		mic.start();
		const started = performance.now();
		timer = window.setInterval(() => {
			const elapsed = (performance.now() - started) / 1000;
			if (elapsed >= 11.75) {
				endRecording();
				controls();
				return;
			}
			swap(button('record'), 'stop', 'Stop recording', 'Stop · ' + elapsed.toFixed(1) + ' s');
		}, 100);
	} catch {
		stream?.getTracks().forEach((track) => track.stop());
		if (current === version) {
			resetClip();
			errorIn(modal(), 'Could not access the microphone. Check permission or choose a recording.');
		}
	}
}

async function make() {
	if (!audio || !input('rights').checked) return;
	const name = input('name').value.trim();
	if (!name || /[\p{Cc}\p{Cf}\p{Cs}\/\\]/u.test(name)) {
		errorIn(modal(), 'Choose a voice name without slashes or control characters.');
		return;
	}
	player?.pause();
	const pcm = audio;
	id('creation').hidden = true;
	const task = transfer(modal(), 'Creating voice card');
	try {
		const latents = await run<Float32Array>({ op: 'encode', pcm, local: encoder }, task);
		const samples = await upsample(pcm, (latents.length / PATCH) * HOP);
		const bytes = await encodeCard({ origin: 'recording', name, samples, latents });
		await accept(bytes);
		modal().close();
	} catch (e) {
		if (!cancelled(e)) errorIn(modal(), e);
	} finally {
		task.done();
		id('creation').hidden = false;
		await refresh();
		controls();
	}
}
export async function openRecording(file?: File) {
	stop();
	encoder = localEncoder();
	resetClip();
	controls();
	modal().showModal();
	const generation = version;
	id('creation').hidden = id('clip-guide').hidden = true;
	id('voice-gpu-check').hidden = false;
	const supported = await checkGPU();
	if (!modal().open || generation !== version) return;
	id('voice-gpu-check').hidden = true;
	id('creation').hidden = id('clip-guide').hidden = !supported;
	if (!supported) {
		errorIn(modal(), gpuHelp);
		return;
	}
	if (file) void readClip(file, file.name);
}
export function setupRecording(acceptCard: typeof accept) {
	accept = acceptCard;
	button('new').onclick = () => openRecording();
	button('choose-recording').onclick = () => input('recording').click();
	input('recording').onchange = () => {
		const f = input('recording').files?.[0];
		input('recording').value = '';
		if (f) void readClip(f, f.name);
	};
	button('record').onclick = () => void record();
	button('replace').onclick = resetClip;
	button('audition').onclick = () => {
		if (player?.paused) void player.play().catch((e) => errorIn(modal(), e));
		else player?.pause();
	};
	button('pick-encoder').onclick = () => {
		if (encoder) {
			encoder = undefined;
			controls();
		} else input('local-encoder').click();
	};
	input('local-encoder').onchange = () => {
		encoder = input('local-encoder').files?.[0];
		input('local-encoder').value = '';
		controls();
	};
	input('name').oninput = controls;
	input('rights').onchange = controls;
	button('create').onclick = () => void make();
	modal().onclose = () => {
		input('rights').checked = false;
		input('name').value = '';
		encoder = undefined;
		resetClip();
	};
}
