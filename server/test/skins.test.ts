// Выбор темы: компания ставит одну, человек может сменить её себе. Кто что вправе, что переживает старый файл настройки и чужая версия.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import type { Brand, Me } from '@crm/shared/directory';
import { fullAccess } from '@crm/shared/operations';
import { SKIN_IDS } from '@crm/shared/skins';
import { agent, testApp, type TestApp } from './agent-kit.ts';
import { ok, type Client } from './bricks-kit.ts';
import { complete, openNames, readDocs, type Docs } from '../src/modules/config/engine.ts';
import { configParts } from '../src/modules/config/registry.ts';
import { carry, findItems } from '../src/modules/sandbox/compare.ts';

let t: TestApp;
let anna: Client;
let boris: Client;
const NOTHING = { skin: null, color: null };
/** Как видит вошедший и тот, кто ещё не вошёл: ответ один. */
const brand = async (): Promise<Brand> => (await t.app.inject({ url: '/api/brand' })).json();
const look = async (who: Client) => (await ok<Me>(who.get('/me'))).look;
const saved = async (who: Client) => (await t.sql`select look from users where id = ${who.id}`)[0].look;
const company = (body: object) => ok<Brand>(t.admin.put('/brand', body));
const choose = (value: boolean) => ok(t.admin.put('/choices/clientSkin', { value }));
const apply = async (body: object) => {
  const { stamp } = await ok(t.admin.post('/config/plan', body));
  return ok(t.admin.post('/config/apply', { ...body, stamp }));
};
const exported = async () => ok(t.admin.post('/config/export', { pick: ['brand'] }));
/** Как в системе, где темы ещё не трогали. */
const fresh = async () => {
  await t.sql`delete from settings where key in ('brand', 'cabinet', 'choices')`;
  await t.sql`update users set look = null`;
};

before(async () => {
  t = await testApp();
  anna = await t.user({ roles: ['sales'], name: 'Анна' });
  boris = await t.user({ roles: ['junior'], name: 'Борис' });
});
after(() => t?.close());

test('пока никто ничего не выбирал, у всех «Классика», а выбрать себе можно любую', async () => {
  const b = await brand();
  assert.deepEqual([b.look, b.clientSkin], [{ skin: 'classic', skins: [...SKIN_IDS] }, 'classic']);
  assert.deepEqual([await look(t.admin), await look(anna)], [NOTHING, NOTHING]);
  const block = async () => (await ok(anna.get('/cabinet'))).blocks.find((x: any) => x.id === 'look')?.mode;
  assert.equal(await block(), 'edit');
  // То, что сохранила прежняя версия: о темах там ни слова.
  const old = { brand: { name: 'Ромашка', color: 'teal', logoId: null, logoDarkId: null, iconId: null, lang: 'ru' }, cabinet: { blocks: [{ id: 'profile', mode: 'view' }, { id: 'lang', mode: 'hidden' }], fields: [], roles: {} } };
  for (const [key, value] of Object.entries(old)) await t.sql`insert into settings (key, value) values (${key}, ${t.sql.json(value)})`;
  const now = await brand();
  assert.deepEqual([now.name, now.color, now.look, now.clientSkin, await block(), await look(anna)], ['Ромашка', 'teal', b.look, 'classic', 'edit', NOTHING]);
});

test('тему компании ставит тот, кто ведёт настройку, и она встречает нового человека', async () => {
  assert.equal((await anna.put('/brand', { skin: 'ruby' })).status, 403);
  assert.deepEqual((await company({ skin: 'ruby', skins: ['neon', 'cards', 'neon'] })).look, { skin: 'ruby', skins: ['cards', 'neon'] });
  // Меняется только присланное.
  assert.deepEqual((await company({ name: 'Ромашка' })).look, { skin: 'ruby', skins: ['cards', 'neon'] });
  assert.deepEqual((await company({ skin: 'indigo' })).look, { skin: 'indigo', skins: ['cards', 'neon'] });
  assert.deepEqual((await company({ skins: [] })).look, { skin: 'indigo', skins: [] });
  for (const body of [{ skin: 'winter' }, { skin: null }, { skins: ['neon', 'winter'] }, { skins: 'neon' }]) assert.equal((await t.admin.put('/brand', body)).status, 400, JSON.stringify(body));
  const b = await brand();
  assert.deepEqual([b.name, b.look.skin, b.clientSkin], ['Ромашка', 'indigo', 'indigo']);
  assert.deepEqual(await look(await t.user({ roles: ['junior'], name: 'Новенький' })), NOTHING, 'своей темы нет, значит, действует тема компании');
  // Все темы хранятся не списком: появится новая, её тоже можно будет выбрать.
  await company({ skins: [...SKIN_IDS].reverse() });
  assert.deepEqual([(await brand()).look.skins, (await t.sql`select value -> 'skins' as skins from settings where key = 'brand'`)[0].skins], [[...SKIN_IDS], null]);
});

test('своя тема и свой цвет: меняется только присланное и только у себя', async () => {
  await fresh();
  await ok(anna.put('/me/look', { skin: 'neon' }));
  await ok(anna.put('/me/look', { color: 'teal' }));
  assert.deepEqual([await look(anna), await look(boris)], [{ skin: 'neon', color: 'teal' }, NOTHING]);
  await ok(anna.put('/me/look', {}));
  await ok(anna.put('/me/look', { skin: null }));
  assert.deepEqual(await look(anna), { skin: null, color: 'teal' });
  await ok(anna.put('/me/look', { color: null }));
  assert.equal(await saved(anna), null, 'всё как у компании: хранить нечего');
  // Тему и цвет нажали почти разом: одно не затирает другое.
  await Promise.all([ok(anna.put('/me/look', { skin: 'cards' })), ok(anna.put('/me/look', { color: 'pink' }))]);
  assert.deepEqual(await look(anna), { skin: 'cards', color: 'pink' });
  for (const body of [{ skin: 'winter' }, { color: '#ff0000' }, { skin: ['neon'] }]) assert.equal((await anna.put('/me/look', body)).status, 400, JSON.stringify(body));
  assert.deepEqual(await look(anna), { skin: 'cards', color: 'pink' });
  assert.equal((await t.app.inject({ method: 'PUT', url: '/api/me/look', headers: { 'x-crm': '1' }, payload: { skin: 'neon' } })).statusCode, 401);
});

test('другие вкладки человека узнают о перемене сразу, чужие нет', async () => {
  const told: { userIds: string[] | 'all'; topic: string }[] = [];
  const line = await t.sql.listen('crm', (text) => { const m = JSON.parse(text); if (m.topic === 'push') told.push(m.data); });
  const heard = async (n: number) => { for (let i = 0; i < 100 && told.length < n; i++) await sleep(50); return told.splice(0); };
  await ok(anna.put('/me/look', { skin: 'pastel' }));
  assert.deepEqual(await heard(1), [{ userIds: [anna.id], topic: 'notifications' }]);
  // Ответ на правило приходит на экраны вместе с темой компании.
  await choose(false);
  assert.deepEqual(await heard(1), [{ userIds: 'all', topic: 'brand' }]);
  await line.unlisten();
});

test('запрещённую тему не поставить, а выбранная раньше ждёт в базе', async () => {
  await fresh();
  await ok(anna.put('/me/look', { skin: 'ruby', color: 'red' }));
  await company({ skins: ['neon'] });
  assert.deepEqual(await look(anna), { skin: null, color: 'red' });
  const no = await boris.put('/me/look', { skin: 'ruby', color: 'gold' });
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /администратор не разрешил/);
  assert.ok(no.body.error.fields.skin);
  assert.deepEqual(await look(boris), NOTHING, 'отказ не меняет и цвет');
  // Цвет поменять можно и сейчас, выбранная тема при этом не теряется.
  await ok(anna.put('/me/look', { color: 'blue' }));
  assert.deepEqual(await saved(anna), { skin: 'ruby', color: 'blue' });
  // Тема компании разрешена всегда, даже если её нет в списке.
  await company({ skin: 'ruby', skins: [] });
  assert.equal((await look(anna)).skin, 'ruby');
  await ok(boris.put('/me/look', { skin: 'ruby' }));
  await company({ skin: 'classic', skins: [...SKIN_IDS] });
  assert.deepEqual([await look(anna), await look(boris)], [{ skin: 'ruby', color: 'blue' }, { skin: 'ruby', color: null }]);
});

test('блок «Оформление» скрыт для роли: своё не действует и не меняется, а потом возвращается', async () => {
  await fresh();
  for (const who of [anna, boris]) await ok(who.put('/me/look', { skin: 'neon', color: 'violet' }));
  const { settings } = await ok(t.admin.get('/settings/cabinet'));
  await ok(t.admin.put('/settings/cabinet', { ...settings, roles: { [await t.id('roles', 'sales')]: { blocks: { look: 'hidden' }, fields: {} } } }));
  assert.deepEqual([await look(anna), await look(boris)], [NOTHING, { skin: 'neon', color: 'violet' }]);
  const no = await anna.put('/me/look', { color: 'red' });
  assert.equal(no.status, 403);
  assert.match(no.body.error.message, /«Оформление»: это меняет администратор/);
  assert.deepEqual(await saved(anna), { skin: 'neon', color: 'violet' });
  await ok(t.admin.put('/settings/cabinet', settings));
  assert.deepEqual(await look(anna), { skin: 'neon', color: 'violet' });
});

test('в какой теме страницы клиентов, решает правило компании', async () => {
  await fresh();
  await company({ skin: 'cards' });
  assert.equal((await brand()).clientSkin, 'cards');
  assert.equal((await anna.put('/choices/clientSkin', { value: false })).status, 403);
  await choose(false);
  assert.deepEqual([(await brand()).clientSkin, (await brand()).look.skin], ['classic', 'cards']);
  await choose(true);
  assert.equal((await brand()).clientSkin, 'cards');
});

test('мусор и темы чужой версии читаются как «Классика» и не пропадают', async () => {
  await fresh();
  const put = (value: object) => t.sql`insert into settings (key, value) values ('brand', ${t.sql.json(value as never)}) on conflict (key) do update set value = excluded.value`;
  await put({ name: 'Ромашка', skin: 'winter', skins: ['ruby', 'winter', 7, null] });
  const b = await brand();
  assert.deepEqual([b.look, b.clientSkin], [{ skin: 'classic', skins: ['ruby'] }, 'classic']);
  // Название меняют руками и документом, а тему из следующей версии это не стирает.
  await company({ name: 'Василёк' });
  await apply({ doc: { version: 1, parts: { brand: { name: 'Фиалка', color: 'teal' } } } });
  const [{ value }] = await t.sql`select value from settings where key = 'brand'`;
  assert.deepEqual([value.name, value.skin, value.skins], ['Фиалка', 'winter', ['ruby', 'winter', 7, null]]);
  await put({ skin: 5, skins: 'ruby' });
  assert.deepEqual((await brand()).look, { skin: 'classic', skins: [...SKIN_IDS] });
  await t.sql`update users set look = ${t.sql.json({ skin: 'winter', color: 'gold' })} where id = ${anna.id}`;
  await t.sql`update users set look = ${t.sql.json({ skin: 'ruby', color: '#fff' })} where id = ${boris.id}`;
  assert.deepEqual([await look(anna), await look(boris)], [{ skin: null, color: 'gold' }, { skin: 'ruby', color: null }]);
  for (const x of [[], 'neon', 1]) {
    await t.sql`update users set look = ${t.sql.json(x as never)} where id = ${anna.id}`;
    assert.deepEqual(await look(anna), NOTHING);
  }
});

test('документ настройки: старый файл тему не трогает, в сравнении её название, откат возвращает', async () => {
  await fresh();
  const old = await exported();
  delete old.parts.brand.skin;
  delete old.parts.brand.skins;
  await company({ name: 'Василёк', skin: 'ruby', skins: ['neon', 'cards'] });
  // Файл прежней версии: полей о темах в нём нет.
  assert.deepEqual((await ok(t.admin.post('/config/plan', { doc: old }))).changes[0].lines, ['Название системы: «Василёк» → «Omnibrik»']);
  await apply({ doc: old });
  assert.deepEqual((await brand()).look, { skin: 'ruby', skins: ['cards', 'neon'] });

  const doc = await exported();
  assert.deepEqual([doc.parts.brand.skin, doc.parts.brand.skins], ['ruby', ['cards', 'neon']]);
  assert.deepEqual((await ok(t.admin.post('/config/plan', { doc }))).changes, [], 'повторное применение ничего не меняет');
  const next = { doc: { version: 1, parts: { brand: { skin: 'indigo', skins: ['neon', 'pastel', 'cards', 'neon'] } } } };
  assert.deepEqual((await ok(t.admin.post('/config/plan', next))).changes[0].lines, ['Тема компании: «Рубин» → «Индиго»', 'Темы на выбор: «Карточки», «Неон» → «Карточки», «Пастель», «Неон»']);
  const { historyId } = await apply(next);
  assert.deepEqual((await brand()).look, { skin: 'indigo', skins: ['cards', 'pastel', 'neon'] });
  await company({ name: 'Позже' });
  await apply({ undo: historyId });
  assert.deepEqual([(await brand()).look, (await brand()).name], [{ skin: 'ruby', skins: ['cards', 'neon'] }, 'Позже'], 'правка, сделанная позже, осталась');
  // Поменяли руками: запись в истории есть и откатывается так же.
  await company({ skin: 'pastel' });
  const [last] = (await ok(t.admin.get('/config/history'))).items;
  assert.match(JSON.stringify(last.changes), /«Рубин» → «Пастель»/);
  await apply({ undo: last.id });
  assert.equal((await brand()).look.skin, 'ruby');
  const wrong = await ok(t.admin.post('/config/plan', { doc: { version: 1, parts: { brand: { skin: 'winter' } } } }));
  assert.match(wrong.problems[0].text, /skin.*classic.*ruby/);
});

test('ИИ-агент меняет тему компании, список и правило для клиентов', async () => {
  await fresh();
  const a = await agent(t, t.admin, { full: { ...fullAccess(), ask: [] } });
  assert.match(JSON.stringify(await a.ok('find_operations', { query: 'поменяй тему оформления компании' })), /brand/);
  await a.ok('apply_config', { doc: { parts: { brand: { skin: 'neon', skins: ['ruby'] }, choices: { clientSkin: false } } } });
  const b = await brand();
  assert.deepEqual([b.look, b.clientSkin], [{ skin: 'neon', skins: ['ruby'] }, 'classic']);
  const [h] = (await ok(t.admin.get('/config/history'))).items;
  assert.equal(h.source, 'agent');
  await a.ok('undo_config', { history: h.id });
  assert.deepEqual([(await brand()).look, (await brand()).clientSkin], [{ skin: 'classic', skins: [...SKIN_IDS] }, 'classic']);
  assert.equal((await t.sql`select 1 from settings where key = 'choices' and value ? 'clientSkin'`).length, 0);
});

test('пробная копия, созданная до обновления, не предлагает вернуть прежнюю тему', async () => {
  await fresh();
  const docs = () => t.sql.begin(async (tx) => readDocs(tx, await openNames(tx))) as Promise<Docs>;
  const copy = await docs();
  // Снимок прежней версии: о темах она ещё не знала.
  const old = structuredClone(copy) as Record<string, Record<string, unknown>>;
  for (const [part, key] of [['brand', 'skin'], ['brand', 'skins'], ['choices', 'clientSkin']]) delete old[part][key];
  await company({ skin: 'ruby', skins: ['neon'] });
  await choose(false);
  const live = await docs();
  const changes = (was: Docs, now: Docs) => findItems(was, Object.fromEntries(configParts().map((p) => [p.key, carry(was[p.key], now[p.key], was[p.key], p.whole ?? [])])) as Docs, live);
  const before = complete(old as Docs);
  assert.deepEqual(changes(before, copy).map((x) => x.path), [], 'в копии ничего не меняли');
  const renamed = structuredClone(copy) as Docs;
  (renamed.brand as Record<string, unknown>).name = 'Имя из копии';
  assert.deepEqual(changes(before, renamed).map((x) => [x.path, x.all.patch, x.clash]), [['brand', { name: 'Имя из копии' }, null]], 'переносится только название');
  await fresh();
});
