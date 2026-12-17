import type { ByteSource } from './gpu/safetensors';

/**
 * Local WebKit documents can read a selected File on the page but lose
 * access to the Blob when cloned into a worker. Give the worker a port
 * for bounded reads of that file only. No paths, URLs or persistent copy.
 */
type Ticket = { name: string; size: number; port: MessagePort };
export type SelectedFile = File | Ticket;
type Query = { start: number; end: number; reply: MessagePort };

export function selection() {
	const hosts: MessagePort[] = [];
	const transfers: MessagePort[] = [];
	function send(file: SelectedFile): SelectedFile {
		if ('port' in file) throw new Error('This file already has an open reader.');
		const { port1, port2 } = new MessageChannel();
		hosts.push(port1);
		transfers.push(port2);
		port1.onmessage = async ({ data: { start, end, reply } }: MessageEvent<Query>) => {
			try {
				if (
					!Number.isSafeInteger(start) ||
					!Number.isSafeInteger(end) ||
					start < 0 ||
					end < start ||
					end > file.size
				)
					throw new Error('Model read out of bounds.');
				const data = await file.slice(start, end).arrayBuffer();
				reply.postMessage(data, [data]);
			} catch {
				reply.postMessage('Cannot read ' + file.name + '. Select the original file again.');
			} finally {
				reply.close();
			}
		};
		return { name: file.name, size: file.size, port: port2 };
	}
	return {
		send,
		transfers,
		close() {
			for (const port of hosts) port.close();
		},
	};
}

function viaPage(file: Ticket, start: number, end: number) {
	return new Promise<ArrayBuffer>((resolve, reject) => {
		const { port1, port2 } = new MessageChannel();
		const timeout = setTimeout(() => finish('Local file read timed out.'), 90000);
		function finish(data: ArrayBuffer | string) {
			clearTimeout(timeout);
			port1.close();
			if (typeof data === 'string') reject(new Error(data));
			else resolve(data);
		}
		port1.onmessage = (e) => finish(e.data);
		port1.onmessageerror = () => finish('Failed to read local model data.');
		file.port.postMessage({ start, end, reply: port2 }, [port2]);
	});
}

export function fileSource(file: SelectedFile, skip = 0): ByteSource {
	const size = file.size - skip;
	if (!Number.isSafeInteger(skip) || skip < 0 || size < 0)
		throw new Error('Incorrect file size for ' + file.name + '.');
	return {
		size,
		async read(offset, length) {
			if (
				!Number.isSafeInteger(offset) ||
				!Number.isSafeInteger(length) ||
				offset < 0 ||
				length < 0 ||
				offset + length > size
			)
				throw new Error('Model read out of bounds.');
			const start = offset + skip,
				end = start + length;
			const out = new Uint8Array(
				'port' in file ? await viaPage(file, start, end) : await file.slice(start, end).arrayBuffer(),
			);
			if (out.length !== length)
				throw new Error('Model file changed while reading. Load the weights again.');
			return out;
		},
	};
}
export async function readText(file: ByteSource) {
	return new TextDecoder().decode(await file.read(0, file.size));
}
