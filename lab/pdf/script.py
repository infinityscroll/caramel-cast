# SPDX-License-Identifier: Apache-2.0
"""Create or verify the plain, JavaScript-free Caramel Cast script specimen."""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import struct

from pypdf.generic import NameObject, NumberObject, TextStringObject
from reportlab.lib.colors import HexColor

from page import BOLD, INK, ITALIC, LIGHT, MONO, MUTED, RED, SERIF, TERRA, WHITE, Page, check_fields

SCRIPT = "I left the blue envelope on the kitchen table.\n<p:500> You know what to do."
CARD = "ada.cast.wav"
HASH = "763277c68f37a31266fcce20ac593d7fc260c513184eebd76f9c262533e694f7"


def preview(page, data):
    n = struct.unpack_from("<I", data, 40)[0] // 2
    samples = struct.unpack_from(f"<{n}h", data, 44)
    bars = 126
    peaks = [max(map(abs, samples[i*n//bars:(i+1)*n//bars])) for i in range(bars)]
    c = page.c
    c.setStrokeColor(HexColor(RED))
    c.setLineWidth(1.8)
    c.setLineCap(1)
    for i, peak in enumerate(peaks):
        x = 220 + 348*i/(bars-1)
        h = max(0.7, 22*(peak/max(peaks))**0.65)
        c.line(x, 642-h, x, 642+h)


def make(card, output):
    raw = card.read_bytes()
    if sha256(raw).hexdigest() != HASH:
        raise ValueError("This specimen uses the original Caramel Cast Ada card.")
    page = Page("Ada / Caramel Cast script", "Voice & script     /     01")
    t = page.text
    t(42, 671, "VOICE", 10, BOLD, TERRA)
    t(42, 618, "Ada", 56, SERIF)
    preview(page, raw)
    t(220, 596, "Synthetic voice preview", 11, color=MUTED)
    t(570, 596, "5.28 s    /    48 kHz", 11, color=MUTED, right=True)
    page.rule(569)
    t(42, 522, "Give Ada a line.", 34, SERIF)
    t(570, 526, "EDITABLE SCRIPT", 10, BOLD, TERRA, right=True)
    page.box(42, 358, 528, 135, LIGHT, 10)
    page.box(43, 359, 526, 133, WHITE, 9)
    page.field("cast_script", "Edit Ada's script", SCRIPT, 58, 372, 496, 105, 17,
               flags="multiline", limit=240)
    t(42, 335, "Write a short line in English. Add <p:500> for a half-second pause.", 12, color=MUTED)
    t(42, 280, "From page to voice", 24, ITALIC)
    for i, line in enumerate([
        "Edit the text above in a PDF reader that supports forms.",
        "Save a copy with your changes. Printing to PDF can strip the voice.",
        "Open your saved copy in Caramel Cast to generate the speech.",
    ]):
        y = 244 - 29*i
        t(42, y, f"0{i+1}", 12, BOLD, TERRA)
        t(75, y, line, 13)
    page.rule(152)
    t(42, 126, "ATTACHED VOICE CARD", 10, BOLD, TERRA)
    t(570, 126, CARD, 11, MONO, INK, True)
    t(42, 103, "The WAV attachment plays a sample and carries reusable voice data.", 12)
    t(42, 86, "Only share this file with people you want to reuse the voice.", 12)
    t(42, 44, "Caramel-2 by Cloudy    /    Synthetic reference from Kokoro", 10, color=MUTED)
    t(570, 44, "SHA-256   " + HASH[:12], 10, MONO, MUTED, True)
    writer = page.writer()
    writer.add_metadata({"/Subject": "Caramel Cast C2V1 " + raw[-32:].hex()})
    embedded = writer.add_attachment(CARD, raw)
    embedded.description = TextStringObject("Ada / synthetic Caramel Cast voice reference and WAV preview")
    embedded.subtype = NameObject("/audio/wav")
    embedded.size = NumberObject(len(raw))
    writer.write(output)
    reader = check_fields(output, {"cast_script": SCRIPT})
    assert reader.attachments.keys() == {CARD} and reader.attachments[CARD] == [raw]
    assert "/JavaScript" not in reader.root_object["/Names"]
    assert all("/AA" not in obj.get_object() and "/A" not in obj.get_object()
               for obj in reader.pages[0]["/Annots"])
    print(f"Checked one editable field and {len(raw):,} matching card bytes in {output}")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("card", type=Path, help="The Ada card from Caramel Cast")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    make(args.card, args.output)
