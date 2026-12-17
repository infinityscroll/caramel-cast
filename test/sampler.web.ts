import { Gpu, Program } from '../src/gpu/gpu';
import { Ops } from '../src/gpu/ops';
import { fastPlan, recordFast } from '../src/gpu/sampler';

export async function run() {
	const g = await Gpu.create(navigator.gpu);
	const ops = new Ops(g);
	const seq = 11;
	g.device.pushErrorScope('validation');
	let worst = 0;
	let dispatches = 0;
	for (const batch of [1, 2, 4]) {
		const x = g.f32(batch * 256);
		const history = g.f32(batch * 256 * 13);
		const vel = g.f32(batch * 2 * seq * 64);
		const programs = Array.from(fastPlan.values(), (row) => {
			const step = new Program();
			recordFast(ops, step, vel, x, history, row, batch, seq);
			return { step, row };
		});
		for (let patch = 0; patch < 3; patch++) {
			const noise = Float32Array.from({ length: batch * 256 }, (_, i) => Math.sin(2 * i + patch * 0.1));
			g.write(x, 0, noise);
			const data = Array.from({ length: batch }, (_, b) => [noise.slice(b * 256, (b + 1) * 256)]);
			for (const { step, row } of programs) {
				const vals = Float32Array.from({ length: batch * 2 * seq * 64 }, (_, i) =>
					patch === 1 && i >= batch * seq * 64 ? 0 : Math.cos(i * 29.4 + row.length + patch),
				);
				g.write(vel, 0, vals);
				await step.run(g);
				dispatches++;
				const actual = await g.readF32(x, batch * 256);
				for (let b = 0; b < batch; b++) {
					const start = (b * seq + 7) * 64;
					const neg = start + batch * seq * 64;
					const p = vals.subarray(start, start + 256),
						n = vals.subarray(neg, neg + 256);
					const dot = p.reduce((a, v, i) => a + v * n[i], 0);
					const norm = n.reduce((a, v) => a + v * v, 0);
					const basis = data[b];
					basis.push(
						p,
						n.map((v, i) => v * (dot / (norm + 1e-8)) - p[i]),
					);
					if (basis.length !== row.length) throw new Error('invalid basis');
					for (let i = 0; i < 256; i++) {
						const ref = row.reduce((a, w, k) => a + w * basis[k][i], 0);
						const err = Math.abs(actual[b * 256 + i] - ref);
						worst = Math.max(worst, err);
					}
				}
			}
		}
	}
	const error = await g.device.popErrorScope();
	if (error) throw new Error(error.message);
	if (!(worst < 3e-6)) throw new Error('WGSL disagrees with reference, max abs error ' + worst);
	console.log('shader ok', dispatches, 'dispatches; max abs error', worst);
	ops.arena.destroy();
	g.destroy();
}
