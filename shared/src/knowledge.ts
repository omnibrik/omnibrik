// База знаний: разделы, статьи, обязательное чтение. Здесь же разбор Markdown, сравнение и слияние правок: общие для сервера и интерфейса.
import type { Audience } from './company.ts';

export interface KbSection {
  id: string;
  parentId: string | null;
  name: string;
  /** Кто читает. null: как у раздела выше, а наверху все. Приходит только тому, кто управляет базой знаний. */
  readers?: Audience | null;
  writers?: Audience;
  write: boolean;
}
export interface KbItem {
  id: string;
  sectionId: string;
  title: string;
  /** Ещё не опубликована: видна только тем, кто пишет в этом разделе. */
  draft: boolean;
  /** Опубликована, но в черновике есть новая правка. */
  changed: boolean;
}
/** GET /api/knowledge */
export interface KbTree {
  sections: KbSection[];
  articles: KbItem[];
  /** Управляет ли человек разделами и доступом. */
  manages: boolean;
}
/** Статья, которую я обязан прочитать. */
export interface KbDuty {
  articleId: string;
  title: string;
  dueOn: string;
  late: boolean;
  /** Читал прошлую редакцию. */
  again: boolean;
}
export interface KbDraft {
  title: string;
  text: string;
  rev: number;
  by: string | null;
  at: string;
}
/** GET /api/knowledge/articles/:id */
export interface KbArticle {
  id: string;
  sectionId: string;
  title: string;
  text: string;
  /** null: ещё не опубликована. */
  version: number | null;
  publishedAt: string | null;
  ownerId: string | null;
  write: boolean;
  archived: boolean;
  /** Только тому, кто может писать. */
  draft: KbDraft | null;
  /** Публикует ли он сам. Нет: отправляет на проверку тому, кто управляет базой знаний. */
  publishes: boolean;
  /** Черновик ждёт проверки. Видят те, кто пишет в разделе. */
  asked: { by: string | null; at: string } | null;
  reviewMonths: number | null;
  reviewOn: string | null;
  /** Моя обязанность прочитать. null: не обязан или уже прочитал. */
  duty: KbDuty | null;
  readAt: string | null;
  /** Названия статей, на которые ведут ссылки. Закрытых здесь нет. */
  links: Record<string, string>;
}
/** GET /api/knowledge/waiting: что ждёт моей проверки. */
export interface KbWaiting {
  articleId: string;
  title: string;
  by: string | null;
  at: string;
}
export interface KbVersion {
  id: string;
  /** null: черновик, поверх которого записали другой. */
  no: number | null;
  title: string;
  authorId: string | null;
  at: string;
}
export interface KbMust {
  /** Оба пустые: все. */
  roleId: string | null;
  userId: string | null;
  days: number;
}
/** GET /api/knowledge/articles/:id/readers */
export interface KbReaders {
  musts: KbMust[];
  people: { userId: string; state: 'read' | 'waiting' | 'late' | 'closed'; dueOn: string | null; readAt: string | null }[];
}
/** GET /api/knowledge/search */
export interface KbHit {
  id: string;
  title: string;
  section: string;
  /** Найденное место. Совпавшие слова стоят между знаками \u0001 и \u0002. */
  place: string;
}
export const HIT = ['\u0001', '\u0002'] as const;

// ——— Ссылки внутри статьи ———

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const articleUrl = (id: string): string => `/knowledge/a/${id}`;
/** Видео отмечено в самом адресе: по нему видно, что рисовать, ещё до загрузки. */
export const fileUrl = (id: string, mime = ''): string => `/api/files/${id}${mime.startsWith('video/') ? '#video' : ''}`;
const only = (re: string) => new RegExp(`^${re}$`, 'i');
const [ARTICLE, FILE] = [only(`/knowledge/a/(${ID})`), only(`/api/files/(${ID})(?:#video)?`)];
export const articleOf = (href: string): string | null => ARTICLE.exec(href.trim())?.[1].toLowerCase() ?? null;
export const fileOf = (href: string): string | null => FILE.exec(href.trim())?.[1].toLowerCase() ?? null;
/** Адрес страницы самой CRM. Всё остальное, начатое с косой черты, ссылкой не становится: «//чужой.сайт» и «/api/…» тоже. */
const PAGES = /^\/(knowledge|company|bases|processes|requests|tasks|calculators|reports|motivation|s)(\/[\w-]+)*(\?[\w=&%.-]*)?(#[\w-]*)?$/;
export const pageLink = (href: string): string | null => (PAGES.test(href.trim()) ? href.trim() : null);

/** [подпись](адрес) и ![подпись](адрес). В подписи может стоять экранированная скобка. */
const LINK = /(!?)\[((?:\\.|[^\]\\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;
export interface MdLink {
  image: boolean;
  label: string;
  href: string;
}
export const linksOf = (text: string): MdLink[] => [...text.matchAll(LINK)].map(([, mark, label, href]) => ({ image: !!mark, label, href }));
/** null: оставить как есть. */
export const mapLinks = (text: string, fn: (l: MdLink) => string | null): string =>
  text.replace(LINK, (whole, mark: string, label: string, href: string) => fn({ image: !!mark, label, href }) ?? whole);
export const mdLabel = (s: string): string => s.replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ').trim();
export const linkedArticles = (text: string): string[] => [...new Set(linksOf(text).flatMap((l) => articleOf(l.href) ?? []))];
export const linkedFiles = (text: string): string[] => [...new Set(linksOf(text).flatMap((l) => fileOf(l.href) ?? []))];

/** Обычный текст для поиска. Подписи ссылок на статьи не попадают: иначе открытая статья выдала бы название закрытой. */
export function plainText(md: string): string {
  return mapLinks(md, (l) => (articleOf(l.href) ? ' ' : l.label.replace(/\\(.)/g, '$1')))
    .replace(/^\s*(```|~~~).*$/gm, '')
    .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/gm, '')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+(\[[ xXхХ]\]\s+)?/gm, '')
    .replace(/<[^>\n]{1,200}>/g, ' ')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\|/g, ' ')
    .replace(/\\([\\`*_{}[\]()#+.!|>-])/g, '$1')
    .replace(/[ \t\u0000-\u0008]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

// ——— Сравнение ———

export interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
}
/** Самые большие статьи сравниваются блоком: таблица длин стала бы больше самой статьи. */
const MAX_CELLS = 4_000_000;
function common(a: string[], b: string[]): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let [enda, endb] = [a.length, b.length];
  while (enda > start && endb > start && a[enda - 1] === b[endb - 1]) [enda, endb] = [enda - 1, endb - 1];
  const out: [number, number][] = Array.from({ length: start }, (_, i) => [i, i]);
  const [n, m] = [enda - start, endb - start];
  if (n && m && n * m <= MAX_CELLS) {
    const w = m + 1;
    const len = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i * w + j] = a[start + i] === b[start + j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (a[start + i] === b[start + j]) out.push([start + i++, start + j++]);
      else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++;
      else j++;
    }
  }
  for (let i = enda, j = endb; i < a.length; i++, j++) out.push([i, j]);
  return out;
}
const lines = (s: string): string[] => s.replaceAll('\r\n', '\n').split('\n');
export function diffLines(before: string, after: string): DiffLine[] {
  const [a, b] = [lines(before), lines(after)];
  const out: DiffLine[] = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...common(a, b), [a.length, b.length] as [number, number]]) {
    while (i < x) out.push({ kind: 'del', text: a[i++] });
    while (j < y) out.push({ kind: 'add', text: b[j++] });
    if (x < a.length) out.push({ kind: 'same', text: a[x] });
    [i, j] = [x + 1, y + 1];
  }
  return out;
}

/**
 * Соединяет две правки одного текста. Разные места сходятся сами. Там, где оба меняли одно и то же, остаются оба варианта
 * подряд, сначала чужой, и clashes называет, сколько таких мест.
 */
export function mergeTexts(base: string, mine: string, theirs: string): { text: string; clashes: number } {
  const [o, a, b] = [lines(base), lines(mine), lines(theirs)];
  const [inA, inB] = [new Map(common(o, a)), new Map(common(o, b))];
  const out: string[] = [];
  let clashes = 0;
  let [i, x, y] = [0, 0, 0];
  /** Правка только дописала строки до или после прежних, а сами прежние не тронула. */
  const grown = (part: string[], old: string[]): 'after' | 'before' | null => {
    const has = (at: number) => old.every((line, i) => part[at + i] === line);
    return !old.length || part.length <= old.length ? null : has(0) ? 'after' : has(part.length - old.length) ? 'before' : null;
  };
  const join = (oldPart: string[], my: string[], their: string[]) => {
    const [was, m, t] = [oldPart.join('\n'), my.join('\n'), their.join('\n')];
    if (m === t || (t === was && their.length === oldPart.length)) out.push(...my);
    else if (m === was && my.length === oldPart.length) out.push(...their);
    // Один переписал строку, другой дописал рядом с ней: спорить не о чем.
    else if (!!grown(my, oldPart) !== !!grown(their, oldPart)) {
      const [more, rest] = grown(my, oldPart) ? [my, their] : [their, my];
      out.push(...(grown(more, oldPart) === 'after' ? [...rest, ...more.slice(oldPart.length)] : [...more.slice(0, -oldPart.length), ...rest]));
    } else {
      clashes++;
      out.push(...their, ...my);
    }
  };
  while (i <= o.length) {
    // Следующая строка, которую не трогал никто: до неё лежит один спорный или спокойный кусок.
    let k = i;
    while (k < o.length && !(inA.has(k) && inB.has(k))) k++;
    const [toA, toB] = k < o.length ? [inA.get(k)!, inB.get(k)!] : [a.length, b.length];
    join(o.slice(i, k), a.slice(x, toA), b.slice(y, toB));
    if (k < o.length) out.push(o[k]);
    [i, x, y] = [k + 1, toA + 1, toB + 1];
  }
  return { text: out.join('\n'), clashes };
}
