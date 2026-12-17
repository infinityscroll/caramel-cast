/** Run the PDF.js QuickJS WebAssembly engine under Node, without a viewer. */
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const runtime = process.env.PDFJS_DIR
  ? pathToFileURL(resolve(process.env.PDFJS_DIR, "wasm/quickjs-eval.js")).href
  : import.meta.resolve("pdfjs-dist/wasm/quickjs-eval.js");
const { default: QuickJS } = await import(runtime);
const wasmBinary = readFileSync(new URL("quickjs-eval.wasm", runtime));
const files = process.argv.slice(2);
if (!files.length) files.push("tiny.js");
const text = "This PDF can speak. Type a sentence and press play.";
const results = [];
let signature, record;
globalThis.window = {
  JSON,
  alert: console.error,
  console: {
    log: (kind, data) => {
      if (kind === "DUMP") record = data;
    },
  },
};

async function run(file) {
  const engine = await QuickJS({ wasmBinary });
  const body =
    "\n(function(){var t=Date.now(),a=TinyVoice.speak(" +
    JSON.stringify(text) +
    "),dt=Date.now()-t,h=0,i;for(i=0;i<a.pcm.length;i++)h=(31*h+a.pcm[i])|0;dump([dt,a.pcm.length,h]);})";
  const source = readFileSync(file, "utf8") + body;
  const buf = engine.stringToNewUTF8(source);
  const t = performance.now();
  const ok = engine.ccall("init", "number", ["number", "number"], [buf, 0]);
  const parseMs = Math.round(performance.now() - t);
  engine.ccall("free", null, ["number"], [buf]);
  assert.ok(ok, "Cannot start QuickJS");
  const test = engine.cwrap("commFun", null, ["string", "string"]);
  const takes = [];
  for (let i = 0; i < 2; i++) {
    record = null;
    test("speak", "{}");
    assert.ok(record && record.length === 3);
    signature ??= record.slice(1);
    assert.deepEqual(record.slice(1), signature, "PCM fingerprints differ");
    takes.push(record[0]);
  }
  engine.ccall("nukeSandbox", null, []);
  results.push({ file, parseMs, firstMs: takes[0], repeatMs: takes[1] });
}
for (const f of files) await run(f);
for (const f of [...files].reverse()) await run(f);
const { version } = JSON.parse(
  readFileSync(new URL("../package.json", runtime)),
);
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      machine: process.arch,
      pdfjs: version,
      text,
      samples: signature[0],
      checksum: signature[1],
      results,
    },
    null,
    2,
  ),
);
