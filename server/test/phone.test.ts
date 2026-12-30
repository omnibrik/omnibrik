// CRM на телефоне: описание приложения и значок для главного экрана, полоса внизу и её перенос.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { LOGO } from '@crm/shared/logo';
import { BAR_USUAL, type MenuEntry } from '@crm/shared/menu';
import { partsOfWords } from '../../web/words.ts';
// @ts-expect-error скрипт без описания типов
import { collect, readDict } from '../scripts/lang/collect.mjs';
import { drawIcon, readPng } from '../src/modules/brand-icon.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let sales: Client;
const ok = <T extends { status: number; body: any }>(r: T): any => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const guest = (url: string) => t.app.inject({ url });
const manifest = async (q = '') => JSON.parse((await guest(`/api/brand/manifest${q}`)).body);
const upload = async (c: Client, body: Buffer, name = 'icon.png', type = 'image/png'): Promise<string> => {
  const edge = 'x'.repeat(16);
  const payload = Buffer.concat([Buffer.from(`--${edge}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`), body, Buffer.from(`\r\n--${edge}--\r\n`)]);
  const r = await t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie: c.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${edge}` }, payload });
  assert.equal(r.statusCode, 200, r.body);
  return r.json().id;
};
/** Квадратная картинка одного цвета. */
const plain = (color: string) => drawIcon(180, { picture: null, own: false, color, safe: true });
const barOf = async (c: Client): Promise<string[]> => (ok(await c.get('/me')).bar as MenuEntry[]).map((e) => e.id);
const at = (icon: Buffer, x: number, y: number): number[] => {
  const p = readPng(icon)!;
  return [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];
};

before(async () => {
  t = await testApp();
  sales = await t.user({ roles: ['sales'], team: 'Команда 1' });
});
after(() => t.close());

test('описание приложения открыто без входа и берёт название, язык и значки из настроек системы', async () => {
  const r = await guest('/api/brand/manifest');
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers['content-type']), /application\/manifest\+json/);
  ok(await t.admin.put('/brand', { name: 'Northwind', color: 'teal' }));
  const m = await manifest();
  assert.deepEqual([m.name, m.short_name, m.start_url, m.scope, m.display], ['Northwind', 'Northwind', '/', '/', 'standalone']);
  assert.deepEqual(m.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes} ${i.purpose}`), ['192x192 any', '192x192 maskable', '512x512 any', '512x512 maskable']);
  for (const i of m.icons) assert.equal((await guest(i.src)).headers['content-type'], 'image/png');
  // Ничего, кроме того, что и так видно на странице входа.
  assert.deepEqual(Object.keys(m).sort(), ['background_color', 'categories', 'dir', 'display', 'icons', 'id', 'lang', 'name', 'scope', 'short_name', 'shortcuts', 'start_url', 'theme_color']);
  const portal = await manifest('?for=portal');
  assert.deepEqual([portal.start_url, portal.scope, portal.id, portal.shortcuts], ['/portal', '/portal', '/portal', undefined], 'значок клиента ведёт в его кабинет, а не на вход сотрудников');
});

test('без логотипа на значке знак проекта: белое кольцо и кирпич, а под ними цвет компании', () => {
  const { ring, brick, size } = LOGO;
  for (const [color, back, block] of [[null, [26, 29, 27], [91, 127, 255]], ['teal', [11, 110, 119], [157, 197, 201]]] as const) {
    const icon = drawIcon(512, { picture: null, own: false, color, safe: false });
    // Точка знака в клетках самого знака: он занимает середину значка.
    const dot = (x: number, y: number) => at(icon, Math.round(256 + (x - size / 2) * (512 * 0.58) / size), Math.round(256 + (y - size / 2) * (512 * 0.58) / size)).slice(0, 3);
    const middle = (ring.outer + ring.inner) / 2;
    assert.deepEqual(dot(ring.x - middle, ring.y), [255, 255, 255], 'кольцо');
    assert.deepEqual(dot(ring.x, ring.y + middle), [255, 255, 255], 'кольцо снизу');
    assert.deepEqual(dot(brick.x + brick.side / 2, brick.y + brick.side / 2), block, 'кирпич');
    assert.deepEqual(dot(ring.x, ring.y), back, 'внутри кольца пусто');
    assert.deepEqual(dot((ring.x + brick.x) / 2 + 0.2, ring.y - middle), back, 'между кольцом и кирпичом щель');
    assert.deepEqual(at(icon, 4, 4).slice(0, 3), back, 'край');
  }
});

test('значок рисуется нужного размера, меняет адрес вместе с картинкой, а чужой файл им не станет', async () => {
  for (const size of [180, 192, 512]) {
    const r = await guest(`/api/brand/icon/${size}`);
    assert.equal(r.statusCode, 200);
    const p = readPng(r.rawPayload)!;
    assert.deepEqual([p.width, p.height], [size, size]);
  }
  assert.equal((await guest('/api/brand/icon/5000')).statusCode, 400, 'размеров всего три: нарисовать гигантский нельзя');
  const usual = ok(await t.admin.get('/brand')).icon as string;

  const own = await upload(t.admin, plain('red'));
  const set = ok(await t.admin.put('/brand', { iconId: own }));
  assert.equal(set.ownIcon, true);
  assert.notEqual(set.icon, usual, 'телефон хранит значок долго, поэтому у нового другой адрес');
  assert.deepEqual(at((await guest(set.icon)).rawPayload, 90, 4), at(plain('red'), 90, 4), 'своя картинка стоит как есть');

  assert.equal((await sales.put('/brand', { iconId: own })).status, 403);
  assert.match(JSON.stringify((await t.admin.put('/brand', { iconId: await upload(sales, plain('blue')) })).body), /Загрузите картинку заново/, 'чужой файл всем не открыть');
  const jpg = await upload(t.admin, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]), 'icon.jpg', 'image/jpeg');
  assert.match(JSON.stringify((await t.admin.put('/brand', { iconId: jpg })).body), /PNG/);
  assert.equal(ok(await t.admin.put('/brand', { iconId: null })).icon, usual);
});

test('испорченная картинка и картинка, которая разворачивается в гигабайты, значок не роняют', () => {
  const good = plain('green');
  assert.equal(readPng(good.subarray(0, 60)), null);
  const huge = Buffer.from(good);
  huge.writeUInt32BE(60_000, 16);
  huge.writeUInt32BE(60_000, 20);
  assert.equal(readPng(huge), null);
  assert.equal(readPng(Buffer.from('<svg onload="alert(1)"></svg>')), null);
});

test('полосу внизу меняет тот, кто настраивает меню, а закрытый пункт в неё не попадает', async () => {
  assert.deepEqual(await barOf(sales), [...BAR_USUAL], 'сначала главная, задачи, поиск и уведомления');
  assert.equal((await sales.put('/menu/bar', { bar: ['search'] })).status, 403);
  const base = await t.id('bases', 'orders').catch(() => t.id('bases', 'services'));
  ok(await t.admin.put('/menu/bar', { bar: ['page:tasks', `base:${base}`, 'page:settings', 'notices'] }));
  assert.deepEqual(await barOf(t.admin), ['page:tasks', `base:${base}`, 'page:settings', 'notices']);
  const own = await barOf(sales);
  assert.ok(!own.includes('page:settings'), 'настройки продавцу закрыты, и в полосе их нет');
  assert.equal(ok(await t.admin.get('/menu')).standard, true, 'боковое меню от этого своим не стало');

  for (const [bar, why] of [
    [['page:home', 'page:tasks', 'search', 'notices', 'page:bases'], 'больше четырёх не помещается'],
    [['page:tasks', 'page:tasks'], 'один и тот же дважды'],
    [['base:01a2c22b-1c2f-746d-9dbc-952f08d50393'], 'такой базы нет'],
    [['https://example.com'], 'посторонний адрес'],
  ] as [string[], string][]) assert.equal((await t.admin.put('/menu/bar', { bar })).status, 400, why);

  ok(await t.admin.put('/menu/bar', { bar: null }));
  assert.deepEqual(await barOf(sales), [...BAR_USUAL], 'вернули обычную');
});

test('полоса переносится документом настройки на пустую систему, а картинка значка остаётся в своей', async () => {
  const section = ok(await t.admin.post('/sections', { name: 'Сводка смены', icon: 'box' })).id;
  ok(await t.admin.put('/menu/bar', { bar: [`section:${section}`, 'search'] }));
  ok(await t.admin.put('/brand', { iconId: await upload(t.admin, plain('violet')) }));
  const doc: ConfigDoc = ok(await t.admin.post('/config/export', {}));
  const menu = doc.parts.menu as { bar: string[]; standard: boolean };
  assert.equal(menu.standard, true);
  assert.equal(menu.bar[1], 'search');
  assert.match(menu.bar[0], /^section:sections\./, 'в документе ссылка на раздел, а не номер этой системы');
  assert.ok(!('icon' in (doc.parts.brand as object)), 'картинка это файл этой системы, в документ она не попадает, как и логотип');

  // Остальные разделы ссылаются на базы и процессы, которых в пустой системе нет.
  const key = menu.bar[0].split('.')[1];
  const sections = { [key]: (doc.parts.sections as Record<string, unknown>)[key] };
  const other = await testApp({ empty: true });
  try {
    const part = { version: 1, parts: { roles: doc.parts.roles, sections, menu: doc.parts.menu } } as ConfigDoc;
    const plan: Plan = ok(await other.admin.post('/config/plan', { doc: part, publish: true }));
    assert.deepEqual(plan.problems, []);
    ok(await other.admin.post('/config/apply', { doc: part, publish: true, stamp: plan.stamp }));
    const bar = ok(await other.admin.get('/me')).bar as MenuEntry[];
    assert.deepEqual(bar.map((e) => e.name), ['Сводка смены', bar[1].name]);
    assert.equal(bar[1].id, 'search');
    assert.deepEqual((ok(await other.admin.post('/config/export', {})) as ConfigDoc).parts.menu, doc.parts.menu);
  } finally {
    await other.close();
  }
});

test('телефону на другом языке достаётся перевод всех экранов и ничего из того, что говорит только сервер', () => {
  const { keys } = collect() as { keys: Map<string, { file: string }[]> };
  const inPages = [...keys].filter(([, at]) => at.some((x) => /^(web|shared)\//.test(x.file))).map(([key]) => key);
  for (const [lang, { first, pages }] of Object.entries(partsOfWords())) {
    const dict = readDict(lang) as Record<string, string>;
    assert.deepEqual(inPages.filter((key) => dict[key] && !(key in first) && !(key in pages)), [], `${lang}: перевод есть, но до экрана не доедет`);
    // Вход с телефона: перевод первой страницы не должен незаметно вырасти до целого словаря.
    assert.ok(JSON.stringify(first).length < 120_000, `${lang}: перевод первой страницы слишком тяжёлый`);
    assert.ok(Object.keys(first).length + Object.keys(pages).length < Object.keys(dict).length, `${lang}: в браузер попали тексты сервера`);
  }
});
