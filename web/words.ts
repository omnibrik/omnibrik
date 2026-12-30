// Перевод системы весит больше самой первой страницы, поэтому загружается двумя частями:
// first: тексты того, что видно сразу после входа, pages: остальных страниц.
// То, что говорит только сервер, он и переводит, в браузер это не попадает.
// search: слова, по которым ищут. Их страница берёт и на тех языках, которых нет на экране.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseSync, type Plugin } from 'vite';

const src = resolve(import.meta.dirname, 'src');
const shared = resolve(import.meta.dirname, '../shared/src');
const lang = join(shared, 'lang');
const START = ['main.tsx', 'app/App.tsx', 'app/Login.tsx', 'pages/home/index.tsx'];
/** Готовые списки, по которым ищут: вкладки разделов, правила и шаги процесса. */
const SEARCH = [...['app/find-pages.ts', 'pages/settings/tabs.ts', 'pages/finance/data.ts', 'pages/motivation/data.ts', 'pages/people/data.ts'].map((x) => join(src, x)), ...['cabinet.ts', 'steps.ts', 'choices.ts'].map((x) => join(shared, x))];
const PARTS = ['first', 'pages', 'search'] as const;

const list = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
const find = (path: string): string | undefined => ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((x) => path + x).find((x) => existsSync(x) && statSync(x).isFile());
/** Файл и всё, что загружается вместе с ним. import(…) сюда не входит: он загружает позже. */
function together(from: string[]): Set<string> {
  const seen = new Set<string>();
  const walk = (file: string | undefined) => {
    if (!file || seen.has(file) || !/\.tsx?$/.test(file)) return;
    seen.add(file);
    for (const [, a, b] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s(?!type\s)(?:[^'";]*?\sfrom\s+)?(?:'([^']+)'|"([^"]+)")/gm)) {
      const to = a ?? b;
      if (to.startsWith('@crm/shared/')) walk(find(join(shared, to.slice(12))));
      else if (to.startsWith('.')) walk(find(resolve(dirname(file), to)));
    }
  };
  from.forEach(walk);
  return seen;
}
/** Все строки файла, в том числе внутри подстановок ${…}. Три формы слова складываются в ключи, которые соберут plural и count. */
function strings(files: Iterable<string>): Set<string> {
  const out = new Set<string>();
  const go = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(go);
    if (typeof n !== 'object' || n === null) return;
    const { type, value, elements, quasis } = n as { type?: string; value?: unknown; elements?: ({ value?: unknown } | null)[]; quasis?: { value: { cooked: string } }[] };
    if (type === 'Literal' && typeof value === 'string') out.add(value);
    if (type === 'TemplateLiteral' && quasis?.length === 1) out.add(quasis[0].value.cooked);
    if (type === 'ArrayExpression' && elements?.length === 3 && elements.every((e) => typeof e?.value === 'string')) {
      const forms = `{n|${elements.map((e) => e!.value).join('|')}}`;
      out.add(forms).add(`{n} ${forms}`);
    }
    Object.values(n).forEach(go);
  };
  for (const file of files) go(parseSync(file, readFileSync(file, 'utf8')).program);
  return out;
}

type Parts = Record<(typeof PARTS)[number], Record<string, string>>;
/** Язык и его слова по частям. */
export function partsOfWords(): Record<string, Parts> {
  const now = strings(together(START.map((x) => join(src, x))));
  const later = strings([...list(src), ...list(shared)]);
  const search = strings(SEARCH);
  return Object.fromEntries(readdirSync(lang).filter((x) => x.endsWith('.json')).map((file) => {
    const parts: Parts = { first: {}, pages: {}, search: {} };
    for (const [from, to] of Object.entries(JSON.parse(readFileSync(join(lang, file), 'utf8')) as Record<string, string>)) {
      if (now.has(from)) parts.first[from] = to;
      else if (later.has(from)) parts.pages[from] = to;
      if (search.has(from)) parts.search[from] = to;
    }
    return [file.slice(0, -5), parts];
  }));
}

export function words(): Plugin {
  let ready: Record<string, Parts> | null = null;
  return {
    name: 'crm-words',
    buildStart: () => { ready = null; },
    resolveId: (id) => (id.startsWith('virtual:words') ? `\0${id}` : null),
    load(id) {
      if (!id.startsWith('\0virtual:words')) return null;
      const [, language, name] = id.split('/');
      if (!language) return `export default {${readdirSync(lang).filter((x) => x.endsWith('.json')).map((x) => x.slice(0, -5)).map((l) => `${JSON.stringify(l)}:{${PARTS.map((p) => `${p}:()=>import('virtual:words/${l}/${p}')`).join()}}`).join()}}`;
      ready ??= partsOfWords();
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(ready[language][name as 'first']))})`;
    },
  };
}
