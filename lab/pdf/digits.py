# SPDX-License-Identifier: Apache-2.0
"""Build a Caramel-2 digit reader from local neural features."""
from argparse import ArgumentParser
from pathlib import Path
import base64
import json

import numpy as np
from pypdf.generic import (
    NameObject as Name, DictionaryObject as Dictionary, NumberObject as Number,
    DecodedStreamObject, ArrayObject,
)
from page import BOLD, LIGHT, MUTED, SERIF, TERRA, WHITE, Page, check_fields

HERE = Path(__file__).resolve().parent
READY = "Enter one to six digits, then press Render digits."
DEFAULT = "2048"


def action(features):
    segments = {}
    with np.load(features, allow_pickle=False) as f:
        a, w, b = (f[k] for k in ("a", "w", "b"))
        if (a.shape, w.shape, b.shape) != ((32,), (7, 32), (1,)):
            raise ValueError("Unexpected weight dimensions.")
        if not all(np.isfinite(z).all() for z in (a, w, b)):
            raise ValueError("Non-finite output weights.")
        for k in "0123456789":
            x, y = f["x"+k], f["ref"+k].astype(np.float64)
            if (x.shape != (len(y) + 6, 32) or y.ndim != 1 or len(y) % 480
                    or not 13920 <= len(y) <= 27840
                    or not np.isfinite(x).all() or not np.isfinite(y).all()):
                raise ValueError("Invalid feature segment.")
            scale = np.max(abs(x), axis=0) / 127
            if np.any(scale == 0) or not np.max(abs(y)):
                raise ValueError("Empty segment or channel.")
            packed = (np.rint(x / scale) + 128).astype("uint8")
            gain = min(0.82/np.max(abs(y)), 0.103/np.sqrt(np.mean(y**2)))
            segments[k] = dict(count=len(y), gain=float(gain), scale=scale.tolist(),
                               data=base64.b64encode(packed.tobytes()).decode("ascii"))
    values = dict(WORDS=segments, SNAKE=a.tolist(), KERNEL=w.ravel().tolist(), BIAS=b.item())
    js = (HERE / "digits.js").read_text(encoding="ascii")
    for key, value in values.items():
        js = js.replace("__" + key + "__", json.dumps(value, separators=(",", ":")))
    return js.encode("ascii")


def run_button(writer, javascript):
    # Create one standard push button with a nonempty normal appearance stream.
    # /AA /U is the mouse-up action. There is no document-open action.
    item = next(x.get_object() for x in writer.pages[0]["/Annots"] if x.get_object()["/T"] == "run")
    for key in ["/V", "/DV", "/MaxLen", "/DA", "/MK"]:
        item.pop(key, None)
    item[Name("/FT")] = Name("/Btn")
    item[Name("/Ff")] = Number(65536)
    font = Dictionary({Name("/Type"): Name("/Font"), Name("/Subtype"): Name("/Type1"),
                       Name("/BaseFont"): Name("/Helvetica-Bold")})
    appearance = DecodedStreamObject()
    appearance.update({
        Name("/Type"): Name("/XObject"), Name("/Subtype"): Name("/Form"),
        Name("/BBox"): ArrayObject([Number(i) for i in (0, 0, 187, 42)]),
        Name("/Resources"): Dictionary({Name("/Font"): Dictionary({Name("/F"): font})}),
    })
    appearance.set_data(b"0.63 0.22 0.10 rg 0 0 187 42 re f "
                        b"1 1 1 rg BT /F 14 Tf 42 16 Td (Render digits) Tj ET")
    item[Name("/AP")] = Dictionary({Name("/N"): writer._add_object(appearance)})
    stream = DecodedStreamObject()
    stream.set_data(javascript)
    on_click = Dictionary({Name("/S"): Name("/JavaScript"),
                           Name("/JS"): writer._add_object(stream.flate_encode())})
    item[Name("/AA")] = Dictionary({Name("/U"): on_click})


def make(features, output):
    p = Page("Digits to speech / Caramel Cast", "Vocoder experiment     /     02")
    t = p.text
    t(42, 651, "Digits to speech", 49, SERIF)
    t(42, 613, "Type a number. This PDF computes its audio.", 16, BOLD)
    t(42, 584, "Enter one to six digits. Your reader runs the final Caramel-2 vocoder layer", 13)
    t(42, 565, "on prepared features for each digit. Playback happens in the offline player.", 13)
    t(42, 520, "YOUR DIGITS", 10, BOLD, TERRA)
    t(570, 520, "For leading zeros, use spaces as in 0 0 7.", 11, color=MUTED, right=True)
    p.box(42, 460, 317, 44, LIGHT, 6)
    p.box(43, 461, 315, 42, WHITE, 5)
    p.field("digits", "Enter one to six decimal digits", DEFAULT, 55, 466, 289, 32, 23, limit=11)
    p.field("run", "Render the digit sequence", "", 383, 461, 187, 42, 12)
    p.field("result", "Last computed digits and timing", READY, 42, 414, 528, 23, 13, "readOnly")
    t(42, 377, "AUDIO OUTPUT", 10, BOLD, TERRA)
    t(570, 377, "Base64 PCM16    /    48 kHz mono", 10, color=MUTED, right=True)
    p.box(42, 253, 528, 109, LIGHT, 7)
    p.box(43, 254, 526, 107, WHITE, 6)
    p.field("pcm", "Select all and copy the computed PCM", "", 55, 265, 502, 85, 9,
            flags="multiline", limit=483840)
    t(42, 212, "How to listen", 25, SERIF)
    t(42, 182, "1.   In Firefox or Chrome, enter a made-up number and click Render digits.", 12)
    t(42, 161, "2.   Inside the audio output box, choose Select All and then Copy.", 12)
    t(42, 140, "3.   Open player.html from the same folder, paste the text and press Play.", 12)
    t(42, 105, "The vocabulary is zero through nine. For a sample, open measured.wav.", 12, color=MUTED)
    p.rule(74)
    t(42, 49, "Caramel-2 by Cloudy    /    cloudy.so    /    Apache 2.0", 10, color=MUTED)
    t(570, 49, "Original female voice    /    No network", 10, color=MUTED, right=True)
    writer = p.writer()
    javascript = action(features)
    run_button(writer, javascript)
    for name in ("LICENSE", "NOTICE"):
        writer.add_attachment(name+".txt", (HERE/name).read_bytes())
    writer.write(output)
    reader = check_fields(output, dict(run=None, result=READY, digits=DEFAULT, pcm=""))
    names = reader.root_object["/Names"]
    assert "/JavaScript" not in names and set(reader.attachments) == {"LICENSE.txt", "NOTICE.txt"}
    for obj in reader.pages[0]["/Annots"]:
        widget = obj.get_object()
        assert "/A" not in widget
        if widget["/T"] == "run":
            assert set(widget["/AA"]) == {"/U"}
            assert widget["/AA"]["/U"]["/JS"].get_data() == javascript
        else:
            assert "/AA" not in widget
    print(f"Checked four widgets and exactly one button action in {output}")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("features", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    make(args.features, args.output)
