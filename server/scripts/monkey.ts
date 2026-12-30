// Нажать всё подряд. Поднимает свою копию системы, наполняет её, открывает страницы в браузере без окна и нажимает каждую разную кнопку,
// заполняет формы негодным, ведёт себя странно и гуляет наугад. Пишет, что нажато и что сломалось; сломалось хоть что-то, код выхода 1.
//   npm run monkey                                      короткий прогон, пара минут
//   npm run monkey -- --all                             всё: часы
//   npm run monkey -- --do walk --walks 1 --seed 17     повторить прогулку, которая упала
//   npm run monkey -- --do crawl --pages tasks,people --who lead --width 390 --lang en
// Остальное: --from people (продолжить обход с этой страницы), --depth 3, --cap 12 (сколько похожих кнопок нажимать в одном месте), --minutes 60 (предел времени), --steps 300, --port 4740,
// --each 90 (сколько секунд портить поля одной формы по одному), --forms папка (формы, которые нашёл прошлый обход),
// --shots (снимок каждой страницы в быстром просмотре), --keep (оставить копию, следующий прогон начнёт с неё), --out папка. CRM_GUIDE_FROM: другая папка с программой, например замороженный снимок.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Lang } from '@crm/shared/i18n';
import { openBrowser, type Browser } from './browser.ts';
import { buildWeb, program, root } from './guide/stand.ts';
import { ALLOWED } from './monkey/allowed.ts';
import { Crawl, type Form } from './monkey/crawl.ts';
import { Farm } from './monkey/farm.ts';
import { fill, ROLES, type Made } from './monkey/fill.ts';
import { testForms } from './monkey/forms.ts';
import { testLast } from './monkey/last.ts';
import { testOdd } from './monkey/odd.ts';
import { ADDRESSES, SHORT } from './monkey/pages.ts';
import { walk } from './monkey/walk.ts';
import { pattern, Report, Walker, type Place } from './monkey/walker.ts';

const { values: o } = parseArgs({
  options: {
    all: { type: 'boolean' }, do: { type: 'string' }, who: { type: 'string' }, width: { type: 'string' }, lang: { type: 'string' }, pages: { type: 'string' }, from: { type: 'string' }, dark: { type: 'boolean' },
    depth: { type: 'string' }, cap: { type: 'string' }, minutes: { type: 'string' }, walks: { type: 'string' }, steps: { type: 'string' }, seed: { type: 'string' }, port: { type: 'string', default: '4740' }, keep: { type: 'boolean' }, shots: { type: 'boolean' }, out: { type: 'string', default: '.verify/monkey-out' }, forms: { type: 'string' }, each: { type: 'string', default: '90' },
  },
});
const list = (x: string | undefined, usual: string[]) => x?.split(',').map((v) => v.trim()).filter(Boolean) ?? usual;
const brief = !o.all && !Object.keys(o).some((k) => !['port', 'each', 'keep', 'out', 'lang', 'minutes'].includes(k));
const works = list(o.do, o.all ? ['sweep', 'crawl', 'forms', 'odd', 'walk', 'last'] : brief ? ['crawl', 'forms', 'walk'] : ['crawl']);
const langs = list(o.lang, o.all ? ['ru', 'en'] : ['ru']) as Lang[];
const widths = list(o.width, o.all ? ['1440', '390'] : ['1440']).map(Number);
const who = list(o.who, o.all ? [...ROLES] : ['admin']);
const depth = Number(o.depth ?? (brief ? 2 : 3));
const cap = Number(o.cap ?? (brief ? 3 : 12));
const until = Date.now() + Number(o.minutes ?? (o.all ? 600 : brief ? 4 : 60)) * 60_000;
const seed = Number(o.seed ?? 1);
// Git Bash превращает «/tasks» в путь Windows, поэтому косая в начале необязательна.
const address = (x: string) => (x === 'home' ? '/' : `/${x.replace(/^\/+/, '')}`);

if (program === root || !existsSync(resolve(program, 'web/dist/index.html'))) buildWeb();
const { out } = o;
const report = new Report(resolve(root, out), ALLOWED);
const began = Date.now();
const said = (text: string) => console.log(`${String(Math.round((Date.now() - began) / 1000)).padStart(5)} с  ${text}`);

async function crawl(farm: Farm, browser: Browser, made: Made, place: Place, forms: Map<string, Form>): Promise<void> {
  const w = await new Walker(farm, place, report).begin(browser);
  const c = new Crawl(w);
  const main = place.who === 'admin';
  const pages = o.pages ? list(o.pages, []).map(address) : brief ? SHORT : [...ADDRESSES, ...made.pages];
  const known = new Set(pages.map(pattern));
  for (let i = o.from ? Math.max(0, pages.indexOf(address(o.from))) : 0; i < pages.length && Date.now() < until; i++) {
    const [before, start] = [report.presses, Date.now()];
    try {
      await c.page(pages[i], { depth: main ? depth : Math.min(depth, 2), cap: main ? cap : Math.min(cap, 4), until: Math.min(until, Date.now() + (brief ? 20_000 : 150_000)) });
    } catch (e) {
      // Обход споткнулся сам: это тоже нужно увидеть, но остальные страницы пройти надо.
      await w.stumble(browser, e, pages[i]);
    }
    const back = await farm.restore();
    report.save();
    writeFileSync(resolve(root, out, `forms-${farm.lang}.json`), JSON.stringify([...new Map([...forms, ...c.forms]).values()]));
    said(`${w.name}  ${pages[i]}: нажатий ${report.presses - before}, ${((Date.now() - start) / 1000).toFixed(0)} с${back ? `, вернули таблиц ${back}` : ''}; ${Object.entries(w.spent).map(([k, v]) => `${k} ${(v / 1000).toFixed(0)}`).join(', ')}`);
    for (const k of Object.keys(w.spent)) delete w.spent[k];
    if (!o.pages && !brief) for (const [key, path] of c.found) if (!known.has(key) && !/^\/(help|x|start|portal|embed)\b/.test(key)) { known.add(key); pages.push(path); }
  }
  for (const [name, form] of c.forms) if (!forms.has(name)) forms.set(name, form);
  if (c.lost) said(`${w.name}: до ${c.lost} кнопок второй раз не добрались, они исчезли вместе с данными`);
  await w.close();
}

/** Быстрый просмотр: открыть каждый адрес и ничего не нажимать. */
async function sweep(farm: Farm, browser: Browser, made: Made, place: Place): Promise<void> {
  const w = await new Walker(farm, place, report).begin(browser);
  w.colors = true;
  const [before, start] = [report.faults.size, Date.now()];
  const pages = o.pages ? list(o.pages, []).map(address) : [...ADDRESSES, ...made.pages];
  const dir = resolve(root, out, `${place.who}-${farm.lang}-${place.width}${place.dark ? '-dark' : ''}`);
  if (o.shots) mkdirSync(dir, { recursive: true });
  for (const [n, url] of pages.entries()) if (Date.now() < until) {
    await w.open(url).catch((e) => w.stumble(browser, e, url));
    if (o.shots) writeFileSync(resolve(dir, `${String(n).padStart(3, '0')}${pattern(url).replace(/[^a-z:-]+/g, '_').replaceAll(':', '')}.jpg`), await w.page.shot({ format: 'jpeg', quality: 70 }).catch(() => Buffer.alloc(0)));
  }
  said(`${w.name}: открыто ${pages.length} за ${((Date.now() - start) / 1000).toFixed(0)} с, находок ${report.faults.size - before}`);
  await w.close();
}
const SIZES: Omit<Place, 'who'>[] = [{ width: 1440 }, { width: 390 }, { width: 320 }, { width: 720, zoom: 2 }, { width: 1440, dark: true }, { width: 390, dark: true }];

for (const [i, lang] of langs.entries()) {
  const farm = new Farm(lang, Number(o.port) + i);
  let browser: Browser | null = null;
  try {
    let made = o.keep ? await farm.join<Made>() : null;
    if (!made) {
      made = await fill(farm, await farm.open(), { small: brief });
      await farm.keep();
      farm.note(made);
    }
    said(`копия готова (${lang})${made.gaps.length ? `, не наполнилось: ${made.gaps.map((x) => `\n       ${x}`).join('')}` : ''}`);
    browser = await openBrowser();
    const forms = new Map<string, Form>();
    if (works.includes('sweep')) {
      for (const x of who) for (const size of x === 'admin' && !o.width ? SIZES : widths.map((width) => ({ width, dark: o.dark }))) if (Date.now() < until) await sweep(farm, browser, made, { who: x, ...size });
    }
    // Формы находит обход. Он длинный, поэтому список остаётся в папке прогона, и формы можно проверить отдельно: --forms <папка>.
    if (o.forms) for (const x of JSON.parse(readFileSync(resolve(root, o.forms, `forms-${lang}.json`), 'utf8')) as Form[]) forms.set(x.name, x);
    if (works.includes('crawl') || (works.includes('forms') && !o.forms)) for (const width of widths) for (const x of who) if (Date.now() < until) await crawl(farm, browser, made, { who: x, width, dark: o.dark }, forms);
    if (works.includes('forms')) await testForms(farm, browser, report, [...forms.values()].slice(0, brief ? 2 : undefined), { width: widths[0], until, brief, each: Number(o.each), said });
    if (works.includes('odd')) await testOdd(farm, browser, report, made, { until, said });
    if (works.includes('walk')) {
      const pages = o.pages ? list(o.pages, []).map(address) : [...ADDRESSES, ...made.pages];
      for (let n = 0; n < Number(o.walks ?? (o.all ? 30 : 1)) && Date.now() < until; n++) await walk(farm, browser, report, pages, { seed: seed + n, steps: Number(o.steps ?? (brief ? 60 : 300)), who: o.who ? who[n % who.length] : null, until, said });
    }
    if (works.includes('last')) await testLast(farm, browser, report, { until, said });
  } finally {
    await browser?.close();
    await farm.close(o.keep);
  }
}
report.save();
report.print();
console.log(`\n${Math.round((Date.now() - began) / 1000)} с. Подробности и снимки: ${out}`);
process.exitCode = report.hard().length ? 1 : 0;
