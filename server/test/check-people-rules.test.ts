// Правила компании, у которых не было проверки поведения: каждое переключают и смотрят, что изменилось.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { channelsIdle, receive, registerChannel } from '../src/core/channels.ts';
import { forgetRules } from '../src/modules/engine/defs.ts';
import { afterExport, afterReveal, checkActivity } from '../src/modules/guard/alerts.ts';
import type { Client } from './helpers.ts';
import { makeBase, ok, publish, testApp, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let n = 0;
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const usual = () => t.sql`delete from settings where key = 'choices'`;
const settle = async () => { for (let i = 0; i < 3; i++) { await t.settle(); await channelsIdle(); } };
const count = async (u: Client, like: string) => (await t.sql<{ n: number }[]>`select count(*)::int as n from notifications where user_id = ${u.id} and text like ${`%${like}%`}`)[0].n;
const grant = (roleId: string, object: string, objectId: string, rights: unknown) =>
  t.sql`insert into grants (role_id, object, object_id, rights) values (${roleId}, ${object}, ${objectId}, ${t.sql.json(rights as never)}) on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
const role = async (name: string, ...grants: [object: string, id: string, rights: unknown][]) => {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values (${name}, ${name}) returning id`;
  for (const g of grants) await grant(r.id, ...g);
  return r.id;
};
const lead = async (team: string, name: string) => {
  const u = await t.user({ roles: ['lead'], team, name });
  await ok(t.admin.patch(`/teams/${await t.id('teams', team)}`, { leadId: u.id }));
  return u;
};
const task = (id: string, who: object, o: object = {}) => ({ id, kind: 'task', who, action: 'делает', form: [], due: null, late: 'remind', watchers: [], ...o }) as never;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'Europe/London' })}) on conflict (key) do update set value = excluded.value`;
  registerChannel({ id: 'chat', name: 'Чат', icon: 'message-circle', address: 'id', limits: { text: 1000, files: 3, fileSize: 1e7 }, send: async () => ({ externalId: `x${++n}` }) });
});
after(() => t.close());

test('timeSelf: часы руководителя одобряет тот, кто над ним, или он сам', async () => {
  await ok(t.admin.put('/settings/time', { activity: false, shifts: true, off: [], maxShift: 14 }));
  const boss = await lead('Команда 1', 'Глеб');
  const fix = (from: string, back: number) => boss.post('/time/fixes', { userId: boss.id, day: addDays(today(), -back), from, to: '18:00', reason: 'Забыл' });
  assert.equal((await ok(fix('09:00', 2))).waiting, true, 'обычно он только просит');
  await choose('timeSelf', 'self');
  assert.equal((await ok(fix('10:00', 3))).waiting, false, 'теперь исправляет сразу');
  const [a] = await t.sql`select minutes from work_approvals where user_id = ${boss.id}`;
  assert.equal(a.minutes, 480);
  await usual();
});

test('freeTaskTell: о свободной задаче и о ничьём диалоге пишут, только если людей не больше, чем решили', async () => {
  const pool = await role('Операторы', ['inbox', '*', { scope: 'own' }]);
  const people = [await t.user({ roles: ['Операторы'] }), await t.user({ roles: ['Операторы'] }), await t.user({ roles: ['Операторы'] })];
  const process = await publish(t, { steps: [task('a', { kind: 'role', roleId: pool, team: 'any' })] });
  const go = async () => {
    await ok(t.admin.post(`/processes/${process}/start`, { data: {} }));
    await t.sql.begin((tx) => receive(tx, { channel: 'chat', externalId: `m${++n}`, address: `c${n}`, name: 'Клиент', text: 'Здравствуйте' }));
    await settle();
    return [await count(people[0], 'Свободная задача'), await count(people[0], 'Написал клиент')];
  };
  assert.deepEqual(await go(), [1, 1]);
  await choose('freeTaskTell', 2);
  assert.deepEqual(await go(), [1, 1], 'троих больше, чем двое');
  await choose('freeTaskTell', null);
  assert.deepEqual(await go(), [2, 2]);
  await usual();
});

test('clientWrite: писать клиенту из заявки может тот, кто в ней работает, или каждый, кто её видит', async () => {
  await role('Смотрит', ['kind', '*', { start: false, watch: 'all', edit: false }]);
  const [worker, watcher] = [await t.user({ roles: ['junior'], name: 'Работник' }), await t.user({ roles: ['Смотрит'], name: 'Зритель' })];
  const process = await publish(t, { start: { kind: 'client', channels: [], words: ['ремонт'], on: 'any' }, steps: [task('a', { kind: 'user', userId: worker.id })] } as never);
  await t.sql.begin((tx) => receive(tx, { channel: 'chat', externalId: `m${++n}`, address: 'c-write', name: 'Клиент', text: 'Нужен ремонт' }));
  await settle();
  const [{ id }] = await t.sql<{ id: string }[]>`select id from requests where process_id = ${process}`;
  const may = async (u: Client) => (await ok(u.get(`/inbox/request/${id}`))).canWrite;
  const send = async (u: Client) => (await u.post(`/inbox/request/${id}`, { text: 'Едем' })).status;
  assert.deepEqual([await may(worker), await may(watcher), await send(watcher)], [true, false, 403]);
  await choose('clientWrite', 'sees');
  assert.deepEqual([await may(watcher), await send(watcher)], [true, 200]);
  await usual();
});

test('baseViews: общий вид базы создаёт тот, кто управляет базами, кто меняет строки или каждый, кому она открыта', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' } });
  const g = { view: 'all', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [] };
  await role('Читает базу', ['base', base.id, g]);
  await role('Меняет базу', ['base', base.id, { ...g, edit: 'all' }]);
  const [reads, edits] = [await t.user({ roles: ['Читает базу'] }), await t.user({ roles: ['Меняет базу'] })];
  const add = async (u: Client) => (await u.post(`/bases/${base.id}/views`, { name: 'Общий', type: 'table', config: {}, shared: true })).status;
  assert.deepEqual([await add(reads), await add(edits)], [403, 403]);
  await choose('baseViews', 'edit');
  assert.deepEqual([await add(reads), await add(edits)], [403, 200]);
  await choose('baseViews', 'view');
  assert.deepEqual([await add(reads), await add(edits)], [200, 200]);
  await usual();
});

test('alertsTo, alertNight, alertNightHours, alertStrangers, alertTimes: что считать необычным и кому об этом писать', async () => {
  await role('Журнал', ['cap', 'audit', true]);
  const [auditor, boss] = [await t.user({ roles: ['Журнал'], name: 'Ревизор' }), await lead('Команда 2', 'Лида')];
  const base = await makeBase(t, { Имя: { type: 'text' } });
  const place = { id: base.id, name: 'Клиенты' };
  let i = 0;
  /** Новый человек каждый раз: сигнал о каждом один в день. */
  const signal = async (act: (u: Client) => Promise<unknown>): Promise<[boolean, boolean]> => {
    const u = await t.user({ roles: ['junior'], team: 'Команда 2', name: `Проверка ${++i}` });
    await act(u);
    return [(await count(auditor, `Проверка ${i}:`)) > 0, (await count(boss, `Проверка ${i}:`)) > 0];
  };
  const night = (rows: number) => signal((u) => afterExport(t.sql, u, place, rows));
  const hour = Number(new Date().toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit' }));
  const at = (h: number) => `${String((h + 24) % 24).padStart(2, '0')}:00`;
  await choose('alertNightHours', { from: at(hour - 1), to: at(hour + 2) });
  assert.deepEqual([await night(49), await night(50)], [[false, false], [true, true]]);
  await choose('alertNight', 1000);
  assert.deepEqual(await night(999), [false, false]);
  await choose('alertNight', null);
  assert.deepEqual(await night(100_000), [false, false]);
  await choose('alertNight', 10);
  await choose('alertNightHours', { from: at(hour + 3), to: at(hour + 5) });
  assert.deepEqual(await night(500), [false, false], 'сейчас по часам компании не ночь');
  await choose('alertNightHours', { from: at(hour - 1), to: at(hour + 2) });
  await choose('alertsTo', 'lead');
  assert.deepEqual(await night(500), [false, true]);
  await choose('alertsTo', 'audit');
  assert.deepEqual(await night(500), [true, false]);
  await choose('alertsTo', 'none');
  assert.deepEqual(await night(500), [false, false]);
  await choose('alertsTo', 'both');

  const rows = await Promise.all(Array.from({ length: 4 }, (_, k) => base.add({ Имя: `Чужая ${k}` })));
  await t.sql`update rows set owner_id = ${boss.id} where id = any(${rows}::uuid[])`;
  const open = (howMany: number) => signal(async (u) => {
    for (const id of rows.slice(0, howMany)) await t.sql`insert into view_log (user_id, kind, base_id, row_id) values (${u.id}, 'reveal', ${base.id}, ${id})`;
    await afterReveal(t.sql, u.id, place);
  });
  assert.deepEqual(await open(4), [false, false], 'обычно порог 10');
  await choose('alertStrangers', 3);
  assert.deepEqual([await open(2), await open(3)], [[false, false], [true, true]]);
  await choose('alertStrangers', null);
  assert.deepEqual(await open(4), [false, false]);

  const much = (cards: number) => signal(async (u) => {
    for (let d = 1; d <= 6; d++) await t.sql`insert into view_counts (user_id, base_id, kind, day, hour, at, n) values (${u.id}, ${base.id}, 'card', ${addDays(today(), -d)}::date, 12, now() - ${d} * interval '1 day', 50)`;
    await t.sql`insert into view_counts (user_id, base_id, kind, day, hour, at, n) values (${u.id}, ${base.id}, 'card', ${today()}::date, 12, now(), ${cards})`;
    await checkActivity(t.sql);
  });
  assert.deepEqual([await much(190), await much(210)], [[false, false], [true, true]], 'обычно в четыре раза больше обычного');
  await choose('alertTimes', 6);
  assert.deepEqual(await much(210), [false, false]);
  await choose('alertTimes', null);
  assert.deepEqual(await much(5000), [false, false]);
  await usual();
});

test('sightOpenWho, sightOpenHow, sightFree, sightOld: кто и как открывает закрытое в заявке', async () => {
  const worker = await t.user({ roles: ['junior'], team: 'Команда 3', name: 'Исполнитель' });
  const boss = await lead('Команда 3', 'Начальник');
  const spare = await role('Запасные', ['kind', '*', { start: true, watch: 'none', edit: false }]);
  const starter = await t.user({ roles: ['Запасные'], team: 'Команда 3', name: 'Автор' });
  const form = (see: object) => [{ id: 'pin', name: 'Пин', type: 'text', see }, { id: 'key', name: 'Ключ', type: 'secret' }] as never;
  const dots = { who: [], rest: 'dots' };
  const process = await publish(t, { form: form(dots), steps: [task('a', { kind: 'user', userId: worker.id }), task('b', { kind: 'role', roleId: spare, team: 'any' })] });
  const begin = async () => (await ok(starter.post(`/processes/${process}/start`, { data: { pin: '4417', key: 'секретное-слово' } }))).requestId as string;
  const open = async (u: Client, id: string, field = 'pin') => (await u.post(`/requests/${id}/reveal`, { field })).status;
  const id = await begin();
  await settle();
  const who = async () => [await open(worker, id), await open(starter, id), await open(boss, id), await open(t.admin, id)].map((x) => x === 200);
  assert.deepEqual(await who(), [true, true, false, true], 'обычно исполнитель и автор');
  await choose('sightOpenWho', 'doers');
  assert.deepEqual(await who(), [true, false, false, true]);
  await choose('sightOpenWho', 'lead');
  assert.deepEqual(await who(), [true, true, true, true]);
  await choose('sightOpenWho', 'admin');
  assert.deepEqual(await who(), [false, false, false, true]);
  await choose('sightOpenWho', 'works');

  // Вход давно не подтверждали: для пароля его спросят, для обычного поля нет, пока компания не решила иначе.
  const stale = () => t.sql`update sessions set proved_at = now() - interval '3 days' where user_id = ${worker.id}`;
  const how = async () => { await stale(); const x = await open(worker, id); await stale(); return [x === 200, (await open(worker, id, 'key')) === 200]; };
  assert.deepEqual(await how(), [true, false]);
  await choose('sightOpenHow', 'login');
  assert.deepEqual(await how(), [false, false]);
  await choose('sightOpenHow', 'button');
  assert.deepEqual(await how(), [true, true]);
  await usual();
});

test('sightFree: закрытое поле в свободной задаче видно после того, как её взяли, или сразу', async () => {
  const pool = await role('Свободные', ['kind', '*', { start: true, watch: 'none', edit: false }]);
  const [one] = [await t.user({ roles: ['Свободные'] }), await t.user({ roles: ['Свободные'] })];
  const process = await publish(t, { form: [{ id: 'pin', name: 'Пин', type: 'text', see: { who: [{ who: 'step:a', show: 'full' }], rest: 'dots' } }] as never, steps: [task('a', { kind: 'role', roleId: pool, team: 'any' })] });
  await ok(t.admin.post(`/processes/${process}/start`, { data: { pin: '4417-6620' } }));
  await settle();
  const [{ id }] = await t.sql<{ id: string }[]>`select t.id from tasks t join requests r on r.id = t.request_id where r.process_id = ${process}`;
  const sees = async () => JSON.stringify(await ok(one.get(`/tasks/${id}`))).includes('4417-6620');
  assert.equal(await sees(), false);
  await choose('sightFree', true);
  assert.equal(await sees(), true);
  await choose('sightFree', false);
  assert.equal(await sees(), false);
  await ok(one.post(`/tasks/${id}/take`));
  assert.equal(await sees(), true, 'взял и видит');
  await usual();
});

test('sightOld: закрыли поле в новой версии процесса, и в прежних заявках оно закрыто, если компания не решила иначе', async () => {
  const worker = await t.user({ roles: ['junior'], name: 'Прежний' });
  const def = (see?: object) => ({ form: [{ id: 'pin', name: 'Пин', type: 'text', ...(see ? { see } : {}) }], steps: [task('a', { kind: 'user', userId: worker.id })] }) as never;
  const process = await publish(t, def());
  const { requestId } = await ok(t.admin.post(`/processes/${process}/start`, { data: { pin: '8800-1212' } }));
  await settle();
  const sees = async () => JSON.stringify(await ok(worker.get(`/requests/${requestId}`))).includes('8800-1212');
  assert.equal(await sees(), true);
  const [{ was }] = await t.sql<{ was: object }[]>`select def as was from process_versions where process_id = ${process}`;
  const { draftRev } = await ok(t.admin.get(`/processes/${process}`));
  const { rev } = await ok(t.admin.put(`/processes/${process}/draft`, { def: { ...was, ...(def({ who: [], rest: 'dots' }) as object) }, rev: draftRev ?? 1 }));
  await ok(t.admin.post(`/processes/${process}/publish`, { rev, note: 'Закрыли поле' }));
  assert.equal(await sees(), false);
  await choose('sightOld', false);
  // Правила работающей версии сервер помнит три секунды.
  forgetRules();
  assert.equal(await sees(), true);
  await usual();
});
