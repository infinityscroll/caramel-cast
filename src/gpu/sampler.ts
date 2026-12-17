import plan from '../fast.json';
import type { Program } from './gpu';
import type { Ops } from './ops';

// Fitted on Caramel-2's 16-step schedule. Each row mixes the initial noise,
// then pairs of (positive velocity, CFG correction) up to the current tick.
export const fastPlan:ReadonlyMap<number,readonly number[]> = new Map(
	plan.ticks.map((tick,i)=>[tick,plan.coefficients[i]]),
);
export const HISTORY_ROWS = 1 + 2 * fastPlan.size;

const update = /* wgsl */ `
struct Step { pos: u32, neg: u32, seq: u32, count: u32, weights: array<vec4f, 4> }
@group(0) @binding(0) var<uniform> step: Step;
@group(0) @binding(1) var<storage, read> vel: array<f32>;
@group(0) @binding(2) var<storage, read_write> x: array<f32>;
@group(0) @binding(3) var<storage, read_write> history: array<f32>;
var<workgroup> dots: array<vec2f, 256>;

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
  let b = group.x;
  let p = vel[(step.pos + b * step.seq) * 64u + i];
  let n = vel[(step.neg + b * step.seq) * 64u + i];
  dots[i] = vec2f(p * n, n * n);
  workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) {
    if (i < s) { dots[i] += dots[i + s]; }
    workgroupBarrier();
  }

  // Each lane owns one coordinate across all rows, for one patch.
  let base = b * ${HISTORY_ROWS}u * 256u + i;
  let index = b * 256u + i;
  if (step.count == 3u) { history[base] = x[index]; }
  history[base + (step.count - 2u) * 256u] = p;
  history[base + (step.count - 1u) * 256u] = n * (dots[0].x / (dots[0].y + 1e-8)) - p;
  var next = 0.0;
  for (var k = 0u; k < step.count; k++) {
    next += step.weights[k / 4u][k % 4u] * history[base + k * 256u];
  }
  x[index] = next;
}`;

/** Record a single fitted update in place of the ordinary Euler step. */
export function recordFast(
	ops: Ops, prog: Program, vel: GPUBuffer, x: GPUBuffer,
	history: GPUBuffer, row: readonly number[], batch: number, seq: number
) {
	const pos = seq - 4;
	const u = ops.arena.alloc([
		pos, pos + batch * seq, seq, row.length,
		...Array.from({ length: 16 }, (_, i) => ({ f: row[i] ?? 0 }))
	]);
	const label = 'flow_fast';
	const pipeline = ops.gpu.pipeline(update, label);
	const bindGroup = ops.gpu.bind(pipeline, [u, vel, x, history], label);
	prog.push({ pipeline, bindGroup, grid: [batch, 1, 1], label });
}
