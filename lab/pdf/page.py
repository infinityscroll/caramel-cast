# SPDX-License-Identifier: Apache-2.0
"""Shared page furniture and PDF field checks."""
from io import BytesIO

from pypdf import PdfReader, PdfWriter
from reportlab.lib.colors import HexColor
from reportlab.pdfgen import canvas

INK = "#2A211E"
MUTED = "#665148"
TERRA = "#A23C1C"
LIGHT = "#E2CFBB"
PAPER = "#FCF8F1"
WHITE = "#FFFFFF"
RED = "#C94E25"
SANS, BOLD, MONO = "Helvetica", "Helvetica-Bold", "Courier"
SERIF, ITALIC = "Times-Roman", "Times-Italic"


class Page:
    def __init__(self, title, section):
        self.stream = BytesIO()
        self.c = canvas.Canvas(self.stream, pagesize=(612, 792), invariant=1,
                               pdfVersion=(1, 7), pageCompression=1)
        self.c.setTitle(title)
        self.c.setAuthor("Caramel Cast")
        self.c.setCreator("Caramel Cast")
        self.c.setSubject(section)
        self.box(0, 0, 612, 792, PAPER)
        c = self.c
        c.setStrokeColor(HexColor(RED))
        c.setLineCap(1)
        c.setLineWidth(3.5)
        for i, h in enumerate([5, 14, 21, 11, 5]):
            c.line(44+i*5.7, 744-h/2, 44+i*5.7, 744+h/2)
        self.text(78, 738, "Caramel Cast", 18, BOLD)
        self.text(570, 740, section.upper(), 10, BOLD, TERRA, right=True)
        self.rule(712)

    def box(self, x, y, width, height, color, radius=0):
        self.c.setFillColor(HexColor(color))
        self.c.roundRect(x, y, width, height, radius, stroke=0, fill=1)

    def rule(self, y):
        self.box(42, y, 528, 0.8, LIGHT)

    def text(self, x, y, text, size=12, face=SANS, color=INK, right=False):
        c = self.c
        c.setFont(face, size)
        c.setFillColor(HexColor(color))
        width = c.stringWidth(text, face, size)
        if (x-width if right else x) < 41 or (x if right else x+width) > 571:
            raise ValueError(f"Outside page margin: {text}")
        (c.drawRightString if right else c.drawString)(x, y, text)

    def field(self, name, label, value, x, y, w, h, size, flags="", limit=512, face=SANS):
        self.c.acroForm.textfield(
            name=name, tooltip=label, x=x, y=y, width=w, height=h, value=value,
            fontName=face, fontSize=size, textColor=HexColor(INK), fillColor=HexColor(WHITE),
            borderWidth=0, maxlen=limit, fieldFlags=flags,
        )

    def writer(self):
        self.c.showPage()
        self.c.save()
        self.stream.seek(0)
        writer = PdfWriter(clone_from=self.stream)
        writer.pdf_header = "%PDF-1.7"
        return writer


def check_fields(path, expected):
    """Compare form-tree values with widgets and check the rendered appearances."""
    reader = PdfReader(path)
    assert len(reader.pages) == 1
    fields = reader.get_fields()
    assert fields and set(fields) == set(expected)
    root = reader.root_object
    assert not root["/AcroForm"].get("/NeedAppearances")
    assert "/OpenAction" not in root and "/AA" not in root
    widgets = []
    for obj in reader.pages[0]["/Annots"]:
        item = obj.get_object()
        assert item["/Subtype"] == "/Widget" and item["/AP"]["/N"].get_data()
        name = item["/T"]
        assert name in fields and "/Parent" not in item
        assert fields[name].get("/V") == item.get("/V") == expected[name]
        widgets.append(name)
    assert sorted(widgets) == sorted(expected)
    return reader
