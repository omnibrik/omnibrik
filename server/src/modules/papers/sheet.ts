// Лист, готовый к печати: все значения уже подставлены, остались только текст и картинки. Он же лежит в очереди, пока файлы не собраны.
import type { Align, PaperDef } from '@crm/shared/papers';

/** Кусок строки. page: сюда встанет номер страницы, его знает только сам файл. */
export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  url?: string;
  page?: 'no' | 'count';
}
export interface Para {
  spans: Span[];
  /** Пункт списка: «•» или «1.». */
  mark?: string;
}
export type Wide = Align | 'justify';
export interface Column {
  title: string;
  align: Align;
  /** Доля ширины в процентах. 0: по содержимому. */
  width: number;
}
export type SheetBlock =
  | { kind: 'text'; paras: Para[]; align: Wide; size: number; head?: 1 | 2 }
  | { kind: 'table'; columns: Column[]; rows: string[][]; /** Строка итога: по значению на столбец. */ total: string[] | null }
  | { kind: 'sides'; sides: { title: string; lines: { label: string; value: string }[] }[] }
  /** file: id файла. Ширина в миллиметрах, высота считается по самой картинке. */
  | { kind: 'image'; file: string; width: number; align: Align }
  | { kind: 'code'; type: 'qr' | 'code128' | 'ean13'; text: string; size: number; caption: string; align: Align }
  | { kind: 'sign'; sides: string[] }
  | { kind: 'line' }
  | { kind: 'break' };
export interface Sheet {
  title: string;
  lang: PaperDef['lang'];
  size: number;
  /** Ширина, высота и поля листа в миллиметрах. */
  page: { width: number; height: number; margin: number };
  header: { paras: Para[]; align: Align };
  footer: { paras: Para[]; align: Align };
  blocks: SheetBlock[];
}
export type Cells = Record<string, string>;
/** Значения для меток готового файла Word: { метка: текст }, у повтора список таких же наборов. */
export interface WordData {
  file: string;
  title: string;
  values: Cells;
  loops: Record<string, Cells[]>;
}
export type Content = { sheet: Sheet } | { word: WordData };

export interface Picture {
  type: 'png' | 'jpg';
  data: Uint8Array;
  width: number;
  height: number;
}
/** Задание для потока, который собирает файлы. */
export type Job =
  | { kind: 'sheet'; sheet: Sheet; pictures: Record<string, Picture>; pdf: boolean; word: boolean }
  | { kind: 'fill'; file: Uint8Array; data: WordData }
  | { kind: 'tags'; file: Uint8Array };
export interface Made {
  pdf?: Uint8Array;
  word?: Uint8Array;
  /** Сколько страниц в PDF. */
  pages?: number;
  /** Знаки, которых нет в шрифтах: в PDF вместо них пустые места. */
  lost?: string;
}
export interface Tags {
  /** Файл без лишнего: его и храним. */
  file: Uint8Array;
  tags: { name: string; kind: 'open' | 'close' | 'value' }[];
}
/** error: текст для человека. null: подробностей нет. */
export type Answer = { id: number; made: Made | Tags } | { id: number; error: string | null };

/** Ошибка, текст которой можно показать человеку. */
export class PaperError extends Error {}

export const MM = 72 / 25.4;
/** Ширина рабочей части листа в миллиметрах. */
export const innerWidth = (s: Sheet): number => s.page.width - s.page.margin * 2;
/** Доли ширины столбцов: у столбца без своей ширины она зависит от самого длинного слова и длины текста. */
export function columnParts(columns: Column[], rows: string[][]): number[] {
  const given = columns.reduce((n, c) => n + Math.max(0, c.width), 0);
  const need = columns.map((c, i) => {
    const texts = [c.title, ...rows.slice(0, 500).map((r) => r[i] ?? '')];
    const word = Math.max(3, ...texts.map((t) => Math.max(...t.split(/[ \n]/).map((w) => w.length))));
    const line = Math.max(...texts.map((t) => Math.max(...t.split('\n').map((l) => l.length))));
    return Math.min(30, word) + Math.min(40, line) / 2 + 2;
  });
  const free = columns.reduce((n, c, i) => n + (c.width > 0 ? 0 : need[i]), 0);
  const rest = Math.max(100 - given, free ? 25 : 0);
  const all = columns.map((c, i) => (c.width > 0 ? c.width : (need[i] / free) * rest));
  const sum = all.reduce((a, b) => a + b, 0) || 1;
  return all.map((x) => x / sum);
}
/** Сколько строк займёт колонтитул: место под него отводится заранее. */
export function bandLines(paras: Para[], s: Sheet): number {
  const perLine = Math.max(8, (innerWidth(s) * MM) / (bandSize(s) * 0.55));
  return paras.reduce((n, p) => n + p.spans.map((x) => x.text).join('').split('\n').reduce((k, l) => k + Math.max(1, Math.ceil(l.length / perLine)), 0), 0);
}
export const bandSize = (s: Sheet): number => Math.max(5, s.size - 1.5);
export const headSize = (s: Sheet, head: 1 | 2): number => (head === 1 ? s.size * 1.8 : s.size * 1.25);
