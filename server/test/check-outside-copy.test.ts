// Пробная копия полной компании: в ней меняют процесс, роль, базу и меню, смотрят глазами трёх ролей и внедряют, пока в рабочей системе тоже что-то поменяли. Наружу за всё это время не уходит ничего.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { agent, type AgentClient } from './agent-kit.ts';
import { FULL } from './check-outside-full.ts';
import { buildCompany } from './check-outside-world.ts';
import { serve, type Stub } from './connections-kit.ts';
import { file, ok, right } from './plugins-kit.ts';
import { network } from '../src/modules/engine/http.ts';
import { copyApp, type CopyApp, type Tab } from './sandbox-kit.ts';

let t: CopyApp;
let a: Tab;
let bot: AgentClient;
let out: Stub;
const real = { ...network };
const config = (doc: object) => bot.ok('apply_config', { doc });
const wait = async <T>(what: string, get: () => Promise<T | null | undefined | false>): Promise<T> => {
  for (let i = 0; i < 100; i++) { const x = await get(); if (x) return x; await new Promise((go) => setTimeout(go, 150)); }
  return assert.fail(`не дождались: ${what}`);
};
before(async () => {
  t = await copyApp({ empty: true });
  a = t.tab(t.admin.cookie);
  out = await serve((_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); });
  network.isInternal = (ip) => ip !== '127.0.0.1' && real.isInternal(ip);
  bot = await agent(t, t.admin, { extras: ['personal', 'secrets'], full: { ask: [], trust: true, until: null } });
  await buildCompany(t, bot);
  const { ai: _ai, connections: _c, mailboxes: _m, mail: _s, signin: _i, menu: _menu, channels: _n, ...parts } = FULL.parts;
  // Правила канала модуля приходят раньше самого модуля: и сюда, и потом в копию.
  await config({ parts: { ...parts, channels: { chat: { channel: 'test.outside:chat', name: 'Чат модуля', first: true, firstDaily: 5 } }, roles: { kladovshchik: { name: 'Кладовщик' }, buhgalter: { name: 'Бухгалтер' } }, rights: { kladovshchik: { bases: { sklad: { view: 'all', create: true, edit: 'all' } } }, buhgalter: { caps: ['finance_view'], bases: { klienty: { view: 'all' } } } }, webhooks: { sait: { url: `${out.url}/hook` } }, updates: { source: `${out.url}/versions.json` } } });
  for (const [name, role] of [['Олег', 'Кладовщик'], ['Нина', 'Бухгалтер']]) await bot.ok('write', { operation: 'people.create', input: { name, roles: [role], skip_process: true } });
  // Модуль, который по кнопке и по событию ходит наружу.
  const f = file({
    id: 'test.outside', service: { url: out.url }, rights: [right('bases', 'read')], channels: [{ id: 'chat', name: 'Чат', address: 'id', oneByOne: true }], buttons: [{ id: 'go', name: 'Наружу', place: 'row', run: { url: '/module' } }], events: [{ on: 'row.created', run: { url: '/event' } }],
  });
  const p = await ok(t.admin.post('/modules/preview', { file: f }));
  await ok(t.admin.post('/modules', { file: f, stamp: p.stamp, consent: true }));
  // Анна привязала свой Телеграм к рабочему боту.
  await t.sql`insert into telegram_people (user_id, tg_id, bot_id, name) select u.id, 777000111, b.id, 'Anna' from users u, telegram_bots b where u.name = 'Анна' and b.name = 'Рабочий бот'`;
  await t.settle();
  const s = await t.make(a, { rows: 'example', limit: 5 });
  assert.deepEqual([s.status, s.error], ['ready', null], JSON.stringify(s));
});
after(async () => { Object.assign(network, real); await t.close(); await out.close(); });

test('в копии поменяли процесс, роль, базу и меню, три роли видят своё, в рабочей системе всё прежнее', { timeout: 90_000 }, async () => {
  const { people } = await ok(a.get('/copy/inside'));
  await a.enter();
  const chat = (await ok(a.get('/channels'))).accounts.find((x: any) => x.channel === 'test.outside:chat');
  assert.deepEqual([chat?.name, chat?.first, chat?.firstDaily], ['Чат модуля', true, 5], 'правила канала модуля дошли до копии');
  await a.leave();
  const one = (role: string) => { const x = people.find((p: any) => p.roles.includes(role)); assert.ok(x, JSON.stringify(people)); return x.id as string; };
  await a.enter();
  // То же, что делает администратор на экранах, но одним документом.
  const inside = async (parts: object) => {
    const doc = { version: 1, parts };
    const plan = await ok(a.post('/config/plan', { doc }));
    assert.deepEqual(plan.problems, []);
    await ok(a.post('/config/apply', { doc, stamp: plan.stamp }));
  };
  await inside({
    rights: { menedzher: { bases: { lidy: { view: 'none', create: false, edit: 'none' } } } }, roles: { menedzher: { about: 'Описание из копии' } },
    bases: { klienty: { fields: { istochnik: { name: 'Источник', type: 'text' } } } },
    menu: { standard: false, items: [{ kind: 'base', id: 'k', baseId: 'bases.klienty', name: 'Клиенты копии' }, { kind: 'base', id: 'l', baseId: 'bases.lidy' }, { kind: 'base', id: 's', baseId: 'bases.sklad' }, { kind: 'page', id: 'f', page: 'finance' }] },
  });
  const p = await ok(a.get(`/processes/${await t.id('processes', 'Новая заявка')}`));
  const def = structuredClone(p.def);
  def.steps[0].action = 'делает из копии';
  const { rev } = await ok(a.put(`/processes/${p.id}/draft`, { rev: p.rev, def }));
  await ok(a.post(`/processes/${p.id}/publish`, { rev }));
  await a.leave();

  const menuOf = async (role: string) => {
    await a.enter(one(role));
    const me = await ok(a.get('/me'));
    const names = me.menu.map((x: any) => x.name).sort();
    await a.leave();
    return names;
  };
  assert.deepEqual(await menuOf('Менеджер'), ['Клиенты копии']);
  assert.deepEqual(await menuOf('Кладовщик'), ['Склад']);
  assert.deepEqual(await menuOf('Бухгалтер'), ['Клиенты копии', 'Финансы'].sort());

  const live = (await ok(t.admin.post('/config/export', {}))).parts;
  assert.equal(live.rights.menedzher.bases.lidy.view, 'all');
  assert.ok(!live.bases.klienty.fields.istochnik && live.menu.standard);
});

test('наружу из копии не ушло ничего: веб-хук, модуль по кнопке и по событию, проверка обновлений, Телеграм', { timeout: 60_000 }, async () => {
  out.seen.length = 0;
  await a.enter();
  const base = await t.id('bases', 'Записи');
  const fields = (await ok(a.get(`/bases/${base}`))).fields;
  const row = (await ok(a.post(`/bases/${base}/rows`, { data: { [fields.find((x: any) => x.name === 'Имя').id]: 'Из копии' } }))).row.id;
  const press = await a.post('/modules/test.outside/buttons/go', { subject: { kind: 'row', id: row } });
  assert.ok(press.status < 500, JSON.stringify(press.body));
  await wait('веб-хук показан', async () => (await ok(a.get('/copy/sent'))).items.some((x: any) => x.kind === 'hook'));
  // Поручение Анне: её уведомление в Телеграм видно в списке, а настоящего номера чата в копии нет.
  const [anna] = await t.sql<{ id: string }[]>`select id from users where name = 'Анна'`;
  const inside = t.inside();
  await inside`insert into telegram_jobs (user_id, bot_id, payload) select user_id, bot_id, ${inside.json({ text: 'Сообщение Анне' })} from telegram_people where user_id = ${anna.id}`;
  await wait('Телеграм показан', async () => (await ok(a.get('/copy/sent'))).items.some((x: any) => x.kind === 'telegram' && /Сообщение Анне/.test(x.body)));
  assert.equal((await inside`select 1 from telegram_people where tg_id = 777000111`).length, 0);
  // Обновления в копии не спрашивают никого.
  await a.post('/system/look', {});
  await new Promise((go) => setTimeout(go, 2500));
  await a.leave();
  assert.deepEqual(out.seen.map((x) => x.path), [], 'к чужому серверу не пришло ни одного запроса');
});

test('агент внедряет выбранное, пока человек правит рабочую систему: чужое цело, спор виден, откат ровный', { timeout: 60_000 }, async () => {
  // Человек тем временем переименовал роль, добавил своё поле и поставил своё меню.
  const role = await t.id('roles', 'menedzher');
  await ok(t.admin.patch(`/roles/${role}`, { name: 'Продавец' }));
  await ok(t.admin.post(`/bases/${await t.id('bases', 'Клиенты')}/fields`, { name: 'Поле человека', type: 'text' }));
  await config({ parts: { menu: { standard: false, items: [{ kind: 'page', id: 'tasks', page: 'tasks', name: 'Меню человека' }] } } });
  const was = (await ok(t.admin.post('/config/export', {}))).parts;

  const { changes, live } = await bot.ok('read', { operation: 'sandbox.changes', input: {} });
  const paths = changes.map((c: any) => c.path).sort();
  assert.deepEqual(paths, ['bases.klienty', 'menu', 'processes.novaya_zayavka', 'rights.menedzher', 'roles.menedzher'].sort());
  const of = (path: string) => changes.find((c: any) => c.path === path);
  assert.ok(of('menu').clash, 'меню поменяли и там, и там');
  assert.equal(of('roles.menedzher').clash, null, 'название и описание роли это разные места');
  assert.ok(live.some((x: any) => x.path === 'menu'));

  const take = Object.fromEntries(paths.map((x: string) => [x, x === 'menu' ? 'safe' : 'all']));
  // Спорное меню «только бесспорное» взять нельзя: о нём решают отдельно.
  await bot.fails('read', { operation: 'sandbox.doc', input: { take } }, /./);
  delete take.menu;
  const { doc } = await bot.ok('read', { operation: 'sandbox.doc', input: { take } });
  const { history } = await bot.ok('apply_config', { doc });
  const now = (await ok(t.admin.post('/config/export', {}))).parts;
  assert.deepEqual([now.roles.menedzher.name, now.roles.menedzher.about], ['Продавец', 'Описание из копии']);
  assert.ok(now.bases.klienty.fields.istochnik && Object.values(now.bases.klienty.fields).some((x: any) => x.name === 'Поле человека'));
  assert.equal(now.rights.menedzher.bases.lidy.view, 'none');
  assert.equal(now.menu.items[0].name, 'Меню человека');
  const [p] = await t.sql<{ n: number }[]>`select published as n from processes where name = 'Новая заявка'`;
  assert.equal(p.n, 1, 'процесс приехал черновиком: публикует его отдельное решение');
  assert.equal(now.processes.novaya_zayavka.def.steps[0].action, 'делает из копии');

  await bot.ok('undo_config', { history });
  assert.deepEqual((await ok(t.admin.post('/config/export', {}))).parts, was, 'откат вернул рабочую систему такой, какой она была до внедрения');
});
