// Какие знаки есть в шрифтах PDF. Знак, которого нет в Onest, берётся из Roboto, иначе на его месте была бы пустая рамка.
import { readFileSync } from 'node:fs';
import { FONT_FILES } from '../../core/pdf.ts';

type Font = keyof typeof FONT_FILES;
/** Таблица cmap формата 4: в ней записаны все знаки основной плоскости Юникода. */
function readCmap(font: Buffer): (code: number) => boolean {
  const tables = font.readUInt16BE(4);
  let cmap = 0;
  for (let i = 0; i < tables; i++) if (font.toString('latin1', 12 + i * 16, 16 + i * 16) === 'cmap') cmap = font.readUInt32BE(12 + i * 16 + 8);
  let at = 0;
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const sub = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (font.readUInt16BE(sub) === 4) at = sub;
  }
  if (!at) return () => true;
  const twice = font.readUInt16BE(at + 6);
  const [ends, starts, deltas, offsets] = [at + 14, at + 16 + twice, at + 16 + twice * 2, at + 16 + twice * 3];
  return (code) => {
    for (let i = 0; i < twice; i += 2) {
      if (code > font.readUInt16BE(ends + i)) continue;
      const start = font.readUInt16BE(starts + i);
      if (code < start || code === 0xffff) return false;
      const offset = font.readUInt16BE(offsets + i);
      const glyph = offset ? font.readUInt16BE(offsets + i + offset + (code - start) * 2) : code;
      return glyph !== 0 && ((glyph + font.readUInt16BE(deltas + i)) & 0xffff) !== 0;
    }
    return false;
  };
}
const read = new Map<Font, (code: number) => boolean>();
const known = new Map<number, Font | null>();
/** В каком шрифте есть знак. null: ни в одном. */
export function fontOf(code: number): Font | null {
  let font = known.get(code);
  if (font === undefined) {
    font = (['Onest', 'Roboto'] as const).find((name) => {
      let has = read.get(name);
      if (!has) read.set(name, (has = readCmap(readFileSync(FONT_FILES[name]))));
      return has(code);
    }) ?? null;
    known.set(code, font);
  }
  return font;
}
/** Все ли знаки можно напечатать. */
export const printable = (text: string): boolean => [...text].every((x) => fontOf(x.codePointAt(0)!) !== null);

/** Делит текст на куски одного шрифта. lost собирает знаки, которых нет нигде. */
export function runs(text: string, lost: Set<string>): { text: string; font: Font }[] {
  const out: { text: string; font: Font }[] = [];
  for (const x of text) {
    const code = x.codePointAt(0)!;
    // Соединители и указатели направления ничего не рисуют.
    if ((code >= 0x200b && code <= 0x200f) || code === 0xfeff || (code >= 0xfe00 && code <= 0xfe0f)) continue;
    const font = code === 10 ? 'Onest' : fontOf(code);
    if (!font) lost.add(x);
    const last = out.at(-1);
    if (last && last.font === (font ?? last.font)) last.text += x;
    else out.push({ text: x, font: font ?? 'Onest' });
  }
  return out;
}
