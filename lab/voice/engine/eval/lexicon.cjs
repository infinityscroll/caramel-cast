// Compare all decoded pronunciations against the source dictionary.
// Expose the private lookup function in a short-lived test realm only.
const fs = require("node:fs"),
  vm = require("node:vm"),
  assert = require("node:assert/strict");
const { join } = require("node:path");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const entries = Object.keys(input);
assert.equal(entries.length, 124932);
const files = process.argv.slice(2);
if (!files.length) files.push(join(__dirname, "..", "tiny.js"));
for (const file of files) {
  const src = fs.readFileSync(file, "utf8");
  const marker = "return {speak:speak,phonemes:phonemes};";
  const ctx = {};
  assert.ok(
    src.includes(marker),
    "Update the test hook to match the local source",
  );
  vm.runInNewContext(src.replace(marker, "return {lookup:lookup};"), ctx);
  const lookup = ctx.TinyVoice.lookup;
  for (const word of entries) {
    const decoded = lookup(word);
    assert.ok(decoded, word);
    assert.deepEqual(Array.from(decoded), input[word], word);
  }
  for (const missing of ["", "zzzzzzzzzzzzzzzzzz", "1", "#missing#", "ø!"])
    assert.equal(lookup(missing), null);
  console.log(file, entries.length, "exact pronunciation matches");
}
