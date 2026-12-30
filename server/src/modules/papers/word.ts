// Лист в Word.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AlignmentType, BorderStyle, Document, ExternalHyperlink, Footer, Header, ImageRun, Packer, PageNumber, PageOrientation, Paragraph, Table, TableLayoutType, TableRow, TableCell, TabStopType, TextRun, WidthType, convertMillimetersToTwip, type IParagraphOptions, type ParagraphChild } from 'docx';
import { LANGS } from '@crm/shared/i18n';
import { ONEST } from '../../core/pdf.ts';
import { codePng } from './codes.ts';
import { bandSize, columnParts, headSize, innerWidth, type Para, type Picture, type Sheet, type SheetBlock, type Wide } from './sheet.ts';

const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED } as const;
const DARK = '1C1C1A';
const SOFT = '6B6B66';
const RULE = 'C9C9C4';
const NONE = { style: BorderStyle.NONE, size: 0, color: 'auto' };
const BARE = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
/** Картинки в docx меряются точками по 96 на дюйм. */
const px = (mm: number) => Math.round((mm / 25.4) * 96);

export async function sheetWord(sheet: Sheet, pictures: Record<string, Picture>): Promise<Buffer> {
  const { page, size } = sheet;
  const half = (points: number) => Math.round(points * 2);
  const twip = (points: number) => Math.round(points * 20);
  const wide = convertMillimetersToTwip(innerWidth(sheet));

  const words = (text: string, o: { bold?: boolean; italics?: boolean; size: number; color?: string }): TextRun[] =>
    text.split('\n').map((t, i) => new TextRun({ text: t, bold: o.bold, italics: o.italics, size: half(o.size), color: o.color, ...(i ? { break: 1 } : {}) }));
  const children = (p: Para, o: { size: number; bold?: boolean; color?: string }): ParagraphChild[] =>
    p.spans.flatMap((s): ParagraphChild[] => {
      const look = { size: o.size, color: o.color, bold: s.bold ?? o.bold, italics: s.italic };
      if (s.page) return [new TextRun({ children: [s.page === 'no' ? PageNumber.CURRENT : PageNumber.TOTAL_PAGES], size: half(o.size), color: o.color, bold: look.bold })];
      return s.url ? [new ExternalHyperlink({ link: s.url, children: [new TextRun({ text: s.text, size: half(o.size), underline: {}, color: o.color })] })] : words(s.text, look);
    });
  const paras = (list: Para[], align: Wide, o: { size: number; bold?: boolean; color?: string; after?: number; extra?: IParagraphOptions }): Paragraph[] =>
    list.map((p, i) => {
      const next = list[i + 1];
      const after = twip(next ? (p.mark && next.mark ? o.size * 0.15 : o.size * 0.5) : (o.after ?? 0));
      const inset = twip(o.size * ((p.mark?.length ?? 0) > 2 ? 2 : 1.4));
      return new Paragraph({
        ...o.extra, alignment: ALIGN[p.mark && align !== 'justify' ? 'left' : align], spacing: { after },
        ...(p.mark ? { indent: { left: inset, hanging: inset }, tabStops: [{ type: TabStopType.LEFT, position: inset }] } : {}),
        children: [...(p.mark ? [new TextRun({ text: `${p.mark}\t`, size: half(o.size) })] : []), ...children(p, o)],
      });
    });
  const small = (text: string, o: { bold?: boolean; color?: string; align?: Wide; size?: number; after?: number; keep?: boolean } = {}) =>
    new Paragraph({ alignment: ALIGN[o.align ?? 'left'], spacing: { after: twip(o.after ?? 0) }, keepNext: o.keep, children: words(text, { bold: o.bold, color: o.color, size: o.size ?? size }) });
  const picture = (type: 'png' | 'jpg', data: Uint8Array, width: number, ratio: number, align: Wide, after: number) => {
    const height = Math.min(width * ratio, page.height - page.margin * 2 - 5);
    return new Paragraph({ alignment: ALIGN[align], spacing: { after: twip(after) }, children: [new ImageRun({ type, data: Buffer.from(data), transformation: { width: px(height / ratio), height: px(height) } })] });
  };

  const gap = size * 0.9;
  const spacer = () => new Paragraph({ spacing: { after: 0, line: twip(gap), lineRule: 'exact' }, children: [] });
  const block = async (b: SheetBlock, i: number): Promise<(Paragraph | Table)[]> => {
    switch (b.kind) {
      case 'text':
        return b.head
          ? paras(b.paras, b.align, { size: headSize(sheet, b.head), bold: true, after: b.head === 1 ? gap : size * 0.5, extra: { keepNext: true, outlineLevel: b.head - 1 } })
          : paras(b.paras, b.align, { size: b.size, after: gap });
      case 'table': {
        const parts = columnParts(b.columns, b.rows).map((p) => Math.floor(p * wide));
        const rule = (color: string, width: number) => ({ style: BorderStyle.SINGLE, size: width, color });
        const cell = (text: string, c: number, bold: boolean, borders: { top?: ReturnType<typeof rule>; bottom?: ReturnType<typeof rule> }) => new TableCell({
          width: { size: parts[c], type: WidthType.DXA }, borders: { left: NONE, right: NONE, top: borders.top ?? NONE, bottom: borders.bottom ?? NONE },
          margins: { top: twip(size * 0.3), bottom: twip(size * 0.3), left: c ? twip(Math.min(5, size * 0.5)) : 0, right: c === parts.length - 1 ? 0 : twip(Math.min(5, size * 0.5)) },
          children: [small(text, { bold, align: b.columns[c].align })],
        });
        const [dark, light] = [rule(DARK, 7), rule(RULE, 4)];
        return [new Table({
          width: { size: parts.reduce((a, x) => a + x, 0), type: WidthType.DXA }, columnWidths: parts, layout: TableLayoutType.FIXED, borders: BARE,
          rows: [
            new TableRow({ tableHeader: true, cantSplit: true, children: b.columns.map((c, n) => cell(c.title, n, true, { bottom: dark })) }),
            ...b.rows.map((r, k) => new TableRow({ cantSplit: true, children: r.map((t, n) => cell(t, n, false, { bottom: b.total && k === b.rows.length - 1 ? dark : light })) })),
            ...(b.total ? [new TableRow({ cantSplit: true, children: b.total.map((t, n) => cell(t, n, true, {})) })] : []),
          ],
        }), spacer()];
      }
      case 'sides':
      case 'sign': {
        const each = Math.floor(wide / 2);
        const cells = b.kind === 'sides'
          ? b.sides.map((s) => [...(s.title ? [small(s.title, { bold: true, after: size * 0.4 })] : []), ...s.lines.map((l) => new Paragraph({ spacing: { after: twip(size * 0.15) }, children: [...(l.label ? words(`${l.label}: `, { size, color: SOFT }) : []), ...words(l.value, { size })] }))])
          : b.sides.map((s) => [new Paragraph({ spacing: { before: twip(size * 2.4), after: 0 }, border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: DARK, space: 1 } }, keepNext: true, children: [new TextRun({ text: ' ', size: half(size * 0.5) })] }), small(s, { size: size * 0.9, color: SOFT })]);
        if (cells.length < 2) cells.push([]);
        return [new Table({
          width: { size: each * 2, type: WidthType.DXA }, columnWidths: [each, each], layout: TableLayoutType.FIXED, borders: BARE,
          rows: [new TableRow({ cantSplit: b.kind === 'sign', children: cells.map((c, n) => new TableCell({ width: { size: each, type: WidthType.DXA }, borders: { top: NONE, bottom: NONE, left: NONE, right: NONE }, margins: { left: n ? twip(10) : 0, right: n ? 0 : twip(10), top: 0, bottom: 0 }, children: c.length ? c : [small('')] })) })],
        }), spacer()];
      }
      case 'image': {
        const p = pictures[b.file];
        return p ? [picture(p.type, p.data, Math.min(b.width, innerWidth(sheet)), p.height / p.width, b.align, gap)] : [];
      }
      case 'code': {
        const code = await codePng(b);
        return [picture('png', code.data, Math.min(b.size, innerWidth(sheet)), code.height / code.width, b.align, b.caption ? size * 0.3 : gap), ...(b.caption ? [small(b.caption, { align: b.align, size: size * 0.9, after: gap })] : [])];
      }
      case 'line': return [new Paragraph({ spacing: { after: twip(gap), line: 20, lineRule: 'exact' }, border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: RULE, space: 1 } }, children: [] })];
      case 'break': return i === sheet.blocks.length - 1 ? [] : [new Paragraph({ pageBreakBefore: true, spacing: { after: 0, line: 20, lineRule: 'exact' }, children: [] })];
    }
  };
  const body: (Paragraph | Table)[] = [];
  for (const [i, b] of sheet.blocks.entries()) body.push(...(await block(b, i)));

  const margin = convertMillimetersToTwip(page.margin);
  const band = (x: Sheet['header']) => paras(x.paras, x.align, { size: bandSize(sheet), color: SOFT });
  // Колонтитул стоит внутри поля листа, а если поле узкое, Word сам отодвинет текст.
  const edge = Math.max(200, Math.min(margin, convertMillimetersToTwip(10)));
  const [w, h] = [page.width, page.height].map(convertMillimetersToTwip);
  const doc = new Document({
    title: sheet.title, creator: '', lastModifiedBy: '', description: '',
    styles: { default: { document: { run: { font: 'Onest', size: half(size), color: DARK, language: { value: LANGS[sheet.lang].locale } }, paragraph: { spacing: { line: 276 } } } } },
    // Шрифт едет вместе с документом: на чужом компьютере он будет выглядеть так же.
    fonts: [{ name: 'Onest', data: face('Regular'), bold: face('Bold'), italic: face('Italic'), boldItalic: face('BoldItalic') }],
    sections: [{
      // У листа набок docx сам меняет стороны местами.
      properties: { page: { size: w > h ? { width: h, height: w, orientation: PageOrientation.LANDSCAPE } : { width: w, height: h }, margin: { top: margin, bottom: margin, left: margin, right: margin, header: edge, footer: edge } } },
      headers: sheet.header.paras.length ? { default: new Header({ children: band(sheet.header) }) } : undefined,
      footers: sheet.footer.paras.length ? { default: new Footer({ children: band(sheet.footer) }) } : undefined,
      children: body.length ? body : [new Paragraph('')],
    }],
  });
  return Packer.toBuffer(doc);
}
const faces = new Map<string, Buffer>();
function face(name: string): Buffer {
  let f = faces.get(name);
  if (!f) faces.set(name, (f = readFileSync(join(ONEST, `Onest-${name}.ttf`))));
  return f;
}
