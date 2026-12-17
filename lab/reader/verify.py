"""Inspect an app bundle and optionally exercise its native controls offscreen."""
from argparse import ArgumentParser
from array import array
from hashlib import sha256
import os
from pathlib import Path
import plistlib
import re
from statistics import median
import subprocess
import tempfile
import wave
import zipfile

from pypdf import PdfReader


def require(ok, why):
    if not ok:
        raise RuntimeError(why)


def check_action(path):
    # Check exact file bytes before opening or extracting a compressed stream.
    pins = dict(re.findall(r'^#define (\w+) "([0-9a-f]{64})"$',
                           Path(__file__).with_name("Pins.h").read_text(), re.M))
    prefix = path.stem.upper()
    require(sha256(path.read_bytes()).hexdigest() == pins[prefix + "_FILE_SHA"], "Modified PDF")
    r = PdfReader(path)
    require(len(r.pages) == 1 and "/OpenAction" not in r.root_object, "Unexpected PDF structure")
    button, = (obj for ref in r.pages[0]["/Annots"] if (obj := ref.get_object()).get("/T") == "run")
    action = button["/AA"]["/U"]
    require(action["/S"] == "/JavaScript" and
            sha256(action["/JS"].get_data()).hexdigest() == pins[prefix + "_ACTION_SHA"],
            "Unrecognized Mouse Up action")
    print(f"Verified {path.name} and its exact Mouse Up stream.")


def validate(app):
    subprocess.run(["codesign", "--verify", "--strict", app], check=True)
    contents = app / "Contents"
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    require(info["CFBundleExecutable"] == "CaramelReader", "Unexpected executable")
    binary = contents / "MacOS" / "CaramelReader"
    require(b"/Users/" not in binary.read_bytes(), "Local path in executable")
    dependencies = subprocess.check_output(["otool", "-L", binary], text=True).splitlines()[1:]
    require(all(x.strip().startswith(("/usr/lib/", "/System/Library/")) for x in dependencies),
            "Unexpected dynamic dependency")
    resources = contents / "Resources"
    for label in ("LICENSE", "NOTICE", "LICENSE.mlx", "LICENSE.MIT"):
        require((resources / label).is_file(), "Missing " + label)
    scripts = [p for p in (resources / "Voice.pdf", resources / "Digits.pdf") if p.exists()]
    for path in scripts:
        check_action(path)
    require(bool(scripts) == any("/JavaScriptCore.framework/" in x for x in dependencies),
            "Unexpected JavaScriptCore linkage")
    pdf = resources / "Ada.pdf"
    reader = PdfReader(pdf)
    root = reader.root_object
    fields = reader.get_fields() or {}
    require(len(reader.pages) == 1 and set(fields) == {"cast_script"}, "Expected one script")
    widgets = reader.pages[0]["/Annots"]
    require(len(widgets) == 1, "Expected one field widget")
    widget = widgets[0].get_object()
    owner = widget.get("/Parent")
    field = owner.get_object() if owner else widget
    require(field.get("/T") == "cast_script" and field.get("/V") == fields["cast_script"].get("/V")
            and widget["/AP"]["/N"].get_data(), "Form and widget disagree")
    for obj in (root, root["/Names"], root["/AcroForm"], reader.pages[0], field, widget):
        require(not set(obj).intersection({"/A", "/AA", "/OpenAction", "/JS", "/JavaScript", "/XFA"}),
                "Document actions are disallowed")
    require(list(reader.attachments) == ["ada.cast.wav"], "Expected the Ada voice attachment")
    card, = reader.attachments["ada.cast.wav"]
    require(sha256(card).hexdigest() == "763277c68f37a31266fcce20ac593d7fc260c513184eebd76f9c262533e694f7",
            "Unexpected Ada card")
    require(reader.metadata.subject == "Caramel Cast C2V1 " + card[-32:].hex(), "Voice ID mismatch")
    print("Verified local signature, system libraries, license files, form and Ada attachment.")
    return pdf, scripts


def test_clicks(pdf, scripts, check):
    target = Path(tempfile.mkdtemp(prefix="test-", dir=check.resolve().parent))
    line = "One ticket to Boston, please. The afternoon train."
    cases = [("mac", pdf, line, [], None)]
    if os.environ.get("WEIGHTS"):
        cases.append(("ada", pdf, "I left a blue envelope on your desk this morning.",
                      [os.environ["WEIGHTS"]], 48000))
    repeats = int(os.environ.get("REPEATS", 1))
    require(1 <= repeats <= 20, "Choose 1 to 20 benchmark runs")
    for path in scripts:
        if path.stem == "Voice":
            cases.extend((f"voice{i+1}", path, line, [], 24000) for i in range(repeats))
            cases.append(("fast", path, line, ["130", "3"], 24000))
        else:
            cases.append(("digits", path, "003701", [], 48000))
    times, duration = [], 0
    for mode, sheet, sentence, args, sr in cases:
        image, sound = target / (mode + ".png"), target / (mode + ".wav")
        run = subprocess.run([check, sheet, sentence, image, sound, *args], timeout=110, check=True,
                             stdout=subprocess.PIPE, text=True)
        print(run.stdout.strip())
        require(image.read_bytes().startswith(b"\x89PNG"), "Missing UI capture")
        with wave.open(str(sound)) as wav:
            require(wav.getnchannels() == 1 and wav.getsampwidth() == 2, "Expected mono PCM16")
            require(sr is None or wav.getframerate() == sr, "Incorrect sampling rate")
            count = wav.getnframes()
            samples = array("h", wav.readframes(count))
            require(count > wav.getframerate() // 2 and max(map(abs, samples)) > 256, "Missing speech")
        if mode == "mac":
            # The installed system voice is a local smoke test only.
            sound.unlink()
        if mode.startswith("voice"):
            times.append(float(re.search(r"elapsed ([0-9.]+) ms", run.stdout)[1]))
            duration = count / sr
        if mode == "fast":
            require(count / sr < duration, "Speed control failed")
        if mode == "digits":
            require("0 0 3 7 0 1" in run.stdout, "Leading zeros were lost")
    if times:
        print(f"{len(line)} chars, {len(times)} runs, {median(times):.1f} ms median "
              f"({min(times):.1f}–{max(times):.1f}), {duration:.3f} s of audio.")
    for path in scripts:
        # Even a trailing newline invalidates the full-file allowlist.
        changed = target / "changed.pdf"
        changed.write_bytes(path.read_bytes() + b"\n")
        result = subprocess.run([check, changed, "123", target / "bad.png", target / "bad.wav"],
                                capture_output=True, timeout=20)
        require(result.returncode == 1 and not (target / "bad.wav").exists(), "Modified PDF accepted")
        changed.unlink()
        print("Rejected an altered copy of", path.name)
    # Alter one reference byte without changing the RIFF length or PDF offsets.
    raw = bytearray(pdf.read_bytes())
    start = raw.index(b"RIFF")
    raw[start + 50] ^= 1
    invalid = target / "tampered.pdf"
    invalid.write_bytes(raw)
    result = subprocess.run([check, invalid, "Rejected", target / "bad.png", target / "bad.wav"],
                            capture_output=True, timeout=20)
    require(result.returncode == 1 and not (target / "bad.wav").exists(), "Bad card accepted")
    invalid.unlink()
    print(f"Rejected the modified card. Offscreen screenshots and audio in {target}")
    return target


def package(app, scripts, evidence, destination):
    lines = [
        "Caramel Reader for Apple Silicon",
        "Experimental local build for macOS 15 and newer.",
        "",
        "Open Caramel Reader. Edit the line and press Speak or Command-Return.",
        "Stop interrupts playback or discards an unfinished render.",
        "Edits stay in memory and are discarded when you switch sheets.",
    ]
    if scripts:
        lines.extend(["", "The popup beside Open PDF switches between the included examples.",
                      "Use the original PDFs. Saving changes in another viewer changes their fingerprints."])
    for path in scripts:
        if path.stem == "Voice":
            lines.extend(["", "Voice.pdf runs the TinyVoice English model from its embedded button.",
                          "Try a short sentence. Speed and pitch are adjustable. No external model is needed.",
                          "See CREDITS.txt for the embedded engine and fonts."])
        else:
            lines.extend(["", "Digits.pdf accepts one to six digits, including leading zeros.",
                          "It runs the final Caramel-2 vocoder layer on prepared digit features."])
    lines.extend([
        "", "Ada.pdf includes a reusable synthetic voice card. Share it with permission.",
        "Mac mode uses the installed Samantha voice. For Caramel-2, choose the local",
        "Original folder of five BF16 model files, about 2.4 GB. No model is downloaded.",
        "", "Evidence includes offscreen screenshots. The local system voice recording is omitted.",
        "The test captured the input to the audio player without sending sound to speakers.",
        "", "This ad hoc signed app has no Apple Developer ID signature or notarization.",
        "Build locally from source if macOS restricts this copy. Leave security settings intact.",
        "", "Caramel-2 by Cloudy, https://cloudy.so. Ada uses a synthetic Kokoro-82M blend.",
        "The app includes its license and NOTICE files under Contents/Resources.", "",
    ])
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr("README.txt", "\n".join(lines))
        for path in sorted(app.rglob("*")):
            if path.is_file():
                require(not path.is_symlink(), "App symlink unexpected")
                z.write(path, path.relative_to(app.parent))
        for path in sorted(evidence.iterdir()):
            sample = path.stem in {"voice1", "digits", "ada", "fast"} and path.suffix in {".png", ".wav"}
            if sample or path.name == "mac.png":
                z.write(path, "evidence/" + path.name)
        for path in scripts:
            if path.stem == "Voice":
                credits, = PdfReader(path).attachments["CREDITS.txt"]
                z.writestr("CREDITS.txt", credits)
        require("evidence/mac.wav" not in z.namelist(), "System voice must stay local")
    with tempfile.TemporaryDirectory(dir=destination.parent) as test:
        subprocess.run(["unzip", "-q", destination, "-d", test], check=True)
        validate(Path(test) / app.name)
    checksum = sha256(destination.read_bytes()).hexdigest()
    destination.with_suffix(".sha256").write_text(f"{checksum}  {destination.name}\n")
    print(f"{checksum}  {destination}")


if __name__ == "__main__":
    p = ArgumentParser(description=__doc__)
    p.add_argument("app", type=Path)
    p.add_argument("--check", type=Path)
    p.add_argument("--package", type=Path)
    args = p.parse_args()
    source, scripts = validate(args.app)
    if args.check:
        evidence = test_clicks(source, scripts, args.check)
        if args.package:
            package(args.app, scripts, evidence, args.package)
    elif args.package:
        p.error("--package requires --check")
