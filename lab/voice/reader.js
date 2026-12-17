// SPDX-License-Identifier: Apache-2.0
// The audio-enabled PDF reader. This code contains no speech model or DSP.
(() => {
	'use strict';
	const original = '<!doctype html>\n' + document.documentElement.outerHTML;
	const $ = (id) => document.getElementById(id);
	const { body } = document;
	const line = $('line'),
		button = $('speak'),
		feedback = $('feedback'),
		seek = $('seek');
	const digits = body.dataset.reader === 'digits';
	const fieldName = digits ? 'digits' : 'line';
	const title = digits ? 'Digits' : 'Voice';
	const hz = digits ? 48000 : 24000,
		capacity = 1800 * 256;
	const examples = digits
		? ['314159', '007', '592846', '12345', '101']
		: [
				'I live inside a PDF. What should I say next?',
				'The last train to London leaves in 15 minutes.',
				'Please leave the blue envelope on the kitchen table.',
				'I have no mouth, but I can still read the fine print.',
				'Three little words. Bring more coffee.',
			];
	let objects, lib, data, vm, workerURL, writer, ctx, work, take, sound;
	let startTime = 0,
		offset = 0,
		raf = 0,
		active = -1,
		example = 0,
		timer,
		playbackTimer;
	let ticks = [],
		bars = [],
		lastWidth = 0;
	const root = 'https://infinityscroll.github.io/caramel-cast/voice.html';

	function decode(text) {
		if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
		const s = atob(text),
			bytes = new Uint8Array(s.length);
		for (let i = 0; i < bytes.length; i++) bytes[i] = s.charCodeAt(i);
		return bytes;
	}
	async function asset(name) {
		const packed = decode($('asset-' + name).textContent);
		const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
		return new Uint8Array(await new Response(stream).arrayBuffer());
	}
	function script(bytes) {
		return URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
	}
	function save(bytes, name, type) {
		const link = document.createElement('a');
		link.download = name;
		link.href = URL.createObjectURL(new Blob([bytes], { type }));
		document.body.append(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(link.href), 60000);
	}

	function report(text, phase = 'ready') {
		feedback.textContent = text;
		body.dataset.phase = phase;
	}
	function label(id, text) {
		button.querySelector('use').setAttribute('href', '#' + id);
		button.querySelector('span').textContent = text;
		button.dataset.symbol = id;
	}
	function count() {
		$('count').textContent = digits ? '1 to 6 digits' : line.value.length + ' / 140';
	}
	function home() {
		report(
			digits
				? 'Runs locally  ·  Caramel-2 output layer  ·  48 kHz'
				: 'Runs locally  ·  179,545 parameters  ·  24 kHz',
		);
	}
	function panel(open) {
		$('assets').hidden = !open;
		$('downloads').setAttribute('aria-expanded', String(open));
	}
	function controls() {
		const ready = Boolean(take);
		seek.disabled = !ready;
		$('saveWav').disabled = !ready;
		$('saveWav').title = ready ? 'Download this recording' : 'Speak first to generate a WAV';
		if (!digits)
			$('saveHint').textContent = ready
				? 'Keep this text, voice and WAV'
				: 'Keep your line and the model';
		$('info').hidden = !ready;
		if (!ready) $('details').hidden = true;
	}
	function stopWork() {
		clearTimeout(timer);
		if (work) work.terminate();
		work = null;
	}
	function detach() {
		clearTimeout(playbackTimer);
		cancelAnimationFrame(raf);
		if (sound) {
			sound.onended = null;
			sound.stop();
			sound.disconnect();
			sound = null;
		}
		$('follow').hidden = true;
		line.removeAttribute('aria-hidden');
	}

	function discard() {
		stopWork();
		detach();
		take = null;
		ticks = [];
		$('follow').replaceChildren();
		bars = [];
		offset = 0;
		seek.value = '0';
		label('sound', 'Speak');
		controls();
		count();
		home();
		paint();
	}

	// The original Digits document returns only audio and a receipt. Recover
	// word spans from its exact 48 kHz segment lengths and 60 ms gaps.
	function digitTimes(result, count) {
		const text = line.value.replace(/ /g, '');
		const sizes = [27840, 16320, 13920, 17280, 15840, 23040, 24480, 24960, 22080, 25920];
		let head = 0;
		const words = Array.from(text, (word) => {
			const start = head;
			const end = start + sizes[Number(word)];
			head = end + 2880;
			return { word, start: start / hz, end: end / hz };
		});
		if (result.split('/')[0].replace(/ /g, '') !== text || head - 2880 !== count)
			throw new Error('The digit count changed. Try again.');
		return words;
	}

	function pcmFrom(output) {
		const { pcm, marks, result } = output;
		if (!pcm || pcm.length > (capacity * 8) / 3 || pcm.length % 4)
			throw new Error('The PDF returned invalid audio.');
		if (!digits) {
			const digest = result.match(/#([0-9a-f]{8})$/)?.[1];
			let hash = 2166136261;
			for (let i = 0; i < pcm.length; i++) hash = Math.imul(hash ^ pcm.charCodeAt(i), 16777619);
			if (digest !== (hash >>> 0).toString(16).padStart(8, '0'))
				throw new Error('The audio fingerprint did not match.');
		}
		const bytes = decode(pcm);
		if (!bytes.length || bytes.length % 2 || bytes.length > capacity * 2)
			throw new Error('Invalid sample count.');
		const words = digits ? digitTimes(result, bytes.length / 2) : JSON.parse(marks);
		if (
			!Array.isArray(words) ||
			words.length > 140 ||
			!words.every(
				(w) =>
					typeof w?.word === 'string' &&
					w.word.length <= 140 &&
					Number.isFinite(w.start) &&
					Number.isFinite(w.end) &&
					w.start >= 0 &&
					w.end >= w.start &&
					w.end <= capacity / hz,
			)
		)
			throw new Error('Invalid word times.');
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const samples = new Float32Array(bytes.length / 2);
		for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
		return { bytes, samples, words, result, duration: samples.length / hz };
	}

	function wav(bytes) {
		const out = new Uint8Array(44 + bytes.length),
			v = new DataView(out.buffer);
		const set = (i, n, len = 4) => (len === 4 ? v.setUint32(i, n, true) : v.setUint16(i, n, true));
		const put = (i, text) => out.set(new TextEncoder().encode(text), i);
		put(0, 'RIFF');
		set(4, out.length - 8);
		put(8, 'WAVEfmt ');
		set(16, 16);
		set(20, 1, 2);
		set(22, 1, 2);
		set(24, hz);
		set(28, hz * 2);
		set(32, 2, 2);
		set(34, 16, 2);
		put(36, 'data');
		set(40, bytes.length);
		out.set(bytes, 44);
		return out;
	}

	function wave(width) {
		const size = Math.max(15, Math.round(width / 5));
		const raw = take.samples;
		bars = Array.from({ length: size }, (_, i) => {
			const a = Math.floor((i * raw.length) / size),
				b = Math.floor(((i + 1) * raw.length) / size);
			let power = 0;
			for (let j = a; j < b; j++) power += raw[j] * raw[j];
			return Math.min(1, 1.85 * Math.pow(power / (b - a), 0.25));
		});
		lastWidth = width;
	}
	const stamp = (seconds) => '0:' + String(Math.floor(seconds)).padStart(2, '0');
	const playhead = () =>
		sound ? Math.min(take.duration, Math.max(0, ctx.currentTime - startTime)) : offset;

	function paint() {
		const canvas = $('peaks'),
			w = canvas.clientWidth,
			h = canvas.clientHeight;
		if (!w || !h) return;
		const scale = Math.min(devicePixelRatio || 1, 3);
		const g = canvas.getContext('2d');
		const width = Math.round(w * scale),
			height = Math.round(h * scale);
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
		}
		g.setTransform(scale, 0, 0, scale, 0, 0);
		g.clearRect(0, 0, w, h);
		const t = playhead();
		if (take && (!bars.length || w !== lastWidth)) wave(w);
		const n = bars.length || Math.max(15, Math.round(w / 6));
		const fraction = take ? t / take.duration : 0;
		g.lineCap = 'round';
		g.lineWidth = Math.min(3, (w / n) * 0.65);
		const motion = work && !matchMedia('(prefers-reduced-motion: reduce)').matches;
		for (let i = 0; i < n; i++) {
			const v =
				bars[i] ?? (motion ? 0.37 * Math.pow(Math.sin(performance.now() / 270 - i * 0.15), 6) : 0);
			const x = ((i + 0.5) * w) / n,
				d = Math.max(0.08, v * h * 0.4);
			g.strokeStyle = take ? (i / n < fraction ? '#f45b25' : '#a7a299') : motion ? '#e68b5d' : '#cec9be';
			g.beginPath();
			g.moveTo(x, h / 2 - d);
			g.lineTo(x, h / 2 + d);
			g.stroke();
		}
		seek.value = String(fraction);
		seek.setAttribute(
			'aria-valuetext',
			take ? t.toFixed(2) + ' of ' + take.duration.toFixed(2) + ' seconds' : 'No audio yet',
		);
		$('clock').textContent = stamp(!take ? 0 : sound || offset > 0 ? t : take.duration);
		if (sound) {
			const index = take.words.findIndex((word) => word.start <= t && t < word.end);
			if (index !== active) {
				ticks[active]?.classList.remove('current');
				const elem = ticks[index];
				if (elem) {
					elem.classList.add('current');
					const box = $('follow'),
						top = elem.offsetTop;
					if (top < box.scrollTop || top + elem.offsetHeight > box.scrollTop + box.clientHeight - 12)
						box.scrollTop = Math.max(0, top - box.clientHeight * 0.33);
				}
				active = index;
			}
		}
	}
	function draw() {
		paint();
		if (sound || work) raf = requestAnimationFrame(draw);
	}

	function transcript() {
		const box = $('follow'),
			text = line.value.replace(/[\u2018\u2019]/g, "'");
		box.replaceChildren();
		let pos = 0;
		ticks = take.words.map((word) => {
			const at = text.indexOf(word.word, pos);
			if (at < 0) return null;
			box.append(line.value.slice(pos, at));
			const el = document.createElement('span');
			el.textContent = line.value.slice(at, at + word.word.length);
			el.onclick = (event) => {
				event.stopPropagation();
				jump(word.start);
			};
			box.append(el);
			pos = at + word.word.length;
			return el;
		});
		box.append(line.value.slice(pos));
	}
	function showReady(output, imported = false) {
		take = pcmFrom(output);
		bars = [];
		controls();
		transcript();
		$('details').textContent =
			'PDF output  ·  ' +
			take.result.replace(/\s+\/\s+/g, '  ·  ') +
			(digits
				? '\n48,000 Hz mono · 16-bit PCM · Caramel-2 vocoder'
				: '\n24,000 Hz mono · 16-bit PCM · FNV-1a over the PDF audio field') +
			'\n' +
			(imported
				? 'Restored from saved fields. No imported scripts ran.'
				: digits
					? 'Digits.pdf → Render digits → PDF.js sandbox → Web Audio'
					: 'Voice.pdf → Speak → PDF.js sandbox → Web Audio');
		offset = 0;
		label('play', 'Play');
		report(
			'Ready  ·  ' +
				take.duration.toFixed(2) +
				' s  ·  ' +
				take.samples.length.toLocaleString('en-US') +
				' samples',
		);
		paint();
	}
	function readyText() {
		return (
			take.duration.toFixed(2) +
			' s  ·  ' +
			take.samples.length.toLocaleString('en-US') +
			' samples  ·  ' +
			hz / 1000 +
			' kHz'
		);
	}
	function prepareSound() {
		try {
			ctx ||= new AudioContext({ latencyHint: 'interactive' });
			if (ctx.state !== 'running') ctx.resume().catch(() => {});
		} catch {
			/* Save WAV still works without a speaker. */
		}
	}
	function silent() {
		detach();
		label('play', 'Play');
		report('Audio ready. Press Play or save the WAV.', 'error');
		paint();
	}
	function play() {
		detach();
		if (!ctx) {
			silent();
			return;
		}
		if (offset >= take.duration - 0.002) offset = 0;
		try {
			const buffer = ctx.createBuffer(1, take.samples.length, hz);
			buffer.copyToChannel(take.samples, 0);
			const node = ctx.createBufferSource();
			node.buffer = buffer;
			node.connect(ctx.destination);
			node.onended = () => {
				if (node !== sound) return;
				node.disconnect();
				sound = null;
				detach();
				offset = take.duration;
				label('play', 'Replay');
				report(readyText());
				paint();
			};
			const now = ctx.currentTime;
			startTime = now - offset;
			node.start(0, offset);
			sound = node;
			ticks[active]?.classList.remove('current');
			active = -1;
			$('follow').scrollTop = 0;
			$('follow').hidden = false;
			label('pause', 'Pause');
			report('Playing  ·  ' + readyText());
			draw();
			playbackTimer = setTimeout(() => {
				if (sound === node && (ctx.state !== 'running' || ctx.currentTime - now < 0.02)) silent();
			}, 1250);
		} catch {
			silent();
		}
	}
	function jump(position) {
		offset = Math.min(take.duration, Math.max(0, position));
		if (sound) play();
		else {
			label('play', 'Play');
			paint();
		}
	}
	function pause() {
		offset = playhead();
		detach();
		label('play', 'Resume');
		report('Paused  ·  ' + readyText());
		paint();
	}
	function failure(message) {
		discard();
		report(message, 'error');
	}

	function speak() {
		if (work) {
			discard();
			report('Stopped. Change your text or press Speak.');
			return;
		}
		if (sound) {
			pause();
			return;
		}
		prepareSound();
		if (take) {
			play();
			return;
		}
		if (digits && !/^[0-9]{1,6}$/.test(line.value.replace(/ /g, ''))) {
			failure('Enter one to six digits. Spaces are fine.');
			line.focus();
			return;
		}
		if (!/[a-zA-Z0-9]/.test(line.value)) {
			failure('Enter a short line in English.');
			line.focus();
			return;
		}
		if (line.value.length > 140) {
			failure('Use at most 140 characters.');
			return;
		}
		const input = digits ? line.value.replace(/ /g, '') : line.value;
		const began = performance.now();
		report('Generating speech inside the PDF…', 'busy');
		label('stop', 'Stop');
		try {
			const w = (work = new Worker(workerURL));
			w.onerror = () => {
				if (work === w) failure('The PDF worker failed. Try a current desktop browser.');
			};
			w.onmessage = ({ data: output }) => {
				if (work !== w) return;
				stopWork();
				cancelAnimationFrame(raf);
				if (output.error) {
					failure(output.error);
					return;
				}
				try {
					showReady(output);
					$('details').textContent +=
						'\nReader time to audio  ·  ' + Math.round(performance.now() - began) + ' ms';
					play();
				} catch (e) {
					failure(e.message);
				}
			};
			w.postMessage({
				objects,
				line: input,
				tempo: digits ? 1 : Number($('tempo').value),
				pitch: digits ? 0 : Number($('pitch').value),
				size: data.length,
				assembly: vm,
			});
			timer = setTimeout(() => {
				if (work === w) failure('This took too long. Try a shorter line.');
			}, 90000);
			draw();
		} catch {
			failure('The worker could not start. Open the file in a current desktop browser.');
		}
	}

	function setInput(text, tempo = '1', pitch = '0') {
		if (typeof text !== 'string' || text.length > 140) throw new Error('Enter up to 140 characters.');
		if (!digits) {
			for (const [id, value] of [
				['tempo', tempo],
				['pitch', pitch],
			]) {
				const select = $(id);
				if (![...select.options].some((o) => o.value === String(value)))
					throw new Error('Unknown voice setting.');
				select.value = value;
			}
		}
		discard();
		line.value = text;
		count();
	}

	/*DOCUMENT_IO*/

	function bind() {
		line.addEventListener('input', discard);
		line.addEventListener('focus', () => {
			if (sound) pause();
		});
		line.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				button.focus();
				speak();
			}
		});
		button.onclick = speak;
		$('example').onclick = () =>
			setInput(examples[example++ % examples.length], $('tempo')?.value, $('pitch')?.value);
		if (!digits) $('tempo').onchange = $('pitch').onchange = discard;
		$('follow').onclick = () => {
			if (sound) pause();
			line.focus();
		};
		seek.oninput = () => {
			if (take) jump(Number(seek.value) * take.duration);
		};
		$('saveWav').onclick = () => {
			if (take) save(wav(take.bytes), title + '.wav', 'audio/wav');
		};
		$('downloads').disabled = false;
		$('downloads').onclick = () => panel($('assets').hidden);
		$('savePDF').onclick = () => save(data, title + '.pdf', 'application/pdf');
		$('saveApp').onclick = () => save(original, title + '.html', 'text/html');
		if (!digits) {
			$('saveCopy').onclick = askToSave;
			$('dismiss').onclick = () => $('export').close();
			$('confirm').onclick = async () => {
				$('confirm').disabled = true;
				try {
					await storePDF();
				} catch (e) {
					report(e.message, 'error');
				} finally {
					$('confirm').disabled = false;
					$('export').close();
				}
			};
			$('openPDF').onclick = () => $('selectPDF').click();
			$('selectPDF').onchange = () => {
				const file = $('selectPDF').files[0];
				$('selectPDF').value = '';
				if (file) restore(file).catch((e) => report(e.message, 'error'));
			};
		}
		document.addEventListener('click', (e) => {
			if (!e.target.closest('#downloads')) panel(false);
		});
		document.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') {
				panel(false);
				if (work) discard();
				else if (sound) pause();
			}
		});
		$('info').onclick = () => {
			$('details').hidden = !$('details').hidden;
		};
		new ResizeObserver(() => paint()).observe($('peaks'));
	}
	$('explain').onclick = () => $('help').showModal();
	$('close').onclick = () => $('help').close();
	$('help').onclick = (e) => {
		if (e.target === $('help') && e.target.getBoundingClientRect().top > e.clientY) $('help').close();
	};

	// Own each parser worker. This also avoids a cross-origin import wrapper when
	// an offline HTML file has an opaque origin. Never give the scripting VM a PDF
	// supplied by the user. Only this trusted document's widgets reach that VM.
	async function parsePDF(bytes, visit) {
		const port = new Worker(lib.GlobalWorkerOptions.workerSrc);
		const worker = new lib.PDFWorker({ port, verbosity: 0 });
		let abort;
		try {
			const task = lib.getDocument({
				worker,
				data: bytes,
				isEvalSupported: false,
				useWasm: false,
				useSystemFonts: true,
				stopAtErrors: true,
				verbosity: 0,
				disableWorkerRendering: true,
			});
			const watchdog = new Promise((_, reject) => {
				const fail = () => reject(new Error('The page could not be read.'));
				port.onerror = fail;
				abort = setTimeout(fail, 15000);
			});
			return await Promise.race([task.promise.then(visit), watchdog]);
		} finally {
			clearTimeout(abort);
			worker.destroy();
			port.terminate();
		}
	}

	async function start() {
		const [viewer, parser, runner, wasm, pdf] = await Promise.all(
			['renderer', 'parser', 'worker', 'quick', 'pdf'].map(asset),
		);
		data = pdf;
		vm = wasm;
		workerURL = script(runner);
		lib = await import(script(viewer));
		lib.GlobalWorkerOptions.workerSrc = script(parser);
		await parsePDF(data.slice(), async (doc) => {
			const page = await doc.getPage(1);
			objects = await doc.getFieldObjects();
			const input = objects.get(fieldName)[0],
				run = objects.get('run')[0];
			if (!run.actions.has('Mouse Up') || input.charLimit !== (digits ? 11 : 140))
				throw new Error('Unexpected PDF controls.');
			const viewport = page.getViewport({ scale: Math.max(2, Math.min(devicePixelRatio * 1.5, 3)) });
			const canvas = $('paper');
			canvas.width = Math.ceil(viewport.width);
			canvas.height = Math.ceil(viewport.height);
			await page.render({ canvas, viewport, annotationMode: lib.AnnotationMode.DISABLE }).promise;
		});
		const input = objects.get(fieldName)[0];
		$('opening').hidden = true;
		$('sheet').setAttribute('aria-busy', 'false');
		$('form').hidden = false;
		line.maxLength = input.charLimit;
		setInput(String(input.value));
		bind();
		if (!digits) applyLink();
	}
	start().catch((error) => {
		console.error(error);
		$('opening').querySelector('span').textContent =
			'Open ' + title + '.html in a current desktop browser.';
		report('Could not start the local PDF engine.', 'error');
	});
})();
