// Exercise the shipped, self-contained engine without Node globals in its realm.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");

function load(file) {
  const src = readFileSync(file, "utf8");
  assert.match(src, /^[\x09\x0a\x0d\x20-\x7e]*$/);
  const ctx = {};
  vm.runInNewContext(src, ctx, {
    codeGeneration: { strings: false, wasm: false },
  });
  assert.deepEqual(Object.keys(ctx), ["TinyVoice"]);
  return ctx.TinyVoice;
}
const runtime = load(join(__dirname, "tiny.js"));
const text = "Hello world.";
const baseline = runtime.speak(text);
const faster = runtime.speak(text, { rate: 1.3 });
const pitched = runtime.speak(text, { pitch: 3 });
assert.ok(faster.pcm.length < baseline.pcm.length);
assert.ok(baseline.pcm.some((v) => v > 2000));
assert.equal(pitched.pcm.length, baseline.pcm.length);
assert.notDeepEqual(pitched.pcm, baseline.pcm);
assert.deepEqual(runtime.speak(text), baseline);
for (const invalid of [null, {}, "", "???", "a".repeat(241), "9".repeat(240)]) {
  assert.throws(() => runtime.speak(invalid));
}
for (const bad of [
  { rate: 0 },
  { pitch: -6 },
  { rate: NaN },
  { pitch: "3" },
  { rate: Infinity },
]) {
  assert.throws(() => runtime.speak(text, bad));
}
const numeric = runtime.phonemes("Call 3.14 now.");
assert.equal(numeric.words.length, 3);
assert.deepEqual(
  numeric.ids,
  runtime.phonemes("Call three point one four now.").ids,
);
for (const entry of [
  "Phiroxyz",
  "constructor",
  "PDF",
  "I can't wait!",
  "It’s time.",
]) {
  const { ids } = runtime.phonemes(entry);
  assert.ok(ids.every((n) => Number.isInteger(n) && n > 0 && n < 228));
  assert.equal(ids[0], 1);
  assert.equal(ids[ids.length - 1], 2);
}

function check(voice, line) {
  const out = voice.speak(line);
  const { pcm, words, sampleRate } = out;
  assert.equal(sampleRate, 24000);
  assert.equal(Object.prototype.toString.call(pcm), "[object Int16Array]");
  assert.ok(pcm.length && pcm.length % 256 === 0);
  assert.ok(pcm.some((v) => v > 512));
  assert.ok(words.length);
  let end = 0;
  for (const w of words) {
    assert.ok(end <= w.start && w.start < w.end && w.end <= pcm.length / 24000);
    end = w.end;
  }
  return out;
}

const arg = process.argv[2];
if (arg) {
  const ref = load(arg);
  const lines = JSON.parse(
    readFileSync(join(__dirname, "eval", "prompts.json")),
  );
  const hash = createHash("sha256");
  let samples = 0,
    changes = 0,
    max = 0;
  for (const line of lines) {
    const a = check(runtime, line),
      b = check(ref, line);
    assert.equal(JSON.stringify(a.words), JSON.stringify(b.words));
    assert.equal(a.pcm.length, b.pcm.length);
    for (let j = 0; j < a.pcm.length; j++) {
      const delta = Math.abs(a.pcm[j] - b.pcm[j]);
      if (delta) changes++;
      max = Math.max(max, delta);
    }
    samples += a.pcm.length;
    hash.update(a.pcm);
  }
  assert.ok(max <= 1, "Sample drift larger than one PCM quantization step");
  console.log({
    lines: lines.length,
    samples,
    changes,
    max,
    sha256: hash.digest("hex"),
  });
}
check(runtime, "It is 15 minutes past noon.");
console.log("TinyVoice checks passed");
