// Model bytes are the only persistent state. Prefer OPFS on localhost/HTTPS.
// A worker in a file:// WebKit document cannot read structured-cloned
// Blobs. Use bounded IndexedDB byte blocks if OPFS is unavailable.
import { fileSource } from './selected-file.ts';
import type { ByteSource } from './gpu/safetensors';
const namespace = 'caramel-cast-v1';

export interface Writer {
	append(bytes: Uint8Array<ArrayBuffer>): void | Promise<void>;
	close(): void | Promise<void>;
}
export interface WeightStore {
	read(key: string): Promise<ByteSource>;
	writer(key: string, offset: number): Promise<Writer>;
	remove(key: string): Promise<void>;
	clear(): Promise<void>;
}

const opfs = (root: FileSystemDirectoryHandle, dir: FileSystemDirectoryHandle): WeightStore => ({
	async read(key) {
		try {
			return fileSource(await (await dir.getFileHandle(key)).getFile());
		} catch (e) {
			if ((e as DOMException).name === 'NotFoundError') return fileSource(new File([], key));
			throw e;
		}
	},
	async writer(key, at) {
		const handle = await dir.getFileHandle(key, { create: true });
		if (!('createSyncAccessHandle' in handle))
			throw new Error('This browser cannot save large files. Choose local files instead.');
		// This handle is worker-only. lib.dom includes only the window subset.
		const out = await (
			handle as FileSystemFileHandle & {
				createSyncAccessHandle(): Promise<{
					getSize(): number;
					truncate(size: number): void;
					write(src: Uint8Array, options: { at: number }): number;
					flush(): void;
					close(): void;
				}>;
			}
		).createSyncAccessHandle();
		try {
			if (out.getSize() !== at) throw new Error('Another tab changed the model. Try again.');
		} catch (e) {
			out.close();
			throw e;
		}
		return {
			append(bytes) {
				const n = out.write(bytes, { at });
				if (n !== bytes.byteLength)
					throw new Error('Could not save the entire model. Check free disk space.');
				at += n;
			},
			close() {
				try {
					out.flush();
				} finally {
					out.close();
				}
			},
		};
	},
	remove(key) {
		return dir.removeEntry(key);
	},
	clear() {
		return root.removeEntry(namespace, { recursive: true });
	},
});

let database: Promise<IDBDatabase> | undefined;
function openDatabase() {
	return new Promise<IDBDatabase>((resolve, reject) => {
		const req = indexedDB.open(namespace, 1);
		req.onupgradeneeded = () => req.result.createObjectStore('weights');
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

async function blocks(): Promise<WeightStore> {
	const db = await (database ??= openDatabase());
	function transaction<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) {
		return new Promise<T>((resolve, reject) => {
			const tx = db.transaction('weights', mode);
			const request = run(tx.objectStore('weights'));
			tx.oncomplete = () => resolve(request.result);
			tx.onabort = () => reject(tx.error ?? new Error('Unable to save the model.'));
		});
	}
	const range = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
	return {
		async read(key) {
			// The key stores the start offset. After cancellation and resume
			// a short block may also occur in the middle of the file.
			const keys = await transaction('readonly', (s) => s.getAllKeys(range(key)));
			const starts = keys.map((k) => (k as [string, number])[1]);
			const cache = new Map<number, Uint8Array>();
			const get = async (i: number) => {
				const saved = cache.get(i);
				if (saved) return saved;
				// Read early v1 Blob entries as well as the current byte arrays.
				const entry = await transaction<ArrayBuffer | Blob | undefined>('readonly', (s) =>
					s.get(keys[i]),
				);
				if (!entry) throw new Error('Model cache changed. Load the weights again.');
				const part = new Uint8Array(entry instanceof Blob ? await entry.arrayBuffer() : entry);
				if (cache.size >= 2) cache.delete(cache.keys().next().value!);
				cache.set(i, part);
				return part;
			};
			const last = starts.length - 1;
			const size = last < 0 ? 0 : starts[last] + (await get(last)).length;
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
					const result = new Uint8Array(length);
					let i = 0,
						done = 0;
					while (i < last && starts[i + 1] <= offset) i++;
					while (done < length) {
						const part = await get(i);
						const start = offset + done - starts[i];
						if (start < 0 || start >= part.length || starts[i] + part.length !== (starts[i + 1] ?? size))
							throw new Error('Incomplete model cache. Clear the cache and retry.');
						const take = Math.min(part.length - start, length - done);
						result.set(part.subarray(start, start + take), done);
						done += take;
						i++;
					}
					return result;
				},
			};
		},
		async writer(key, at) {
			const buffer = new Uint8Array(4 * 1024 * 1024);
			let used = 0;
			const flush = async () => {
				if (!used) return;
				const part = buffer.buffer.slice(0, used);
				used = 0;
				await transaction('readwrite', (s) => s.add(part, [key, at]));
				at += part.byteLength;
			};
			return {
				async append(bytes) {
					for (let i = 0; i < bytes.length;) {
						const n = Math.min(bytes.length - i, buffer.length - used);
						buffer.set(bytes.subarray(i, i + n), used);
						i += n;
						used += n;
						if (used === buffer.length) await flush();
					}
				},
				close: flush,
			};
		},
		async remove(key) {
			await transaction('readwrite', (s) => s.delete(range(key)));
		},
		async clear() {
			await transaction('readwrite', (s) => s.clear());
		},
	};
}

export async function store(): Promise<WeightStore> {
	// A window may implement getDirectory without synchronous writers.
	// Use IndexedDB for direct (main-thread) consumers of the ESM API.
	if (
		navigator.storage?.getDirectory &&
		typeof FileSystemFileHandle !== 'undefined' &&
		'createSyncAccessHandle' in FileSystemFileHandle.prototype
	) {
		try {
			const root = await navigator.storage.getDirectory();
			return opfs(root, await root.getDirectoryHandle(namespace, { create: true }));
		} catch (e) {
			if (
				!['SecurityError', 'NotAllowedError', 'UnknownError', 'NotSupportedError'].includes(
					(e as DOMException).name,
				)
			)
				throw e;
		}
	}
	try {
		return await blocks();
	} catch {
		throw new Error('Browser storage unavailable. Choose local files instead.');
	}
}

/** Keep two windows from writing the same partial checkpoint at once. */
export function exclusive<T>(task: () => Promise<T>, signal?: AbortSignal) {
	return navigator.locks ? navigator.locks.request(namespace, { signal }, task) : task();
}
