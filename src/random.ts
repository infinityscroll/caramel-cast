// Adapted to TypeScript from khromov/caramel-2's rng.rs. See THIRD_PARTY.md.
// MLX draws bfloat16 Gaussian noise from a split Threefry2x32 key.
const rotations = [
	[13, 15, 26, 6],
	[17, 29, 16, 24],
];

function bits(hi: number, lo: number, length: number) {
	const key = [hi, lo, hi ^ lo ^ 0x1bd11bda];
	const words = new Uint32Array(length);
	const half = Math.ceil(length / 2);
	for (let i = 0; i < half; i++) {
		let x = (i + hi) | 0;
		let y = ((i + half === length ? 0 : i + half) + lo) | 0;
		for (let k = 1; k <= 5; k++) {
			for (const r of rotations[(k - 1) & 1]) {
				x = (x + y) | 0;
				y = ((y << r) | (y >>> (32 - r))) ^ x;
			}
			x = (x + key[k % 3]) | 0;
			y = (y + key[(k + 1) % 3] + k) | 0;
		}
		words[i] = x;
		if (i + half < length) words[i + half] = y;
	}
	return words;
}

const f = Math.fround;
const tail = [
	3.03697567e-10, 2.93243101e-8, 1.22150334e-6, 2.84108955e-5, 3.93552968e-4, 3.02698812e-3,
	4.83185798e-3, -2.64646143e-1, 8.40016484e-1,
].map(f);
const center = [
	5.43877832e-9, 1.43285448e-7, 1.22774793e-6, 1.12963626e-7, -5.6153076e-5, -1.47697632e-4,
	2.31468678e-3, 1.15392581e-2, -2.32015476e-1, 8.86226892e-1,
].map(f);

function inverseErf(a: number) {
	const t = f(Math.log(f(1 - a * a)));
	let p = 0;
	for (const c of t < -6.125 ? tail : center) p = f(p * t + c);
	return f(a * p);
}

const scratch = new Float32Array(1);
const u = new Uint32Array(scratch.buffer);

export function bf16Bits(x: number) {
	scratch[0] = x;
	return (u[0] + 0x7fff + ((u[0] >>> 16) & 1)) >>> 16;
}

function roundBF(x: number) {
	u[0] = bf16Bits(x) << 16;
	return scratch[0];
}

export function noise(seed: number, length: number) {
	if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff)
		throw new RangeError('Use a seed from 0 to 4294967295.');
	const key = bits(0, seed, 4);
	const values = bits(key[2], key[3], length);
	const out = new Float32Array(length);
	const top = 1 - 2 ** -24;
	const scale = roundBF(Math.SQRT2);
	for (let i = 0; i < length; i++) {
		const s = f(Math.min(top, f(values[i]) / 2 ** 32) * 2 - top);
		out[i] = roundBF(scale * roundBF(inverseErf(s)));
	}
	return out;
}
