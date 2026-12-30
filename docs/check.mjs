// Проверяет документацию: node docs/check.mjs
//   1. у каждой страницы есть пара на другом языке, и обе стоят в оглавлении;
//   2. ссылки ведут на существующие страницы, картинки и файлы лежат на месте;
//   3. в гайде со снимками (docs/guide) на каждом языке те же страницы и шаги;
//   4. жирным набраны только подписи с экрана, и такие подписи в системе ещё есть. Переименовали кнопку: проверка назовёт страницу.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const docs = import.meta.dirname;
const root = resolve(docs, '..');
const walk = (dir, ok) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' ? [] : e.isDirectory() ? walk(join(dir, e.name), ok) : ok(e.name) ? [join(dir, e.name)] : []));
const text = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const problems = [];
const LANGS = ['ru', 'en'];
const pages = Object.fromEntries(LANGS.map((l) => [l, walk(join(docs, l), (n) => n.endsWith('.md')).map((f) => relative(join(docs, l), f).replaceAll('\\', '/')).sort()]));

const words = JSON.parse(text(join(root, 'shared/src/lang/en.json')));
const clean = (s) => s.replace(/⟨[^⟩]*⟩$/, '').trim();
/** Русская подпись → все её переводы. */
const en = new Map();
for (const [k, v] of Object.entries(words)) en.set(clean(k), [...(en.get(clean(k)) ?? []), clean(v)]);
const code = ['web/src', 'shared/src', 'server/src'].flatMap((d) => walk(join(root, d), (n) => /\.tsx?$/.test(n))).map(text).join('\n');
/** Длинная подпись бывает названа первой фразой: «Сразу включить процессы». */
const opening = (s) => [...en.keys()].find((k) => k.startsWith(`${s}. `));
const onScreen = (s) => en.has(s) || !!opening(s) || ["'", '"', '`'].some((q) => code.includes(q + s + q) || code.includes(`${q}${s}⟨`));

const bare = (s) => s.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '');
const labels = (s) => [...bare(s).matchAll(/\*\*([^*\n]+)\*\*/g)].map((m) => m[1]);
for (const l of LANGS) {
  const other = LANGS.find((x) => x !== l);
  const index = text(join(docs, l, 'README.md'));
  for (const p of pages[l]) {
    const at = `docs/${l}/${p}`;
    const file = join(docs, l, p);
    const body = text(file);
    if (!pages[other].includes(p)) problems.push(`${at}: нет такой же страницы в docs/${other}`);
    if (p !== 'README.md' && !index.includes(`](${p})`)) problems.push(`${at}: страницы нет в оглавлении docs/${l}/README.md`);
    if (!/^# \S/.test(body)) problems.push(`${at}: первая строка должна быть заголовком «# …»`);
    if (/<[a-z!/]/i.test(bare(body))) problems.push(`${at}: HTML в справке не показывается, уберите теги`);
    for (const [, href] of bare(body).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:|#)/.test(href)) continue;
      const to = resolve(dirname(file), href.split('#')[0]);
      if (!existsSync(to) || !statSync(to).isFile()) problems.push(`${at}: ссылка ведёт в никуда: ${href}`);
    }
    for (const label of new Set(labels(body))) {
      if (l === 'ru' ? !onScreen(label) : ![...en.values()].flat().some((v) => v === label || v.startsWith(`${label}. `))) problems.push(`${at}: подписи «${label}» на экранах нет`);
    }
    if (l === 'ru' && pages.en.includes(p)) {
      const there = labels(text(join(docs, 'en', p)));
      for (const label of new Set(labels(body))) if (en.has(label) && !en.get(label).some((v) => there.includes(v))) problems.push(`docs/en/${p}: не хватает подписи «${label}», по-английски это ${en.get(label).join(' или ')}`);
    }
  }
}
// Гайд со снимками: на каждом языке те же страницы, столько же шагов и подписи с экрана.
const guide = Object.fromEntries(LANGS.map((l) => [l, text(join(docs, 'guide', `${l}.md`)).split(/^### /m).slice(1).map((x) => ({ id: /\{#(\w+)\}/.exec(x)?.[1], steps: (x.match(/^\d+\. /gm) ?? []).length, body: x }))]));
for (const [i, x] of guide.ru.entries()) {
  const y = guide.en[i];
  if (x.id !== y?.id) { problems.push(`docs/guide: страница «${x.id}» стоит не на том же месте, что в en.md («${y?.id}»)`); break; }
  if (x.steps !== y.steps) problems.push(`docs/guide: на странице «${x.id}» шагов ${x.steps}, а в en.md ${y.steps}`);
  for (const label of new Set(labels(x.body))) if (!onScreen(label)) problems.push(`docs/guide/ru.md, ${x.id}: подписи «${label}» на экранах нет`);
  for (const label of new Set(labels(y.body))) if (![...en.values()].flat().includes(label)) problems.push(`docs/guide/en.md, ${x.id}: подписи «${label}» на экранах нет`);
}
if (guide.en.length !== guide.ru.length) problems.push(`docs/guide: страниц ${guide.ru.length}, а в en.md ${guide.en.length}`);
for (const p of ['README.md', 'README.ru.md', 'CONTRIBUTING.md', 'SECURITY.md'].filter((x) => existsSync(join(root, x)))) {
  for (const [, href] of bare(text(join(root, p))).matchAll(/\]\(([^)\s]+)\)/g)) if (!/^(https?:|mailto:|#)/.test(href) && !existsSync(resolve(root, href.split('#')[0]))) problems.push(`${p}: ссылка ведёт в никуда: ${href}`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\nЗамечаний: ${problems.length}`);
  process.exit(1);
}
console.log(`Документация в порядке: страниц ${pages.ru.length} на каждом языке`);
