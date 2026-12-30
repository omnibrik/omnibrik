# Собирает из @fontsource-variable/onest обычные файлы TTF для документов: в пакете шрифт порезан на части для сайтов.
# Нужен Python с fontTools. Запуск из корня проекта: python server/scripts/fonts/build.py
# Готовые файлы лежат в server/fonts, повторять сборку нужно только после обновления шрифта.
import math
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from fontTools.merge import Merger, Options
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / "node_modules/@fontsource-variable/onest"
OUT = ROOT / "server/fonts"
PARTS = ["latin", "latin-ext", "cyrillic", "cyrillic-ext", "vietnamese", "symbols", "extra"]
SLANT = math.tan(math.radians(10))


def part(name, weight, folder):
    font = TTFont(SOURCE / f"files/onest-{name}-wght-normal.woff2")
    font = instantiateVariableFont(font, {"wght": weight})
    font.flavor = None
    path = folder / f"{name}-{weight}.ttf"
    font.save(path)
    return str(path)


def merge(weight, folder):
    options = Options()
    options.drop_tables = ["vhea", "vmtx", "STAT", "avar", "DSIG", "MVAR", "HVAR", "gasp"]
    return Merger(options=options).merge([part(name, weight, folder) for name in PARTS])


def lean(font):
    """Настоящего курсива у Onest нет, поэтому буквы наклоняются."""
    glyphs, table = font.getGlyphSet(), font["glyf"]
    for name in font.getGlyphOrder():
        record = DecomposingRecordingPen(glyphs)
        glyphs[name].draw(record)
        pen = TTGlyphPen(None)
        record.replay(TransformPen(pen, (1, 0, SLANT, 1, 0, 0)))
        table[name] = pen.glyph()
    font["post"].italicAngle = -10


def name(font, style, bold, italic):
    table = font["name"]
    table.names = [n for n in table.names if n.nameID in (0, 13, 14)]
    full = f"Onest {style}"
    for id, text in {1: "Onest", 2: style, 3: f"{full} CRM", 4: full, 5: "Version 1.000", 6: f"Onest-{style.replace(' ', '')}"}.items():
        table.setName(text, id, 3, 1, 0x409)
    font["OS/2"].usWeightClass = 700 if bold else 400
    font["OS/2"].fsSelection = (font["OS/2"].fsSelection & ~0x61) | (0x20 if bold else 0) | (0x01 if italic else 0) | (0 if bold or italic else 0x40)
    font["head"].macStyle = (1 if bold else 0) | (2 if italic else 0)


OUT.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory() as temp:
    for style, weight, italic in [("Regular", 400, False), ("Bold", 700, False), ("Italic", 400, True), ("Bold Italic", 700, True)]:
        font = merge(weight, Path(temp))
        if italic:
            lean(font)
        name(font, style, weight == 700, italic)
        font.save(OUT / f"Onest-{style.replace(' ', '')}.ttf")
        print(style, len(font.getGlyphOrder()))
shutil.copy(SOURCE / "LICENSE", OUT / "LICENSE")
