// SPDX-License-Identifier: Apache-2.0
// Appended to the pinned PDF.js sandbox and its QuickJS module in a dedicated
// worker. The only code admitted to the VM comes from our bundled PDF's fields.
self.window = self;

function render(objects, line, module, size) {
	const id = (name) => objects.get(name)?.[0].id;
	const digits = objects.has('digits');
	const sandbox = new Sandbox(self, module);
	const output = { pcm: '', marks: '', result: '' };
	const receive = ({ detail: event }) => {
		for (const key of Object.keys(output)) {
			if (event.id && event.id === id(key) && typeof event.value === 'string') output[key] = event.value;
		}
	};
	self.addEventListener('updatefromsandbox', receive);
	try {
		sandbox.create({
			objects,
			calculationOrder: null,
			appInfo: { platform: self.navigator.platform, language: self.navigator.language },
			docInfo: { actions: null, numPages: 1, URL: '', metadata: {}, info: {}, filesize: size },
		});
		// Use the same two events as a commit followed by a click in a PDF viewer.
		sandbox.dispatchEvent({
			id: id(digits ? 'digits' : 'line'),
			name: 'Keystroke',
			// Preserve leading zeros through PDF.js numeric field coercion.
			value: digits ? Array.from(line).join(' ') : line,
			willCommit: true,
			commitKey: 1,
		});
		sandbox.dispatchEvent({ id: id('run'), name: 'Mouse Up', value: '', page: 1 });
		if (!output.pcm) throw new Error(output.result || 'The PDF returned no samples.');
		if (output.pcm.length > 1228800 || output.marks.length > 16384) throw new Error('Line too long.');
		return output;
	} finally {
		self.removeEventListener('updatefromsandbox', receive);
		sandbox.nukeSandbox();
	}
}

self.onmessage = async ({ data: { objects, line, tempo, pitch, size, assembly } }) => {
	try {
		const module = await QuickJS({ wasmBinary: assembly, locateFile: (name) => name });
		if (objects.has('tempo')) {
			objects.get('tempo')[0].value = String(tempo);
			objects.get('pitch')[0].value = String(pitch);
		}
		self.postMessage(render(objects, line, module, size));
	} catch (e) {
		self.postMessage({ error: String(e?.message || e).slice(0, 150) });
	}
};
