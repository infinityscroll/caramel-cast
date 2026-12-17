// A demonstration host. The embedded engine itself has no file access.
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const output = process.argv[2],
  text = process.argv.slice(3).join(" ");
if (!output || !text)
  throw Error('Usage: node speak.cjs output.wav "Your sentence here."');
const context = {};
vm.runInNewContext(readFileSync(join(__dirname, "tiny.js"), "utf8"), context);
const { pcm, sampleRate, words } = context.TinyVoice.speak(text);
const b = Buffer.alloc(44 + pcm.length * 2);
b.write("RIFF", 0);
b.writeUInt32LE(b.length - 8, 4);
b.write("WAVEfmt ", 8);
b.writeUInt32LE(16, 16);
b.writeUInt16LE(1, 20);
b.writeUInt16LE(1, 22);
b.writeUInt32LE(sampleRate, 24);
b.writeUInt32LE(sampleRate * 2, 28);
b.writeUInt16LE(2, 32);
b.writeUInt16LE(16, 34);
b.write("data", 36);
b.writeUInt32LE(pcm.length * 2, 40);
for (let i = 0; i < pcm.length; i++) b.writeInt16LE(pcm[i], 44 + i * 2);
writeFileSync(output, b, { flag: "wx" });
console.log(
  JSON.stringify(
    { file: output, seconds: pcm.length / sampleRate, words },
    null,
    2,
  ),
);
