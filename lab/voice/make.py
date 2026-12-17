# SPDX-License-Identifier: Apache-2.0
"""Build the standalone speaking form. No code runs when the page opens."""
import argparse
from io import BytesIO
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (ArrayObject, DecodedStreamObject, DictionaryObject as Dict,
                           NameObject as Name, NumberObject as Num, TextStringObject as Text)
from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont as PDFont
from reportlab.pdfgen.canvas import Canvas

HERE = Path(__file__).resolve().parent
URL = "https://infinityscroll.github.io/caramel-cast/voice.html"
W, H = 600, 478
INK, MUTED, ACCENT, RED = "#221f1a", "#645f58", "#fa581f", "#b53610"
PAPER, WHITE, BAND, BORDER = "#fffef9", "#ffffff", "#ffdfb7", "#d8d3c8"
LINE = "I'm a PDF. I can speak for myself."
READY = "Press Speak to generate 24 kHz audio."
FORM = dict(line=LINE, run=None, result=READY, pcm="", marks="", tempo="1", pitch="0", prompt="")


def font(root, name, family, weight):
    folder = root / "node_modules/@fontsource-variable" / family / "files"
    f = TTFont(folder / f"{family}-latin-wght-normal.woff2", recalcTimestamp=False)
    f = instantiateVariableFont(f, {"wght": weight})
    f.flavor = None
    f.recalcTimestamp = False
    buf = BytesIO()
    f.save(buf)
    buf.seek(0)
    pdfmetrics.registerFont(PDFont(name, buf))


def mascot(c):
    """A folded page in headphones, in a local coordinate system with y up."""
    c.saveState()
    c.translate(464, H-86)
    c.setLineCap(1)
    c.setLineJoin(1)

    def begin(fill, lw=2.5):
        c.setStrokeColor(HexColor(INK))
        c.setLineWidth(lw)
        c.setFillColor(HexColor(fill))

    def path(seq, fill=PAPER, lw=2.5):
        p = c.beginPath()
        p.moveTo(*seq[0])
        for pair in seq[1:]:
            (p.lineTo if len(pair) == 2 else p.curveTo)(*pair)
        p.close()
        begin(fill, lw)
        c.drawPath(p, fill=1, stroke=int(lw > 0))

    def sound(x, y, heights, gap):
        c.setStrokeColor(HexColor(ACCENT))
        c.setLineWidth(3.7)
        for i, h in enumerate(heights):
            c.line(x + i*gap, y-h/2, x + i*gap, y+h/2)

    def star(x, y, r, color=INK):
        path([(x, y+r), (x+.18*r, y+.19*r), (x+.84*r, y), (x+.16*r, y-.16*r),
              (x, y-r), (x-.16*r, y-.16*r), (x-.84*r, y), (x-.18*r, y+.19*r)], color, 0)

    sound(-105, -5, [3, 11, 26, 14, 39, 21, 5], 6)
    sound(66, -5, [8, 24, 37, 15, 25, 9, 4], 6)
    star(-66, 46, 11)
    star(72, 31, 8)
    star(57, -47, 9, RED)
    star(-85, -39, 5, RED)
    begin("#efb579", 0)
    c.ellipse(-47, -62, 57, -56, stroke=0, fill=1)
    c.rotate(9)
    # Ear cups behind the print, then the actual sheet with a folded corner.
    begin(INK)
    c.roundRect(-57, -23, 22, 39, 10, fill=1)
    c.roundRect(32, -23, 22, 39, 10, fill=1)
    shape = [(-38, -46), (-38, 44), (-38, 48, -36, 49, -32, 49), (18, 49),
             (39, 28), (39, -46), (39, -50, 37, -51, 34, -51),
             (-33, -51), (-37, -51, -38, -50, -38, -46)]
    c.saveState()
    c.translate(3, -3)
    path(shape, INK)
    c.restoreState()
    path(shape)
    path([(18, 49), (18, 32), (18, 30, 19, 28, 22, 28), (39, 28)], ACCENT, 2.3)
    # Arched double headband.
    path([(-52, 11), (-53, 84, 52, 84, 51, 11), (45, 11),
          (43, 76, -46, 76, -46, 11)], ACCENT, 2.2)
    for x in [-52, 34]:
        begin(ACCENT)
        c.roundRect(x, -23, 17, 41, 7.8, fill=1)
        begin("#ff9863", 0)
        c.roundRect(x+3, -14, 2.5, 25, 1.2, stroke=0, fill=1)
    # Eyes, cheeks and an open smile.
    begin(INK, 0)
    for x in [-15, 9]:
        c.ellipse(x-3, 0, x+3, 14, fill=1, stroke=0)
    path([(-15, -9), (-8, -11, 2, -11, 11, -8), (8, -33, -12, -32, -15, -9)], INK, 2)
    path([(-10, -20), (-6, -16, -1, -17, 2, -21), (-1, -26, -7, -25, -10, -20)], ACCENT, 0)
    begin("#ffae83", 0)
    for x in [-24, 20]:
        c.ellipse(x-5.8, -8, x+5.8, -2, fill=1, stroke=0)
    c.restoreState()


def action(data):
    return Dict({Name("/S"): Name("/JavaScript"), Name("/JS"): data})


def build(root, script_path, credits, output):
    font(root, "Book", "fraunces", 620)
    font(root, "Body", "geist", 450)
    font(root, "Label", "geist", 650)
    buf = BytesIO()
    c = Canvas(buf, pagesize=(W, H), invariant=1, pageCompression=1, pdfVersion=(1, 7))
    c.setTitle("Voice.pdf  •  Caramel Cast")
    c.setCreator("Caramel Cast")
    c.setAuthor("Caramel Cast")
    c.setSubject("An English neural voice in a PDF button. Use the audio reader for sound.")

    def box(x, top, w, h, color, radius=0):
        c.setFillColor(HexColor(color))
        c.roundRect(x, H-top-h, w, h, radius, fill=1, stroke=0)

    def text(x, top, s, size=13, face="Body", color=INK, right=False):
        c.setFont(face, size)
        c.setFillColor(HexColor(color))
        (c.drawRightString if right else c.drawString)(x, H-top, s)

    def field(name, label, x, top, w, h, size, limit, flags="readOnly", fill=PAPER):
        c.acroForm.textfield(
            name=name, tooltip=label, value=FORM[name] or "", x=x, y=H-top-h, width=w, height=h,
            fontName="Helvetica", fontSize=size, textColor=HexColor(INK),
            borderWidth=0, fillColor=HexColor(fill), maxlen=limit, fieldFlags=flags)

    box(0, 0, W, H, PAPER)
    box(0, 0, W, 163, BAND)
    box(0, 162, W, 1, "#f4cfa3")
    c.setLineWidth(2.9)
    c.setLineCap(1)
    c.setStrokeColor(HexColor(RED))
    for i, height in enumerate([4, 11, 16, 8, 3]):
        c.line(37+i*4.8, H-32-height/2, 37+i*4.8, H-32+height/2)
    text(66, 36, "CARAMEL CAST", 11, "Label", RED)
    text(31, 102, "Voice.pdf", 65, "Book")
    text(35, 136, "A tiny neural voice lives on this page.", 16)
    mascot(c)
    text(35, 200, "Your text", 15, "Label")
    text(565, 199, "English   /   140 characters", 12, "Body", MUTED, True)
    box(34, 213, 532, 93, BORDER, 10)
    box(35.3, 214.3, 529.4, 90.4, WHITE, 9)
    field("line", "Type up to 140 English characters", 47, 223, 506, 74, 17, 140, "multiline", WHITE)
    # The button is drawn in page content. Its widget has a transparent
    # appearance, which keeps the same look in readers with forms disabled.
    box(34, 323, 176, 52, INK, 10)
    c.setLineCap(1)
    c.setStrokeColor(HexColor("#ff814e"))
    c.setLineWidth(3)
    for i, height in enumerate([5, 12, 20, 12, 5]):
        c.line(81+i*5, H-349-height/2, 81+i*5, H-349+height/2)
    text(112, 355, "Speak", 18, "Label", WHITE)
    field("run", "Speak the text", 34, 323, 176, 52, 12, 512, "")
    field("result", "Synthesis result and audio fingerprint", 226, 335, 340, 28, 12, 110)
    box(34, 396, 532, 1, BORDER)
    text(35, 426, "Open the audio reader", 14, "Label", RED)
    c.setStrokeColor(HexColor(RED))
    c.setLineWidth(1.6)
    c.line(191, H-425, 199, H-417)
    c.line(193, H-417, 199, H-417)
    c.line(199, H-417, 199, H-423)
    text(565, 425, "179,545 parameters   /   24 kHz", 11, "Body", MUTED, True)
    text(35, 451, "For sound, open the reader first. In Chrome and Firefox, this PDF renders silently.", 12.5)
    c.linkURL(URL, (33, H-434, 208, H-406), relative=0, thickness=0)
    for i, (name, limit) in enumerate((("pcm", 1228800), ("marks", 16384), ("tempo", 8), ("pitch", 8), ("prompt", 1024))):
        field(name, name, i, 0, 1, 1, 1, limit)
    c.showPage()
    c.save()
    buf.seek(0)

    w = PdfWriter(clone_from=buf)
    w.pdf_header = "%PDF-1.7"
    widgets = {a["/T"]: a for ref in w.pages[0]["/Annots"] if "/T" in (a := ref.get_object())}
    for key in ("pcm", "marks", "tempo", "pitch", "prompt"):
        widgets[key][Name("/F")] = Num(2)  # Hidden. Never expose base64 or print it.
    # A commit-on-keystroke hook keeps Firefox's PDF.js sandbox synchronized.
    widgets["line"][Name("/AA")] = Dict({Name("/K"): action(Text("event.rc = true;"))})
    button = widgets["run"]
    for key in ("/V", "/DV", "/MaxLen", "/DA", "/MK"):
        button.pop(key, None)
    button[Name("/FT")] = Name("/Btn")
    button[Name("/Ff")] = Num(65536)
    ap = DecodedStreamObject()
    ap.update({Name("/Type"): Name("/XObject"), Name("/Subtype"): Name("/Form"),
               Name("/BBox"): ArrayObject([Num(i) for i in (0, 0, 176, 52)]), Name("/Resources"): Dict()})
    ap.set_data(b"q Q")
    button[Name("/AP")] = Dict({Name("/N"): w._add_object(ap)})

    template = (HERE / "button.js").read_text("ascii")
    assert template.count("/*ENGINE*/") == 1
    code = template.replace("/*ENGINE*/", script_path.read_text("ascii")).encode("ascii")
    stream = DecodedStreamObject()
    stream.set_data(code)
    button[Name("/AA")] = Dict({Name("/U"): action(w._add_object(stream.flate_encode()))})
    w.add_attachment("CREDITS.txt", credits.read_bytes() + b"\n\n" +
                     (root / "LICENSE.geist").read_bytes() + b"\n\n" + (root / "LICENSE.fraunces").read_bytes())
    w.write(output)

    reader = PdfReader(output)
    fields = reader.get_fields()
    assert len(reader.pages) == 1 and set(fields) == set(FORM)
    assert all(fields[k].get("/V") == v for k, v in FORM.items())
    assert fields["run"]["/AA"]["/U"]["/JS"].get_data() == code
    assert not set(reader.root_object).intersection({"/AA", "/OpenAction"})
    assert set(reader.attachments) == {"CREDITS.txt"}
    print(f"{output.name}  {output.stat().st_size:,} bytes   {len(code):,} bytes in the button")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=HERE.parent.parent)
    parser.add_argument("--script", type=Path, default=HERE / "engine/tiny.js")
    parser.add_argument("--credits", type=Path, default=HERE / "CREDITS.txt")
    parser.add_argument("--output", type=Path, default=HERE / "Voice.pdf")
    args = parser.parse_args()
    build(args.root, args.script, args.credits, args.output)
