import test from 'node:test';
import assert from 'node:assert/strict';
import { selection, fileSource, readText } from '../src/selected-file.ts';

const local = new File(['unused:', 'speak 🎧'], 'model-fixture');

test('selected-file reads work directly and through the same port after verification', async () => {
	const bridge = selection();
	const ticket = structuredClone(bridge.send(local), { transfer: bridge.transfers });
	try {
		const direct = fileSource(local, 7);
		const handedOff = fileSource(ticket, 7);
		assert.equal(await readText(direct), 'speak 🎧');
		assert.equal(await readText(handedOff), 'speak 🎧');
		const ranges = await Promise.all([handedOff.read(2, 3), handedOff.read(0, 2), handedOff.read(0, 0)]);
		assert.deepEqual(
			ranges.map((bytes) => new TextDecoder().decode(bytes)),
			['eak', 'sp', ''],
		);
		// Rendering requests individual token rows again after the model has loaded.
		assert.equal(await readText(handedOff), 'speak 🎧');
	} finally {
		ticket.port.close();
		bridge.close();
	}
});

test('invalid model ranges fail without contacting the reader', async () => {
	const bridge = selection();
	const ticket = bridge.send(local);
	try {
		assert.throws(() => fileSource(ticket, -1), /Incorrect file size/);
		assert.throws(() => fileSource(local, local.size + 1), /Incorrect file size/);
		const file = fileSource(ticket, 7);
		for (const [i, n] of [
			[-1, 1],
			[1, -1],
			[file.size, 1],
			[0.25, 3],
			[1, NaN],
		])
			await assert.rejects(file.read(i, n), /bounds/);
	} finally {
		ticket.port.close();
		bridge.close();
	}
});
