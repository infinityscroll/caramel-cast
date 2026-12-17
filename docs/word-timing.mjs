// Recompute the reported start-time differences from the archived browser run.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

const data = JSON.parse(readFileSync(new URL('./word-timing.json', import.meta.url)));
for (const row of data) {
	const words = row.text
		.replace(/<p:(200|500|900)>/g, ' ')
		.trim()
		.split(/\s+/);
	for (const key of ['startsMs', 'proportionalMs', 'referenceMs']) {
		assert.equal(row[key].length, words.length);
		assert.ok(
			row[key].every((t, i) => t >= 0 && t < row.seconds * 1000 && (!i || t >= row[key][i - 1])),
		);
	}
}
const results = [];
for (const group of ['all', 'stock', 'card']) {
	const rows = data.filter((r) => group === 'all' || (r.voice === 'Ada') === (group === 'card'));
	for (const key of ['startsMs', 'proportionalMs']) {
		const diff = rows.flatMap((r) => r[key].map((t, i) => Math.abs(t - r.referenceMs[i])));
		diff.sort((a, b) => a - b);
		const percentile = (p) => {
			const x = (diff.length - 1) * p;
			const f = x - Math.floor(x);
			return ((1 - f) * diff[Math.floor(x)] + f * diff[Math.ceil(x)]).toFixed(1);
		};
		results.push({
			group,
			key,
			words: diff.length,
			mean: (diff.reduce((a, b) => a + b) / diff.length).toFixed(1),
			median: percentile(0.5),
			p90: percentile(0.9),
			within100ms: diff.filter((ms) => ms <= 100).length,
			max: percentile(1),
		});
	}
}
console.table(results);
console.log('Audio seconds', data.reduce((sum, r) => sum + r.seconds, 0).toFixed(2));
console.log('Render seconds', (data.reduce((sum, r) => sum + r.renderMs, 0) / 1000).toFixed(2));
