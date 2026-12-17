"""Recreate the bundled, action-free Cast form using reportlab and pypdf."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from struct import unpack_from
import sys

from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject, NumberObject, TextStringObject
from reportlab.lib.colors import HexColor
from reportlab.pdfgen.canvas import Canvas

SCRIPT = "The last train leaves at midnight.\nMeet me under the big clock."
DIGEST = "763277c68f37a31266fcce20ac593d7fc260c513184eebd76f9c262533e694f7"


def make(card_path, path):
    raw = Path(card_path).read_bytes()
    if sha256(raw).hexdigest() != DIGEST:
        raise ValueError("Use the original synthetic Ada card.")
    audio = unpack_from("<%dh" % (unpack_from("<I", raw, 40)[0] // 2), raw, 44)
    data = BytesIO()
    c = Canvas(data, pagesize=(612, 582), pageCompression=1, invariant=True, pdfVersion=(1, 7))
    c.setTitle("Give Ada a line / Caramel Cast")
    c.setCreator("Caramel Cast")
    c.setAuthor("Caramel Cast")
    c.setSubject("Caramel Cast C2V1 " + raw[-32:].hex())
    ink, accent, muted, line, paper, orange = map(HexColor, [
        "#2A211E", "#963916", "#69574D", "#DECEBC", "#FCF8F0", "#CB4D23",
    ])
    sans, bold, serif, mono = "Helvetica", "Helvetica-Bold", "Times-Roman", "Courier"

    def text(x, y, s, size=12, font=sans, color=ink, right=False):
        width = c.stringWidth(s, font, size)
        assert (x-width >= 36 if right else x+width <= 576), s
        c.setFillColor(color)
        c.setFont(font, size)
        (c.drawRightString if right else c.drawString)(x, y, s)

    def rule(y):
        c.setFillColor(line)
        c.rect(40,y,532,0.8,stroke=0,fill=1)

    c.setFillColor(paper)
    c.rect(0, 0, 612, 582, stroke=0, fill=1)
    c.setStrokeColor(orange)
    c.setLineCap(1)
    c.setLineWidth(3.4)
    for i, h in enumerate([3, 6, 11, 6, 3]):
        c.line(42 + 5.6*i, 540-h, 42 + 5.6*i, 540+h)
    text(77, 534, "Caramel Cast", 18, bold)
    text(572, 536, "SPEECH SHEET     /     01", 10.5, bold, accent, True)
    rule(511)
    text(39, 444, "Give Ada a line.", 48, serif)
    text(40, 413, "Open this form in Caramel Reader. Edit the script, then press Speak.", 14)
    text(40, 364, "SCRIPT", 10.5, bold, accent)
    text(572, 364, "EDITABLE    /    240 CHARACTERS", 10, bold, muted, True)
    c.setFillColor(HexColor("#FFFFFF"))
    c.setStrokeColor(line)
    c.setLineWidth(1)
    c.roundRect(40, 226, 532, 125, 10, stroke=1, fill=1)
    c.acroForm.textfield(name="cast_script", tooltip="Type your own short sentence", value=SCRIPT,
                         x=55,y=241,width=502,height=95, fontName=sans, fontSize=17,
                         textColor=ink, fillColor=HexColor("#FFFFFF"), borderWidth=0,
                         maxlen=240, fieldFlags="multiline")
    text(40, 191, "ATTACHED VOICE", 10.5, bold, accent)
    text(40, 152, "Ada", 32, serif)
    text(40, 132, "Synthetic   /   5.28 s", 11.5, sans, muted)
    text(572, 191, "ada.cast.wav", 11, mono, muted, True)
    count = 110
    peaks = [max(map(abs, audio[len(audio)*i//count:len(audio)*(i+1)//count])) for i in range(count)]
    c.setStrokeColor(orange)
    c.setLineWidth(1.75)
    for i, p in enumerate(peaks):
        x=205+366*i/(count-1)
        h=max(0.85,23*(p/max(peaks))**0.68)
        c.line(x, 153-h, x, 153+h)
    rule(109)
    text(40, 84, "Mac mode uses an installed voice. Ada needs the local Caramel-2 model.", 12.5)
    text(40, 64, "Other PDF readers can edit the script. Playback runs in Caramel Reader.", 12.5)
    text(40, 31, "This file includes reusable voice data. Share with permission.", 10.5, sans, muted)
    text(572, 31, "Caramel-2 by Cloudy", 10.5, sans, muted, True)
    c.showPage()
    c.save()
    data.seek(0)
    pdf = PdfWriter(clone_from=data)
    pdf.pdf_header = "%PDF-1.7"
    dst = pdf.add_attachment("ada.cast.wav", raw)
    dst.description = TextStringObject("Ada, a synthetic voice card from Caramel Cast.")
    dst.subtype = NameObject("/audio/wav")
    dst.size = NumberObject(len(raw))
    pdf.write(path)
    r = PdfReader(path)
    root = r.root_object
    fields = r.get_fields()
    annots = r.pages[0]["/Annots"]
    assert len(r.pages)==1 and len(annots)==1 and list(fields)==["cast_script"]
    f = fields["cast_script"]
    widget = annots[0].get_object()
    assert widget["/V"]==f["/V"]==SCRIPT and widget["/T"]=="cast_script"
    assert not root["/AcroForm"].get("/NeedAppearances") and widget["/AP"]["/N"].get_data()
    assert not ({"/OpenAction","/AA"} & set(root)) and "/JavaScript" not in root["/Names"]
    assert not ({"/A","/AA"} & set(widget)) and r.attachments["ada.cast.wav"]==[raw]
    assert r.metadata.subject == "Caramel Cast C2V1 " + raw[-32:].hex()
    print(path, "one editable script and verified original Ada card")


if __name__ == "__main__":
    make(sys.argv[1], sys.argv[2])
