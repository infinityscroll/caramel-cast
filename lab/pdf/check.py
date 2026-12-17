# SPDX-License-Identifier: Apache-2.0
"""Optional local tests of the form arithmetic. Requires Node.js and prepared features."""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import tempfile
import wave

from digits import action
from extract import compare


def check(features):
    # Use the generator's local source. Do not read or evaluate scripts from a PDF.
    source = action(features)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder, "test.cjs")
        path.write_bytes(b'"use strict";\nfunction render() {\n' + source + b'\n}\n' + b"""
const tests = ["0", "2", "0 0 0 0 0 0", "592846", "0 0 3 7 0 1", "1234567", "12A", ""];
for (const digits of tests) {
    const fields = {digits: {valueAsString: digits}, result: {}, pcm: {value: "stale"}};
    render.call({getField: key => fields[key]});
    const raw = Buffer.from(fields.pcm.value, "base64");
    require("node:fs").writeFileSync(String(tests.indexOf(digits)) + ".pcm", raw);
    console.log(JSON.stringify([digits, fields.result.value]));
}
""")
        process = subprocess.run(["node", path], cwd=folder, check=True, capture_output=True,
                                 text=True, timeout=60)
        rows = process.stdout.splitlines()
        counts = [27840, 13920, 181440, 139680, 156480, 0, 0, 0]
        if len(rows) != len(counts):
            raise AssertionError("Expected eight form runs.")
        for i, (line, count) in enumerate(zip(rows, counts)):
            digits, status = json.loads(line)
            raw = Path(folder, f"{i}.pcm").read_bytes()
            if len(raw) != count * 2:
                raise AssertionError(f"Unexpected output length for {digits}")
            print(status)
            if count:
                snr, corr = compare(raw, features, digits)
                if snr < 38 or corr < 0.9999:
                    raise AssertionError(f"Audio diverged for {digits}")
            if digits == "592846":
                measured = Path(__file__).with_name("measured.wav")
                with wave.open(str(measured), "rb") as wav:
                    if (wav.getframerate(), wav.getsampwidth(), wav.getnchannels()) != (48000, 2, 1):
                        raise AssertionError("Unexpected WAV format")
                    original = wav.readframes(wav.getnframes())
                if original != raw:
                    print("Last-bit differences from Firefox are possible.")
                print("Local PCM SHA-256", sha256(raw).hexdigest())


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("features", type=Path)
    check(parser.parse_args().features)
