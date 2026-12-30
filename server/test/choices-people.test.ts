// Правила о людях: вход и коды, равные права, руководители команд, предел просмотров, рабочее время.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { issueCode, takeCode } from '../src/core/codes.ts';
import { closeForgotten } from '../src/modules/cabinet/time.ts';
import { makeBase, ok, testApp, type Client, type TestApp } from './bricks-kit.ts';
import { roleFor, setDay } from './guard-kit.ts';

let t: TestApp;
let [hr, twin, lead, ann, keeper]: Client[] = [];
const role: Record<string, string> = {};
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const usual = async () => { await t.sql`delete from settings where key = 'choices'`; };
/** Кто-то без права администратора пробует поменять правило. */
const refused = async (who: Client, id: string, value: unknown) => assert.equal((await who.put(`/choices/${id}`, { value })).status, 403, id);

before(async () => {
  t = await testApp();
  await setDay(t);
  for (const r of ['hr', 'sales', 'lead']) role[r] = await t.id('roles', r);
  [hr, twin] = [await t.user({ roles: ['hr'], name: 'Ольга Кадрова' }), await t.user({ roles: ['hr'], name: 'Инна Кадрова' })];
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  // Настройки системы открыты, а администратором человек не стал.
  await t.sql`insert into roles (key, name) values ('keeper', 'Настройщик')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', c, 'true' from roles, unnest(array['settings', 'teams']) c where key = 'keeper'`;
  keeper = await t.user({ roles: ['keeper'], name: 'Настройщик' });
});
after(() => t.close());

test('пароль перед важным действием спрашивают через столько минут, сколько решила компания', async () => {
  const boss = await t.user({ roles: ['admin'], name: 'Второй администратор' });
  const age = (minutes: number) => t.sql`update sessions set proved_at = now() - make_interval(mins => ${minutes}) where user_id = ${boss.id}`;
  const pay = async () => (await boss.put('/settings/server', {})).body.error?.code === 'prove';
  await age(9);
  assert.equal(await pay(), false);
  await age(11);
  assert.equal(await pay(), true, 'обычный ответ: десять минут');
  await choose('freshMinutes', 30);
  assert.equal(await pay(), false);
  await age(31);
  assert.equal(await pay(), true);
  await refused(keeper, 'freshMinutes', 480);
  assert.equal((await t.admin.put('/choices/freshMinutes', { value: 0 })).status, 400);
  await usual();
});

test('сколько живёт присланный код и сколько раз в нём можно ошибиться', async () => {
  const left = async (scope: string) => Math.round((await t.sql`select extract(epoch from expires_at - now()) / 60 as m from signin_codes where scope = ${scope}`)[0].m);
  const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  const survives = async (scope: string, mistakes: number) => {
    const code = await issueCode(t.sql, scope);
    for (let i = 0; i < mistakes; i++) assert.equal(await takeCode(t.sql, scope, wrong(code)), null);
    return (await takeCode(t.sql, scope, code)) !== null;
  };
  await issueCode(t.sql, 'один');
  assert.deepEqual([await left('один'), await survives('а', 4), await survives('б', 5)], [5, true, false]);
  await choose('codeMinutes', 15);
  await choose('codeTries', 2);
  await issueCode(t.sql, 'два');
  assert.deepEqual([await left('два'), await survives('в', 1), await survives('г', 2)], [15, true, false]);
  await refused(keeper, 'codeTries', 10);
  assert.equal((await t.admin.put('/choices/codeTries', { value: 100 })).status, 400, 'сто попыток на шесть цифр уже перебор');
  await usual();
});

test('равные права: обычно коллеги управляют друг другом, а по решению компании только администратор', async () => {
  const seen = async (id: string) => (await ok(hr.get('/users'))).users.find((u: any) => u.id === id);
  assert.equal((await seen(twin.id)).mayChange, true);
  await ok(hr.patch(`/users/${twin.id}`, { name: 'Инна Петрова' }));
  await choose('peers', false);
  assert.deepEqual([(await seen(twin.id)).mayChange, (await seen(ann.id)).mayChange], [false, true], 'тех, у кого прав меньше, это не касается');
  for (const [url, body] of [[`/users/${twin.id}/password`, {}], [`/users/${twin.id}/block`, {}]] as const) assert.equal((await hr.post(url, body)).status, 403, url);
  const no = await hr.patch(`/users/${twin.id}`, { roleIds: [role.sales] });
  assert.equal(no.status, 403);
  assert.doesNotMatch(no.body.error.message, /«Правила»/, 'кто правило не меняет, тому о нём и не говорят');
  await ok(t.admin.patch(`/users/${twin.id}`, { name: 'Инна Кадрова' }));
  await ok(hr.patch(`/users/${ann.id}`, { name: 'Анна' }));
  await refused(hr, 'peers', true);
  await usual();
});

test('руководителя команды назначает тот, кто управляет командами, или только администратор', async () => {
  const team = await t.id('teams', 'Команда 2');
  const put = (who: Client, leadId: string | null) => who.patch(`/teams/${team}`, { leadId });
  await ok(put(hr, ann.id));
  await choose('teamLeads', 'admin');
  assert.equal((await put(hr, lead.id)).status, 403);
  await ok(hr.patch(`/teams/${team}`, { name: 'Команда 2' }));
  await ok(put(t.admin, null));
  await refused(hr, 'teamLeads', 'teams');
  await usual();
  assert.equal((await put(hr, hr.id)).status, 403, 'себя руководителем не назначает никто, кроме администратора, при любом ответе');
});

test('дневной предел просмотров поднимает руководитель или только администратор', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' } });
  const rows = [];
  for (let i = 0; i < 4; i++) rows.push(await base.add({ Имя: `Клиент ${i}` }));
  await roleFor(t, 'tight', base.id, { limits: { card: { day: 2 } } });
  const u = await t.user({ roles: ['tight'], team: 'Команда 1', name: 'Любопытный' });
  for (const id of rows) await u.get(`/rows/${id}`);
  const [note] = await t.sql<{ link: string }[]>`select link from notifications where user_id = ${lead.id} and kind = 'guard' order by created_at desc limit 1`;
  const url = note.link.replace('/guard/', '/guard/limits/');
  assert.equal((await ok(lead.get(url))).mayRaise, true);
  await choose('limitRaise', 'admin');
  assert.equal((await ok(lead.get(url))).mayRaise, false);
  assert.equal((await lead.post(`${url}/raise`, { extra: 1 })).status, 403);
  await ok(t.admin.post(`${url}/raise`, { extra: 1 }));
  await refused(lead, 'limitRaise', 'lead');
  await usual();
  await ok(lead.post(`${url}/raise`, { extra: 1 }));
});

test('рабочее время: за сколько месяцев исправляют и кто стирает отметки', async () => {
  await ok(t.admin.put('/settings/time', { activity: true, shifts: false, off: [], maxShift: 14 }));
  const day = (monthsAgo: number) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - monthsAgo, 15)).toISOString().slice(0, 10); };
  const fix = (n: number) => ann.post('/time/fixes', { day: day(n), minutes: 60, reason: 'Забыла отметить' });
  assert.deepEqual([(await fix(1)).status, (await fix(2)).status], [200, 400]);
  await choose('timeBack', 3);
  assert.deepEqual([(await fix(2)).status, (await fix(3)).status, (await fix(4)).status], [200, 200, 400]);
  await choose('timeBack', 0);
  assert.match((await fix(1)).body.error.message, /только за этот месяц/);
  await refused(lead, 'timeBack', 12);

  await ok(t.admin.put('/settings/time', { activity: false, shifts: false, off: [], maxShift: 14 }));
  assert.equal((await keeper.post('/settings/time/erase')).status, 403);
  await refused(keeper, 'timeErase', 'settings');
  await choose('timeErase', 'settings');
  await ok(keeper.post('/settings/time/erase'));
  await usual();
  await closeForgotten(t.sql);
});
