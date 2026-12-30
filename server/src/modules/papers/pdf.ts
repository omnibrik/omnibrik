// Лист в PDF.
import type { Content, CustomTableLayout, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { LANGS } from '@crm/shared/i18n';
import { makePdf } from '../../core/pdf.ts';
import { codeSvg } from './codes.ts';
import { runs } from './glyphs.ts';
import { bandLines, bandSize, columnParts, headSize, innerWidth, MM, type Made, type Para, type Picture, type Sheet, type SheetBlock, type Wide } from './sheet.ts';

const DARK = '#1c1c1a';
const SOFT = '#6b6b66';
const RULE = '#c9c9c4';

export async function sheetPdf(sheet: Sheet, pictures: Record<string, Picture>): Promise<Pick<Made, 'pdf' | 'pages' | 'lost'>> {
  const lost = new Set<string>();
  const { page, size } = sheet;
  const wide = innerWidth(sheet) * MM;
  const margin = page.margin * MM;
  const line = 1.25;

  const spans = (p: Para, pages?: { no: number; count: number }): Content[] =>
    p.spans.flatMap((s) => runs(s.page ? String(pages ? pages[s.page] : '') : s.text, lost).map((r) => ({ ...r, bold: s.bold, italics: s.italic, ...(s.url ? { link: s.url, decoration: 'underline' as const } : {}) })));
  const plain = (text: string) => runs(text, lost);
  const paras = (list: Para[], align: Wide, fontSize: number, pages?: { no: number; count: number }): Content[] =>
    list.map((p, i): Content => {
      const text = spans(p, pages);
      const next = list[i + 1];
      const margin: [number, number, number, number] = [0, 0, 0, !next ? 0 : p.mark && next.mark ? fontSize * 0.15 : fontSize * 0.5];
      if (!p.mark) return { text: text.length ? text : ' ', alignment: align, fontSize, margin };
      return { columns: [{ width: fontSize * (p.mark.length > 2 ? 2 : 1.4), text: p.mark }, { width: '*', text, alignment: align === 'justify' ? 'justify' : 'left' }], fontSize, margin };
    });

  const gap = size * 0.9;
  const body = (b: SheetBlock, i: number): Content => {
    const below: [number, number, number, number] = [0, 0, 0, i === sheet.blocks.length - 1 ? 0 : gap];
    switch (b.kind) {
      case 'text': {
        const fontSize = b.head ? headSize(sheet, b.head) : b.size;
        const stack = paras(b.paras, b.align, fontSize);
        return b.head ? { stack, bold: true, lineHeight: 1.1, margin: [0, b.head === 2 && i ? size * 0.4 : 0, 0, b.head === 1 ? gap : size * 0.5], headlineLevel: b.head } : { stack, margin: below };
      }
      case 'table': {
        const parts = columnParts(b.columns, b.rows);
        const pad = Math.min(5, size * 0.5);
        const cell = (text: string, c: number, bold = false) => ({ text: plain(text), alignment: b.columns[c].align, bold });
        const longest = Math.max(0, ...b.rows.flat().map((t) => t.length));
        const last = b.rows.length + (b.total ? 1 : 0);
        const layout: CustomTableLayout = {
          hLineWidth: (n) => (n === 0 ? 0 : n === 1 ? 0.9 : b.total && n === last ? 0.9 : n > last ? 0 : 0.4),
          hLineColor: (n) => (n === 1 || (b.total && n === last) ? DARK : RULE),
          vLineWidth: () => 0,
          paddingLeft: (n) => (n ? pad : 0), paddingRight: (n) => (n === b.columns.length - 1 ? 0 : pad), paddingTop: () => size * 0.35, paddingBottom: () => size * 0.35,
        };
        return {
          margin: below, layout,
          table: {
            // Строку длиннее листа нельзя удержать целиком: она так и осталась бы ненапечатанной.
            headerRows: 1, dontBreakRows: longest < 1200, widths: parts.map((p, n) => Math.max(4, p * wide - (n ? pad : 0) - (n === parts.length - 1 ? 0 : pad))),
            body: [b.columns.map((c, n) => ({ ...cell(c.title, n, true), fontSize: size * 0.92 })), ...b.rows.map((r) => r.map((t, n) => cell(t, n))), ...(b.total ? [b.total.map((t, n) => cell(t, n, true))] : [])],
          },
        };
      }
      case 'sides':
        return {
          margin: below, columnGap: 20,
          columns: b.sides.map((s) => ({
            width: '*',
            stack: [...(s.title ? [{ text: plain(s.title), bold: true, margin: [0, 0, 0, size * 0.4] as [number, number, number, number] }] : []), ...s.lines.map((l) => ({ text: [...(l.label ? plain(`${l.label}: `).map((r) => ({ ...r, color: SOFT })) : []), ...plain(l.value)], margin: [0, 0, 0, size * 0.15] as [number, number, number, number] }))],
          })),
        };
      case 'image': {
        const p = pictures[b.file];
        if (!p) return { text: '' };
        return { image: `data:image/${p.type === 'png' ? 'png' : 'jpeg'};base64,${Buffer.from(p.data).toString('base64')}`, fit: [Math.min(b.width * MM, wide), page.height * MM - margin * 2 - size], alignment: b.align, margin: below };
      }
      case 'code': {
        const width = Math.min(b.size * MM, wide);
        const caption = b.caption && { text: plain(b.caption), alignment: b.align, fontSize: size * 0.9, margin: [0, size * 0.3, 0, 0] as [number, number, number, number] };
        return { stack: [{ svg: codeSvg(b), width, alignment: b.align }, ...(caption ? [caption] : [])], margin: below, unbreakable: true };
      }
      case 'sign':
        return {
          margin: [0, size * 2.4, 0, i === sheet.blocks.length - 1 ? 0 : gap], columnGap: 30, unbreakable: true,
          columns: [...b.sides, ...(b.sides.length < 2 ? [''] : [])].map((text) => (text === '' && b.sides.length < 2 ? { width: '*', text: '' } : { width: '*', stack: [{ canvas: [{ type: 'line' as const, x1: 0, y1: 0, x2: (wide - 30) / 2, y2: 0, lineWidth: 0.7, lineColor: DARK }] }, { text: plain(text || ' '), fontSize: size * 0.9, color: SOFT, margin: [0, size * 0.3, 0, 0] as [number, number, number, number] }] })),
        };
      case 'line': return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: wide, y2: 0, lineWidth: 0.7, lineColor: RULE }], margin: below };
      case 'break': return { text: '', pageBreak: 'after' };
    }
  };

  const band = bandSize(sheet);
  const [top, bottom] = [sheet.header, sheet.footer].map((x) => (x.paras.length ? bandLines(x.paras, sheet) * band * line + size : 0));
  /** Колонтитул стоит в поле листа, как в Word, и отодвигает текст, только когда не помещается. */
  const edge = Math.min(margin, 10 * MM);
  const [above, under] = [top, bottom].map((x) => (x ? Math.max(margin, edge + x) : margin));
  let pages = 0;
  const doc: TDocumentDefinitions = {
    pageSize: { width: page.width * MM, height: page.height * MM }, pageOrientation: page.width > page.height ? 'landscape' : 'portrait',
    pageMargins: [margin, above, margin, under],
    defaultStyle: { font: 'Onest', fontSize: size, lineHeight: line, color: DARK },
    info: { title: sheet.title }, language: LANGS[sheet.lang].locale, displayTitle: true,
    content: sheet.blocks.map(body),
    header: (no, count) => (top ? { stack: paras(sheet.header.paras, sheet.header.align, band, { no, count }), color: SOFT, margin: [margin, edge, margin, 0] } : null),
    footer: (no, count) => {
      pages = count;
      return bottom ? { stack: paras(sheet.footer.paras, sheet.footer.align, band, { no, count }), color: SOFT, margin: [margin, under - edge - bottom + size, margin, 0] } : null;
    },
    // Заголовок не остаётся внизу страницы один.
    pageBreakBefore: (node, near) => !!node.headlineLevel && node.startPosition.verticalRatio > 0.05 && near.getFollowingNodesOnPage().length === 0 && near.getNodesOnNextPage().length > 0,
  };
  const pdf = await makePdf(doc);
  return { pdf, pages, ...(lost.size ? { lost: [...lost].slice(0, 20).join(' ') } : {}) };
}
