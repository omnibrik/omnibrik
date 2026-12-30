// Тексты системы и их переводы.
//   node server/scripts/lang/collect.mjs                    проверка: всё ли идёт через перевод и всё ли переведено
//   node server/scripts/lang/collect.mjs loose [папка]      русские тексты, которые перевод не увидит
//   node server/scripts/lang/collect.mjs todo папка [300] [язык]   пронумерованный список без перевода, по файлам
//   node server/scripts/lang/collect.mjs put файл           строки «номер перевод» складывает в словарь того же языка
//   node server/scripts/lang/collect.mjs put файл.json [язык]   то же без номеров: { "русский текст": "перевод" }
// Новый язык: строка в LANGS (shared/src/i18n.ts, ready: false), потом todo и put с его именем, пока список не опустеет, и ready: true.
// Обернуть тексты в tr само умеет wrap.mjs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LANGS } from '../../../shared/src/i18n.ts';
import { isRussian, listFiles, root, scanFile } from './scan.mjs';

const LIST = join(root, 'node_modules/.cache/crm-lang.json');
const dictFile = (lang) => join(root, `shared/src/lang/${lang}.json`);
/** У нового языка файла ещё нет. */
export const readDict = (lang) => (existsSync(dictFile(lang)) ? JSON.parse(readFileSync(dictFile(lang), 'utf8')) : {});
export const LANG_IDS = Object.keys(LANGS).filter((l) => l !== 'ru');

export function collect() {
  /** ключ → где встретился */
  const keys = new Map();
  const loose = [];
  for (const file of listFiles()) {
    for (const t of scanFile(file).texts) {
      if (t.key !== undefined) (keys.get(t.key) ?? keys.set(t.key, []).get(t.key)).push(t);
      else if (t.kind === 'loose') loose.push(t);
    }
  }
  return { keys, loose };
}

/** Подстановки фразы: {имя}, {имя|формы}, <a>…</a>. */
const marks = (s) => ({
  names: [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(),
  forms: [...new Set([...s.matchAll(/\{(\w+)\|[^{}]*\}/g)].map((m) => m[1]))].sort(),
  tags: [...s.matchAll(/<\/?([a-z]+)>/g)].map((m) => m[0]).sort(),
  refs: [...s.matchAll(/\{\{[^{}]+\}\}/g)].map((m) => m[0]).sort(),
});
/** Что не так с переводом. null: всё в порядке. */
export function wrong(lang, key, text) {
  if (!text.trim()) return 'пустой перевод';
  if (isRussian(text)) return 'в переводе остались русские буквы, кавычки или №';
  const [a, b] = [marks(key), marks(text)];
  // Одно значение можно показать дважды или обойтись без числа, если его называет слово, но нового в переводе быть не может.
  const missing = a.names.filter((n) => !b.names.includes(n) && !b.forms.includes(n));
  const extra = [...b.names, ...b.forms].filter((n) => !a.names.includes(n) && !a.forms.includes(n));
  if (missing.length) return `пропала подстановка {${missing.join('}, {')}}`;
  // {Сумма} * 2%: в примере формулы название поля переводится, это не подстановка.
  const examples = key.match(/\{[^{}|]*[а-яё][^{}|]*\}/gi)?.length ?? 0;
  if (new Set(extra).size > examples) return `лишняя подстановка {${extra.join('}, {')}}`;
  // {{Номер документа}}: название значения переводится, {{data.sum}}: ссылка остаётся как есть.
  const ids = (list) => list.filter((r) => !isRussian(r));
  if (a.refs.length !== b.refs.length || ids(a.refs).some((r) => !b.refs.includes(r))) return 'отличаются ссылки в двойных скобках';
  // step.<поле> в описании: слово в угловых скобках переводится, <a> и <b> остаются.
  const words = key.match(/<[^<>]*[а-яё][^<>]*>/gi)?.length ?? 0;
  if (a.tags.some((t) => !b.tags.includes(t)) || b.tags.filter((t) => !a.tags.includes(t)).length > words) return 'отличаются метки <…>';
  const need = new Set(Object.values(LANGS[lang].forms)).size;
  for (const m of text.matchAll(/\{\w+\|([^{}]*)\}/g)) if (m[1].split('|').length !== need || m[1].split('|').some((x) => !x.trim())) return `у числа должно быть форм: ${need}`;
  if (/^\s|\s$/.test(text) && !/^\s|\s$/.test(key)) return 'лишний пробел с краю';
  return null;
}

const save = (lang, dict) => writeFileSync(dictFile(lang), `${JSON.stringify(Object.fromEntries(Object.entries(dict).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), null, 1)}\n`);

/** Подсказка к короткому слову: где оно стоит. */
function hint(t) {
  for (let i = t.path.length - 1; i >= 0; i--) {
    const p = t.path[i];
    if (p.type === 'JSXAttribute') return p.name.name;
    if (p.type === 'JSXElement') return `<${p.openingElement.name.name ?? '…'}>`;
    if (p.type === 'Property') return p.key.name ?? p.key.value;
    if (p.type === 'VariableDeclarator') return p.id.name ?? '';
    if (/Function/.test(p.type)) return '';
  }
  return '';
}

const [command, ...args] = import.meta.url === pathToFileURL(process.argv[1] ?? '').href ? [process.argv[2] ?? 'check', ...process.argv.slice(3)] : [];

if (command === 'loose') {
  for (const t of collect().loose) if (t.file.startsWith(args[0] ?? '')) console.log(`${t.file}:${t.line} ${t.value.replace(/\s+/g, ' ').slice(0, 160)}`);
}

if (command === 'todo') {
  const [prefix = '', max = '300', lang = 'en'] = args;
  if (!LANG_IDS.includes(lang)) throw new Error(`Языка «${lang}» нет в LANGS (shared/src/i18n.ts). Есть: ${LANG_IDS.join(', ')}`);
  const dict = readDict(lang);
  const fits = (t) => prefix.split(',').some((p) => t.file.startsWith(p));
  const place = (at) => at.find(fits);
  const all = [...collect().keys].filter(([key, at]) => !dict[key] && at.some(fits));
  all.sort(([, a], [, b]) => (place(a).file === place(b).file ? place(a).line - place(b).line : place(a).file < place(b).file ? -1 : 1));
  const list = [];
  const lines = [];
  let [file, size] = ['', 0];
  for (const [key, at] of all) {
    if (list.length >= Number(max) || size > 42_000) break;
    const t = place(at);
    // Короткое слово в другом разделе может значить другое: видно, где ещё оно стоит.
    const others = key.length < 25 ? [...new Set(at.map((x) => x.file.split('/').slice(-3, -1).join('/')))].filter((d) => d !== t.file.split('/').slice(-3, -1).join('/')).slice(0, 5) : [];
    const h = key.length < 25 ? [hint(t), ...others.map((d) => `+${d}`)].filter(Boolean).join(' ') : '';
    const line = `${t.file !== file ? `‹${t.file.replace(/^(server\/src|web\/src)\/(modules\/|pages\/)?/, '')}› ` : ''}${h ? `(${h}) ` : ''}${key.replaceAll('\n', '⏎')}`;
    file = t.file;
    list.push(key);
    lines.push(line);
    size += line.length;
  }
  mkdirSync(dirname(LIST), { recursive: true });
  writeFileSync(LIST, JSON.stringify({ lang, list }));
  // Номер строки в этом файле и есть номер для put.
  writeFileSync(LIST.replace('.json', '.txt'), `${lines.join('\n')}\n`);
  console.log(`${LIST.replace('.json', '.txt')}: ${list.length} из ${all.length}`);
}

if (command === 'put') {
  const text = readFileSync(args[0], 'utf8');
  // Файл .json: { "русский текст": "перевод" }. Номера из todo ему не нужны, поэтому двое могут переводить сразу.
  const own = args[0].endsWith('.json') ? JSON.parse(text) : null;
  const { lang, list } = own ? { lang: args[1] ?? 'en', list: Object.keys(own) } : JSON.parse(readFileSync(LIST, 'utf8'));
  const pairs = own ? Object.values(own).map((to, i) => [i + 1, to]) : [...text.matchAll(/^(\d+) (.+?)\r?$/gm)].map((m) => [Number(m[1]), m[2].replaceAll('⏎', '\n')]);
  const add = {};
  for (const [n, to] of pairs) {
    const key = list[n - 1];
    const why = key === undefined ? 'такого номера нет' : wrong(lang, key, to);
    if (why) console.log(`${n}: ${why}\n   ${key ?? ''}\n   ${to}`);
    else add[key] = to;
  }
  const dict = { ...readDict(lang), ...add };
  save(lang, dict);
  const missed = list.flatMap((key, i) => (dict[key] ? [] : [i + 1]));
  console.log(`сложено ${Object.keys(add).length} из ${list.length}${missed.length ? `, нет ${missed.length}: ${missed.slice(0, 40).join(' ')}${missed.length > 40 ? ' …' : ''}` : ''}. В словаре ${Object.keys(dict).length}`);
}

if (command === 'check' || command === 'clean') {
  const { keys, loose } = collect();
  const problems = [];
  for (const t of loose) problems.push(`${t.file}:${t.line} текст не увидит перевод: ${t.value.replace(/\s+/g, ' ').slice(0, 100)}`);
  for (const lang of LANG_IDS) {
    const dict = readDict(lang);
    const lost = [...keys].filter(([key]) => !dict[key]);
    const extra = Object.keys(dict).filter((key) => !keys.has(key));
    if (command === 'clean') {
      for (const key of extra) delete dict[key];
      save(lang, dict);
    }
    if (LANGS[lang].ready) for (const [key, [t]] of lost) problems.push(`${t.file}:${t.line} нет перевода (${lang}): ${key.slice(0, 100)}`);
    if (LANGS[lang].ready && command === 'check') for (const key of extra) problems.push(`${lang}.json: этого текста в коде больше нет: ${key.slice(0, 100)}`);
    for (const [key, text] of Object.entries(dict)) {
      const why = wrong(lang, key, text);
      if (why) problems.push(`${lang}.json: ${why}: ${key.slice(0, 80)}`);
    }
    console.log(`${LANGS[lang].name}: переведено ${keys.size - lost.length} из ${keys.size}, лишних ${extra.length}`);
  }
  if (problems.length) {
    console.error(problems.slice(0, 200).join('\n'));
    console.error(`Языки: ${problems.length} замечаний`);
    process.exit(1);
  }
}
