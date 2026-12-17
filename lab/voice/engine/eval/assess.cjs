const fs = require("node:fs"),
  vm = require("node:vm"),
  zlib = require("node:zlib");
const { join } = require("node:path");
const voice = process.argv[2] || join(__dirname, "..", "tiny.js");
const dest = process.argv[3] || "assessment";
const src = fs.readFileSync(voice, "ascii");
const context = {};
vm.runInNewContext(src, context);
const prompts = JSON.parse(fs.readFileSync(join(__dirname, "prompts.json")));
fs.mkdirSync(dest, { recursive: true });
const rt = {
  bytes: src.length,
  compressed: zlib.deflateSync(src).length,
  utterances: [],
};
for (let i = 0; i < prompts.length; i++) {
  const text = prompts[i],
    t = performance.now();
  const out = context.TinyVoice.speak(text);
  const ms = performance.now() - t;
  if (!(out.sampleRate === 24000 && out.pcm.length > 6000))
    throw Error("audio");
  let last = 0;
  for (const w of out.words) {
    if (!(
      last <= w.start &&
      w.start < w.end &&
      w.end <= out.pcm.length / 24000
    ))
      throw Error("marks");
    last = w.end;
  }
  fs.writeFileSync(dest + "/" + i + ".raw", out.pcm);
  rt.utterances.push({
    text,
    ms: +ms.toFixed(2),
    seconds: +(out.pcm.length / 24000).toFixed(3),
  });
}
fs.writeFileSync(dest + "/run.json", JSON.stringify(rt, null, 2));
console.log(dest, prompts.length);
