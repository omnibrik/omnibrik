// Содержание справки: оглавление, ссылки и поиск. Загружает страницы load.ts, рисует index.tsx.
export interface Topic {
  /** admin/tables */
  id: string;
  title: string;
  about: string;
  group: string;
}
export interface Help {
  topics: Topic[];
  groups: string[];
  text: (id: string) => string | undefined;
}
/** Текст без первого заголовка: его показывает страница. */
const body = (raw: string): string => raw.replaceAll('\r\n', '\n').replace(/^# .*\n+/, '');

/** Разделы и порядок страниц записаны в оглавлении docs/<язык>/README.md. */
export function topicsOf(pages: Map<string, string>): Help {
  const topics: Topic[] = [];
  let group = '';
  for (const line of body(pages.get('README') ?? '').split('\n')) {
    const head = /^## (.+)$/.exec(line);
    const item = /^- \[([^\]]+)\]\(([^)]+)\.md\)(?:: (.+))?$/.exec(line);
    if (head) group = head[1];
    else if (item) topics.push({ id: item[2], title: item[1], about: item[3] ?? '', group });
  }
  return { topics, groups: [...new Set(topics.map((t) => t.group))], text: (id) => (id === 'README' || !pages.has(id) ? undefined : body(pages.get(id)!)) };
}

/** Куда ведёт ссылка со страницы from. Своя страница: /help/…, остальное лежит в самом проекте. */
export function target(from: string, href: string): { page: string; at: string } | { file: string } | null {
  if (/^[a-z][a-z\d+.-]*:|^#/i.test(href)) return null;
  const [path, at = ''] = href.split('#');
  const out = ['docs', 'x', ...from.split('/').slice(0, -1)];
  for (const part of path.split('/')) {
    if (part === '..') out.pop();
    else if (part !== '.') out.push(part);
  }
  return out[0] === 'docs' && out[1] === 'x' && path.endsWith('.md') ? { page: out.slice(2).join('/').replace(/\.md$/, ''), at } : { file: out.join('/') };
}

// ——— Поиск ———

const plain = (s: string): string => s.toLowerCase().replaceAll('ё', 'е');
/** Мессенджеры в справке названы так, как пишут их сами, а ищут их и по-русски. */
const KNOWN: [RegExp, string][] = [[/^инст(аграм.*|[аеуы]|ой)$/, 'instagram'], [/^(в[ао]|уо)т?[сц]апп?.{0,3}$/, 'whatsapp']];
/** Без окончания: «отпуска» находит «отпуск». Для справки точный разбор слова не нужен. */
const stem = (w: string): string => (w.length > 7 ? w.slice(0, -3) : w.length > 6 ? w.slice(0, -2) : w.length > 4 ? w.slice(0, -1) : w);
export const wordsOf = (q: string): string[] => plain(q).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1).map((w) => stem(KNOWN.find(([like]) => like.test(w))?.[1] ?? w));
/** Текст без разметки. */
const unmarked = (s: string): string => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').trim();
const bare = (s: string): string => unmarked(s.replace(/^\s*(?:[-*]|\d+\.|>)\s+/, '').replace(/^\||\|$/g, '').replaceAll('|', ' · '));

export interface Found {
  topic: Topic;
  /** Заголовок раздела, в котором нашлось. Пусто: в начале страницы. */
  at: string;
  text: string;
  score: number;
}
/** По одному, лучшему месту с каждой страницы. Всех слов вместе нет нигде: показываем, где есть почти все. */
export function search(help: Help, q: string): Found[] {
  const words = wordsOf(q);
  if (!words.length) return [];
  const exact = find(help, words, words.length);
  return exact.length || words.length < 2 ? exact : find(help, words, words.length - 1);
}
function find(help: Help, words: string[], least: number): Found[] {
  const has = (text: string) => { const p = ` ${plain(text)}`; return words.filter((w) => new RegExp(`[^\\p{L}\\p{N}]${w}`, 'u').test(p)).length; };
  const out: Found[] = [];
  for (const topic of help.topics) {
    const text = help.text(topic.id) ?? '';
    if (has(`${topic.title} ${topic.about} ${text}`) < least) continue;
    let at = '', code = false;
    let best: Found = { topic, at: '', text: topic.about, score: has(topic.about) * 2 };
    for (const line of text.split('\n')) {
      if (line.startsWith('```')) code = !code;
      const head = !code && /^#{2,4} (.+)$/.exec(line);
      if (head) at = unmarked(head[1]);
      if (!line.trim() || /^[|\s:-]+$/.test(line)) continue;
      const score = has(line) * 2 + has(at) + (!head ? 0 : has(line) === words.length ? 8 : 3);
      if (has(line) && score > best.score) best = { topic, at, text: head ? '' : bare(line), score };
    }
    out.push({ ...best, score: best.score + has(topic.title) * 6 });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 12);
}
/** Кусок строки вокруг первого найденного слова, разбитый на части: нечётные нужно выделить. */
export function around(text: string, q: string): string[] {
  const words = wordsOf(q);
  if (!words.length) return [text];
  const re = new RegExp(`(?<![\\p{L}\\p{N}])((?:${words.join('|')})[\\p{L}\\p{N}]*)`, 'giu');
  const first = plain(text).search(re);
  const from = first > 90 ? text.lastIndexOf(' ', first - 50) + 1 : 0;
  const piece = `${from ? '… ' : ''}${text.slice(from, from + 190)}${text.length > from + 190 ? ' …' : ''}`;
  return piece.split(re);
}
export const slug = (s: string): string => plain(s).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
