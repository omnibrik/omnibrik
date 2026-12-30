// Обход «нажать всё подряд» (scripts/monkey.ts) замечает подложенные ошибки: иначе его молчание ничего бы не значило.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { browserPath, openBrowser } from '../scripts/browser.ts';
import { Crawl } from '../scripts/monkey/crawl.ts';
import type { Farm } from '../scripts/monkey/farm.ts';
import { Report, Walker } from '../scripts/monkey/walker.ts';
import { gone } from '../../web/src/app/gone.ts';
import { startLive, type Live } from '../../web/src/app/live.ts';
import { untold } from '../../web/src/app/untold.ts';
import { repeatDays } from '@crm/shared/shifts';
import { replyLook } from '@crm/shared/talk';
import { testApp } from './helpers.ts';

const PAGE = `<!doctype html><html lang="en"><body style="margin:0"><h1>Shop</h1>
<button type="button">Does nothing</button>
<button type="button" onclick="this.textContent = 'Pressed'">Works</button>
<button type="button" onclick="document.querySelector('p').textContent = 'Total: ' + undefined">Total</button><p>Total: 5</p>
<button type="button" onclick="throw new Error('planted crash')">Crash</button>
<button type="button" onclick="document.querySelector('section').textContent = 'Сохранено'">Save</button><section></section>
<button type="button" onclick="fetch('/api/broken')">Server</button>
<button type="button" onclick="document.querySelector('i').style.width = '3000px'">Wide</button><i style="display:block;height:5px"></i>
<button type="button" onclick="document.querySelector('b').hidden = false">Name</button><b hidden>Hello {{name}}</b>
<div style="position:relative;height:40px"><button type="button" onclick="this.remove()">Under</button><div style="position:absolute;inset:0;background:#eee"></div></div>
<button type="button" onclick="document.querySelector('[role=dialog]').hidden = false">Window</button>
<div role="dialog" aria-label="Trap" hidden style="position:fixed;inset:20px;background:#fff"><button type="button" onclick="this.textContent += '!'">Inside</button></div>
<p style="background:#fff;color:#ddd">Pale words</p><p style="background:#222;color:#eee">Clear words</p>
<div style="background:#fafafa;width:400px;height:120px"></div>
</body></html>`;

test('обход замечает подложенные ошибки', { skip: !browserPath() && 'нет браузера' }, async () => {
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/api/broken' ? 500 : 200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.url === '/api/broken' ? '{}' : PAGE);
  }).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address() as AddressInfo;
  const dir = mkdtempSync(join(tmpdir(), 'monkey-test-'));
  const browser = await openBrowser();
  try {
    const report = new Report(dir);
    const w = await new Walker({ url: `http://127.0.0.1:${port}`, lang: 'en', port } as Farm, { who: 'никто', width: 1440, dark: true }, report).begin(browser);
    w.colors = true;
    await new Crawl(w).page('/', { depth: 2, cap: 20, until: Date.now() + 40_000 });
    const found = [...report.faults.values()].map((x) => `${x.kind}: ${x.text}`);
    for (const wish of ['плохо видно: 1.4 «Pale words»', 'светлое пятно: 400×120', 'ничего не изменилось: «Does nothing»', 'слово программы: Total: undefined', 'ошибка страницы: исключение: Error: planted crash', 'ошибка страницы: ответ 500', 'русское в английском: Сохранено', 'шире экрана: на', 'подстановка: Hello {{name}}', 'закрыто другим: «Under»', 'окно не закрывается: Trap'])
      assert.ok(found.some((x) => x.startsWith(wish)), `не замечено: ${wish}\nзамечено:\n${found.join('\n')}`);
    assert.ok(!found.some((x) => x.includes('Clear words') || x.includes('«Works»') || x.includes('«Inside»')), found.join('\n'));
  } finally {
    await browser.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('живые обновления: сколько бы вкладок ни открыли, поток держит только видимая, а новости получают все', async () => {
  const wait = (ms = 30) => new Promise((done) => setTimeout(done, ms));
  let streams = 0;
  const tab = (visible: boolean) => {
    const x = { visible, heard: [] as string[], gaps: 0, live: null as unknown as Live, source: null as any };
    x.live = startLive({
      stream: () => { streams++; const s = { onmessage: null, onopen: null, onerror: null, readyState: 1, close: () => void streams-- } as any; x.source = s; setTimeout(() => s.onopen?.()); return s; },
      near: new BroadcastChannel('test-clicks'), visible: () => x.visible, onTopic: (t) => x.heard.push(t), onGap: () => x.gaps++, pause: () => 10,
    });
    return x;
  };
  const show = async (now: ReturnType<typeof tab>, all: ReturnType<typeof tab>[]) => {
    for (const x of all) if (x !== now && x.visible) { x.visible = false; x.live.hidden(); }
    now.visible = true;
    now.live.shown();
    await wait();
  };
  const tabs = [tab(true)];
  try {
    await wait();
    // Восемь вкладок, каждую открывают поверх прежней: без HTTPS браузер дал бы им шесть соединений на всех.
    for (let i = 0; i < 7; i++) {
      const next = tab(true);
      tabs.push(next);
      await show(next, tabs);
      assert.equal(streams, 1, `вкладок ${tabs.length}`);
    }
    // Две открыли в фоне средней кнопкой: своего потока им не нужно.
    tabs.push(tab(false), tab(false));
    await wait(500);
    assert.equal(streams, 1);
    tabs[7].source.onmessage({ data: '{"topic":"tasks"}' });
    await wait();
    assert.deepEqual(tabs.map((x) => x.heard), tabs.map(() => ['tasks']), 'новость пришла каждой вкладке один раз');
    // Вернулись к первой: поток у неё, пропущенное прочитано заново.
    await show(tabs[0], tabs);
    assert.deepEqual([streams, tabs[0].live.open, tabs[7].live.open, tabs[0].gaps], [1, true, false, 1]);
    // Два окна рядом видны оба: поток у каждого, и каждая новость приходит один раз.
    tabs[3].visible = true;
    tabs[3].live.shown();
    await wait();
    assert.equal(streams, 2);
    tabs[0].source.onmessage({ data: '{"topic":"news"}' });
    tabs[3].source.onmessage({ data: '{"topic":"news"}' });
    await wait();
    assert.deepEqual([tabs[0], tabs[3]].map((x) => x.heard.filter((t) => t === 'news').length), [1, 1]);
    // Последняя вкладка спряталась, а соседей с потоком нет: она продолжает слушать сама.
    for (const x of [tabs[3], tabs[0]]) { x.visible = false; x.live.hidden(); await wait(); }
    assert.equal(streams, 1);
  } finally {
    for (const x of tabs) x.live.stop();
  }
  assert.equal(streams, 0);
});

test('готовое решение встаёт и там, где статью и вид процессов с такими же названиями завели руками', async () => {
  const t = await testApp({ empty: true });
  try {
    const ok = async (r: Promise<{ status: number; body: any }>) => { const x = await r; assert.equal(x.status, 200, JSON.stringify(x.body).slice(0, 800)); return x.body; };
    const plan = (templateId: string) => ok(t.admin.post('/config/plan', { templateId, publish: true }));
    const install = async (templateId: string) => {
      const p = await plan(templateId);
      assert.deepEqual(p.problems, [], templateId);
      await ok(t.admin.post('/config/apply', { templateId, publish: true, stamp: p.stamp }));
    };
    await install('empty');
    const mine = (await ok(t.admin.post('/finance/categories', { name: 'продажи', kind: 'income' }))).id;
    // Виды процессов решения «Склад» заведены до него, с теми же названиями.
    const doc = await ok(t.admin.get('/config/templates/stock'));
    const kinds = Object.values(doc.parts.kinds as Record<string, { name: string; icon: string; color: string }>);
    assert.ok(kinds.length);
    for (const k of kinds) await ok(t.admin.post('/kinds', { name: k.name, icon: k.icon, color: k.color, about: 'Наш' }));
    await install('stock');
    const { parts } = await ok(t.admin.post('/config/export', {}));
    const key = Object.entries(parts.categories as Record<string, { name: string }>).filter(([, c]) => c.name.toLowerCase() === 'продажи').map(([k]) => k);
    assert.equal(key.length, 1, 'второй такой же статьи не появилось');
    assert.ok(JSON.stringify(parts.processes).includes(`"categories.${key[0]}"`), 'процесс решения пишет деньги в статью компании');
    assert.equal((await t.sql`select name from categories where id = ${mine}`)[0].name, 'продажи', 'название осталось своё');
    for (const k of kinds) assert.equal((await t.sql`select about from process_kinds where name = ${k.name}`)[0].about, 'Наш');
    assert.deepEqual((await plan('stock')).changes, [], 'второй раз добавлять нечего');
  } finally {
    await t.close();
  }
});

test('раздел может подниматься дольше десяти секунд: на занятом компьютере сервер всё равно запускается', async () => {
  const t = await testApp({ empty: true });
  try {
    assert.ok(Number(t.app.initialConfig.pluginTimeout) >= 60_000, String(t.app.initialConfig.pluginTimeout));
  } finally {
    await t.close();
  }
});

/** Слова журнала лежат в интерфейсе, а его типы сервер не разбирает: берём файл по адресу. */
const { ACTIONS, ENTITIES, details } = (await import(new URL('../../web/src/pages/settings/words.ts', import.meta.url).href)) as { ACTIONS: Record<string, string>; ENTITIES: Record<string, string>; details: (data: unknown, d: never) => { name: string; was?: string; now: string }[] };

test('журнал: у каждой записи, которую пишет сервер, есть название словами', () => {
  const src = join(import.meta.dirname, '../src');
  const missing = new Set<string>();
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    for (const [call] of readFileSync(join(src, file), 'utf8').matchAll(/\baudit\(\w+, \{.*/g)) {
      for (const [, part] of call.matchAll(/\baction: (.*?), entity/g)) for (const [, word] of part.replace(/=== '\w+'/g, '').matchAll(/'(\w+)'/g)) if (!ACTIONS[word]) missing.add(`действие ${word}`);
      for (const [, word] of call.matchAll(/\bentity: '(\w+)'/g)) if (!ENTITIES[word]) missing.add(`предмет ${word}`);
    }
  }
  assert.deepEqual([...missing], []);
});

test('журнал: подробности не показывают ни внутренних названий, ни номеров записей', () => {
  const nobody = () => undefined;
  const d = { bases: [], role: nobody, team: nobody, user: nobody, base: nobody, kind: nobody, process: nobody } as never;
  const lines = details({ before: { name: 'Hourly', hour_rate: '10', inner_code: 1 }, after: { name: 'Hourly', hourRate: '12', innerCode: 2 }, requestId: '01a2c32a-0000-7000-8000-000000000001' }, d);
  assert.deepEqual(lines, [{ name: 'Ставка в час', was: '10', now: '12' }, { name: 'Другое', now: '1' }]);
  assert.deepEqual(details({ rowIds: ['01a2c32a-0000-7000-8000-000000000001', '01a2c32a-0000-7000-8000-000000000002'] }, d), [{ name: 'Строк', now: '2' }]);
});

test('журнал: значения, которые система хранит кодом, сказаны словами', () => {
  const nobody = () => undefined;
  const d = { bases: [{ id: 'b', name: 'Клиенты', fields: [{ id: 'mail', name: 'Почта' }] }], role: nobody, team: nobody, user: nobody, base: nobody, kind: nobody, process: nobody } as never;
  const say = (data: object) => details(data, d).map((l) => (l.was === undefined ? l.now : `${l.was} → ${l.now}`)).join('; ');
  assert.equal(say({ kind: 'cash' }), 'Наличные');
  assert.equal(say({ kind: 'staff' }), 'Для сотрудников');
  assert.equal(say({ source: 'template' }), 'Шаблон');
  assert.equal(say({ events: ['row.created', 'task.done'] }), 'Строка создана, Задача выполнена');
  assert.equal(say({ way: 'telegram' }), 'Код в Телеграм');
  assert.equal(say({ way: 'backup' }), 'Запасной код');
  assert.equal(say({ before: { scope: 'all', base: 'salary' }, after: { scope: 'role', base: 'rest' } }), 'все → одна роль; Только со ставки и часов → С остатка после прошлых удержаний');
  assert.equal(say({ emailField: 'mail' }), 'Почта');
  assert.equal(say({ fields: ['menu', 'rules'] }), 'Меню, Правила');
  assert.equal(say({ before: { type: 'text' }, after: { type: 'money' } }), 'Текст → Деньги');
  assert.equal(say({ before: { icon: 'users' }, after: { icon: 'mail' } }), 'другой');
  assert.equal(say({ icon: 'users' }), '');
});

const { scanFile } = (await import(new URL('../scripts/lang/scan.mjs', import.meta.url).href)) as { scanFile: (file: string, source: string) => { texts: { kind: string }[] } };

test('перевод: строка с ключом none в списке для людей не проходит мимо проверки', () => {
  const { texts } = scanFile('x.ts', "const A = live({ none: 'Без шифрования' }); coverRoutes([{ none: 'Только для разработчиков' }, 'GET /x']);");
  assert.deepEqual(texts.map((t) => t.kind), ['mark', 'skip']);
});

test('запись, которую удалили или закрыли, по кнопке «Назад» не показывается из памяти браузера', () => {
  const opened = 1000;
  const no = (status: number) => Object.assign(new Error('Не найдено'), { status });
  assert.equal(gone({ data: {}, error: no(404), dataUpdatedAt: 900 }, opened), true, 'данные с прошлого раза, а сервер говорит, что записи нет');
  assert.equal(gone({ data: {}, error: no(403), dataUpdatedAt: 900 }, opened), true, 'закрыли доступ');
  assert.equal(gone({ data: {}, error: no(404), dataUpdatedAt: 1100 }, opened), false, 'удалили прямо сейчас: страница и так уходит, мигать отказом незачем');
  assert.equal(gone({ data: {}, error: no(0), dataUpdatedAt: 900 }, opened), false, 'пропала связь');
  assert.equal(gone({ data: {}, error: null, dataUpdatedAt: 900 }, opened), false);
  assert.equal(gone({ data: undefined, error: no(404), dataUpdatedAt: 0 }, opened), false, 'показывать и так нечего');
});

test('отказ сервера, которого страница не ждала, говорится человеку словами, а ошибка программы остаётся ошибкой', () => {
  const no = (status: number) => Object.assign(new Error('Нет связи с сервером'), { status, code: 'x', fields: {} });
  assert.equal(untold(no(0)), 'Нет связи с сервером');
  assert.equal(untold(no(403)), 'Нет связи с сервером');
  assert.equal(untold(no(401)), '', 'вход закончился: об этом говорит страница входа');
  assert.equal(untold(new TypeError('x is undefined')), null);
  assert.equal(untold('abort'), null);
});

test('условия с длинными названиями полей не распирают страницу телефона', { skip: !browserPath() && 'нет браузера' }, async () => {
  const css = readFileSync(new URL('../../web/src/styles.css', import.meta.url), 'utf8');
  const pick = '<button type="button" class="input select"><span>Document: the client has agreed to the special terms of delivery</span><span class="select-arrow">v</span></button>';
  const rule = `<div class="rule"><div class="rule-row"><div class="picker">${pick}<button type="button" class="icon-btn">x</button></div><button type="button" class="icon-btn">x</button></div><div class="rule-row">${pick}${pick}</div></div>`;
  const html = `<style>${css}</style><body style="margin:0"><main style="padding:16px"><div class="filter">${pick}<div class="filter-group"><div class="filter" data-nested="true">${pick}${rule}</div></div>${rule}</div></main></body>`;
  const browser = await openBrowser();
  try {
    const page = await browser.page({ width: 390, height: 844 });
    await page.js(`document.open(), document.write(${JSON.stringify(html)}), document.close()`);
    const right = await page.js<number>("Math.round(Math.max(...[...document.querySelectorAll('.filter, .filter-group, .filter button')].map((e) => e.getBoundingClientRect().right)))");
    assert.ok(right <= 374, `правый край условий ${right}, а страница кончается на 374`);
  } finally {
    await browser.close();
  }
});

test('права роли на телефоне: поле, куда пришли клавишей Tab, не прячется под закреплённый столбец', { skip: !browserPath() && 'нет браузера' }, async () => {
  const css = ['styles.css', 'pages/people/people.css'].map((x) => readFileSync(new URL(`../../web/src/${x}`, import.meta.url), 'utf8')).join('\n');
  const cells = '<td><button type="button" class="input select">No</button></td>'.repeat(6);
  const html = `<style>${css}</style><body style="margin:0"><main style="padding:16px"><div class="rights-wrap"><table class="rights"><tbody><tr><th><span class="rights-name"><span>Counterparties<small>Own setting for this role</small></span></span></th>${cells}</tr></tbody></table></div></main></body>`;
  const browser = await openBrowser();
  try {
    const page = await browser.page({ width: 390, height: 844 });
    await page.js(`document.open(), document.write(${JSON.stringify(html)}), document.close()`);
    const gap = await page.js<number>(`(() => {
      const all = [...document.querySelectorAll('.rights .select')];
      document.querySelector('.rights-wrap').scrollLeft = 9999;
      return Math.min(...all.slice(0, 5).reverse().map((e) => { e.focus(); return Math.round(e.getBoundingClientRect().left - document.querySelector('th').getBoundingClientRect().right); }));
    })()`);
    assert.ok(gap >= 0, `поле зашло под столбец на ${-gap}`);
  } finally {
    await browser.close();
  }
});

test('список заготовок: вместо подстановок многоточие, а не разметка', () => {
  assert.equal(replyLook('Hello, {{name}}! My name is {{ me }}.'), 'Hello, …! My name is ….');
  assert.equal(replyLook('Order {{client.ord_no}}: {{client.ord_no}}'), 'Order …: …');
  assert.equal(replyLook('No placeholders {here}'), 'No placeholders {here}');
});

test('перевод: встроенные разделы в окне «Меню роли» названы на языке человека', () => {
  // Названия разделов в shared/menu.ts помечены mark(): это ключ перевода, показывать его можно только через tr().
  const code = readFileSync(new URL('../../web/src/pages/people/RoleEditor.tsx', import.meta.url), 'utf8');
  const shown = code.match(/items\.map\(\(\{ path, name, icon: I \}\) => \([\s\S]*?<\/span>/)?.[0] ?? '';
  assert.match(shown, /\{tr\(name\)\}/, shown);
});

test('график смен: последний день календаря в «Заполнить по образцу» не роняет страницу', () => {
  const last = '9999-12-31';
  assert.deepEqual(repeatDays({ by: 'cycle', slots: [0] }, { from: last, to: last }), [{ day: last, slot: 0 }]);
  assert.equal(repeatDays({ by: 'week', days: [1, 2, 3, 4, 5, 6, 7] }, { from: '9999-12-30', to: last }).length, 2);
  assert.equal(repeatDays({ by: 'cycle', slots: [0, null] }, { from: '2026-12-30', to: '2027-01-02' }).length, 2);
});

test('перевод: помеченная фраза из общих файлов показывается только через tr()', () => {
  const files = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(new URL(`${e.name}/`, dir)) : /\.tsx?$/.test(e.name) ? [new URL(e.name, dir)] : []));
  const text = (u: URL) => readFileSync(u, 'utf8');
  const marked = files(new URL('../../shared/src/', import.meta.url)).flatMap((u) => [...text(u).matchAll(/^export const (\w+) = mark\(/gm)].map((m) => m[1]));
  assert.ok(marked.includes('SLOT_NAME'));
  const bare = files(new URL('../../web/src/', import.meta.url)).flatMap((u) => text(u).split('\n').flatMap((line, i) => (/^import /.test(line) ? [] : [...line.matchAll(new RegExp(`(?<!tr\\()\\b(${marked.join('|')})\\b`, 'g'))].map((m) => `${u.pathname.split('/web/src/')[1]}:${i + 1} ${m[1]}`))));
  assert.deepEqual(bare, []);
});
