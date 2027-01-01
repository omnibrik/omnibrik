// Люди, смены, время, вход и подключения: адреса, которые раньше не вызывала ни одна проверка. Дело, без прав, негодное, повтор, чужой номер.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { roleFor } from './guard-kit.ts';
import { makeBase } from './bricks-kit.ts';
import { NOWHERE } from './every-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { body, edit, monday, rules } from './shifts-kit.ts';
import { addKey, Browser, fails, loginOf, ok, setup } from './signin-kit.ts';

let t: TestApp;
let a: Client;
let junior: Client;
before(async () => {
  t = await testApp();
  a = t.admin;
});
beforeEach(async () => void (junior = await t.user({ roles: ['junior'], team: 'Команда 1' })));
after(() => t.close());
const gone = async (table: string, id: string) => (await t.sql`select archived_at from ${t.sql(table)} where id = ${id}`)[0].archived_at !== null;

test('порядок ролей, полей, калькуляторов, разделов, заготовок, документов: свой порядок, без прав и с мусором отказ', async () => {
  const base = await makeBase(t, { Один: { type: 'text' }, Два: { type: 'text' } });
  const calc = async (name: string) => (await ok(a.post('/calculators', { name, def: { fields: [], note: '', lines: [{ id: 'x', name: 'Итог', type: 'number', expr: '1', show: 'big' }] } }))).id as string;
  const made = {
    calculators: [await calc('Первый'), await calc('Второй')],
    sections: [(await ok(a.post('/sections', { name: 'Первый', icon: 'users' }))).id, (await ok(a.post('/sections', { name: 'Второй', icon: 'users' }))).id],
    replies: [(await ok(a.post('/inbox/replies', { name: 'Первый', text: 'Да' }))).id, (await ok(a.post('/inbox/replies', { name: 'Второй', text: 'Нет' }))).id],
    knowledge: [(await ok(a.post('/knowledge/sections', { name: 'Первый' }))).id, (await ok(a.post('/knowledge/sections', { name: 'Второй' }))).id],
  };
  const roles = (await t.sql<{ id: string }[]>`select id from roles order by position, name`).map((x) => x.id);
  const fields = (await t.sql<{ id: string }[]>`select id from fields where base_id = ${base.id} order by position`).map((x) => x.id);
  const places = async (table: string, ids: string[]) => (await t.sql<{ id: string }[]>`select id::text as id from ${t.sql(table)} where id::text = any(${ids}) order by position`).map((x) => x.id);
  const list: [put: (ids: unknown, who?: Client) => Promise<{ status: number; body: any }>, table: string, ids: string[]][] = [
    [(ids, who = a) => who.put('/roles/order', { ids }), 'roles', roles],
    [(ids, who = a) => who.put(`/bases/${base.id}/fields/order`, { ids }), 'fields', fields],
    [(ids, who = a) => who.put('/calculators/order', { ids }), 'calculators', made.calculators],
    [(ids, who = a) => who.put('/sections/order', { ids }), 'sections', made.sections],
    [(ids, who = a) => who.put('/inbox/replies/order', { ids }), 'reply_templates', made.replies],
    [(ids, who = a) => who.put('/knowledge/sections/order', { ids }), 'kb_sections', made.knowledge],
  ];
  for (const [put, table, ids] of list) {
    const back = [...ids].reverse();
    await ok(put(back));
    assert.deepEqual(await places(table, ids), back, table);
    await ok(put(back));
    // Удалённое и чужое в списке порядок не портит.
    await ok(put([...back, table === 'fields' ? 'f_none' : NOWHERE]));
    assert.deepEqual(await places(table, ids), back, table);
    const who = await t.user({ roles: ['junior'] });
    await fails(put(ids, who), 403);
    await fails(put('не список'), 400);
    await fails(put(Array.from({ length: 2000 }, () => ids[0])), 400);
    assert.deepEqual(await places(table, ids), back, `${table}: отказ ничего не поменял`);
  }
  assert.deepEqual((await ok(a.get('/bases'))).bases.find((b: any) => b.id === base.id).id, base.id);
  await ok(a.put('/papers/order', { ids: [] }));
  await fails(junior.put('/papers/order', { ids: [] }), 403);
  // Калькулятор и заготовка: архив и возврат.
  const [c] = made.calculators;
  await fails(junior.post(`/calculators/${c}/archive`, {}), 403);
  await ok(a.post(`/calculators/${c}/archive`, {}));
  assert.equal(await gone('calculators', c), true);
  await ok(a.post(`/calculators/${c}/restore`, {}));
  assert.equal(await gone('calculators', c), false);
  await fails(a.post(`/calculators/${NOWHERE}/restore`, {}), 404);
  const [r] = made.replies;
  await ok(a.patch(`/inbox/replies/${r}`, { name: 'Согласие', archived: true }));
  assert.equal(await gone('reply_templates', r), true);
  await ok(a.patch(`/inbox/replies/${r}`, { archived: false }));
  assert.equal((await ok(a.get('/inbox/replies'))).find((x: any) => x.id === r).name, 'Согласие');
  await fails(junior.patch(`/inbox/replies/${r}`, { name: 'Чужое' }), 403);
  await fails(a.patch(`/inbox/replies/${r}`, { text: '' }), 400);
  await fails(a.patch(`/inbox/replies/${NOWHERE}`, { name: 'Нет' }), 404);
  const [s] = made.sections;
  assert.equal((await ok(a.get('/sections'))).some((x: any) => x.id === s), true);
  await ok(a.del(`/sections/${s}`));
  await fails(junior.post(`/sections/${s}/restore`, {}), 403);
  await ok(a.post(`/sections/${s}/restore`, {}));
  await fails(a.post(`/sections/${NOWHERE}/restore`, {}), 404);
});

test('виды смен и потребность: правка, архив и возврат; просьбу отменяет только тот, кто просил', async () => {
  await rules(t, { swaps: 'free', takes: 'lead' });
  const kind = await ok(a.post('/shifts/kinds', { name: 'Вечер', from: '14:00', to: '22:00', rest: 30 }));
  const next = await ok(a.patch(`/shifts/kinds/${kind.id}`, { name: 'Поздний вечер' }));
  assert.deepEqual([next.name, next.from, next.rest], ['Поздний вечер', '14:00', 30], 'неприсланное осталось');
  await fails(junior.patch(`/shifts/kinds/${kind.id}`, { name: 'Чужое' }), 403);
  await fails(a.patch(`/shifts/kinds/${kind.id}`, { rest: 5000 }), 400);
  await fails(a.patch(`/shifts/kinds/${NOWHERE}`, { name: 'Нет' }), 404);
  await fails(a.patch('/shifts/kinds/не-номер', { name: 'Нет' }), 404);
  await fails(junior.post(`/shifts/kinds/${kind.id}/archive`, {}), 403);
  await ok(a.post(`/shifts/kinds/${kind.id}/archive`, {}));
  await ok(a.post(`/shifts/kinds/${kind.id}/archive`, {}));
  assert.equal(await gone('shift_kinds', kind.id), true);
  await ok(a.post(`/shifts/kinds/${kind.id}/restore`, {}));
  assert.equal(await gone('shift_kinds', kind.id), false);
  const need = await ok(a.post('/shifts/needs', { teamId: await t.id('teams', 'Команда 1'), roleId: await t.id('roles', 'junior'), days: [1, 2], from: '09:00', to: '18:00', people: 1 }));
  await ok(a.post(`/shifts/needs/${need.id}/archive`, {}));
  const other = await t.user({ roles: ['junior'], team: 'Команда 2' });
  await fails(other.post(`/shifts/needs/${need.id}/restore`, {}), 404);
  await ok(a.post(`/shifts/needs/${need.id}/restore`, {}));
  assert.equal(await gone('shift_needs', need.id), false);
  await fails(a.post(`/shifts/needs/${NOWHERE}/restore`, {}), 404);

  const day = monday();
  await edit(a, { add: [{ ...body(junior.id, day, '09:00', '18:00'), teamId: await t.id('teams', 'Команда 1') }] });
  await ok(a.post('/shifts/publish', { from: day, to: day }));
  const [shift] = await t.sql`select id from shifts where user_id = ${junior.id}`;
  const asked = await ok(junior.post(`/shifts/${shift.id}/ask`, { kind: 'give' }));
  const [ask] = await t.sql`select id, status from shift_asks where shift_id = ${shift.id}`;
  assert.ok(ask, JSON.stringify(asked));
  await fails(other.post(`/shifts/asks/${ask.id}/cancel`, {}), 404);
  await ok(junior.post(`/shifts/asks/${ask.id}/cancel`, {}));
  assert.equal((await t.sql`select status from shift_asks where id = ${ask.id}`)[0].status, 'cancelled');
  assert.equal((await junior.post(`/shifts/asks/${ask.id}/cancel`, {})).status, 409, 'второй раз отменять нечего');
  // Черновик графика отменяют целиком: чужой команде нельзя, опубликованное остаётся.
  await edit(a, { add: [{ ...body(junior.id, monday(2), '09:00', '18:00'), teamId: await t.id('teams', 'Команда 1') }] });
  await ok(a.post('/shifts/discard', { from: monday(2), to: monday(2) }));
  assert.equal((await t.sql`select count(*)::int as n from shift_drafts`)[0].n, 0);
  assert.equal((await t.sql`select count(*)::int as n from shifts where user_id = ${junior.id}`)[0].n, 1);
  await fails(a.post('/shifts/discard', {}), 400);
});

test('рабочее время: просьбу об исправлении забирает её автор, а решённую уже нет', async () => {
  await ok(junior.post('/time/known', {}));
  const [{ time_known_at: first }] = await t.sql`select time_known_at from users where id = ${junior.id}`;
  await ok(junior.post('/time/known', {}));
  assert.deepEqual((await t.sql`select time_known_at from users where id = ${junior.id}`)[0].time_known_at, first, 'второе нажатие времени не меняет');
  await ok(a.put('/settings/time', { activity: false, shifts: true, off: [], maxShift: 12 }));
  const day = addDays(ourToday(), -1);
  const made = await ok(junior.post('/time/fixes', { day, from: '09:00', to: '14:00', reason: 'Забыл отметиться' }));
  const [fix] = await t.sql`select id, status from work_fixes where user_id = ${junior.id}`;
  assert.ok(fix, JSON.stringify(made));
  const other = await t.user({ roles: ['junior'] });
  assert.ok([403, 404].includes((await other.post(`/time/fixes/${fix.id}/cancel`, {})).status));
  await ok(junior.post(`/time/fixes/${fix.id}/cancel`, {}));
  assert.notEqual((await t.sql`select status from work_fixes where id = ${fix.id}`)[0]?.status, 'waiting');
  const again = await junior.post(`/time/fixes/${fix.id}/cancel`, {});
  assert.ok(again.status >= 400 && again.status < 500, `повтор: ${again.status}`);
  assert.ok([403, 404].includes((await junior.post(`/time/fixes/${NOWHERE}/cancel`, {})).status));
});

test('вход: своему ключу дают имя, чужому нельзя; начатый вход отменяется', async () => {
  await setup(a, { ways: ['app', 'key'] });
  const b = new Browser(t, { ip: '198.51.100.7' });
  await ok(b.login(await loginOf(t, junior.id)));
  await addKey(b);
  const [way] = await t.sql`select id from signin_ways where user_id = ${junior.id}`;
  await ok(b.send('PATCH', `/signin/ways/${way.id}`, { name: 'Рабочий ноутбук' }));
  assert.equal((await t.sql`select name from signin_ways where id = ${way.id}`)[0].name, 'Рабочий ноутбук');
  await fails(a.patch(`/signin/ways/${way.id}`, { name: 'Чужое' }), 404);
  await fails(b.send('PATCH', `/signin/ways/${way.id}`, { name: ' ' }), 400);
  const c = new Browser(t, { ip: '198.51.100.8' });
  await ok(c.post('/signin/cancel', {}));
  await ok(c.post('/signin/cancel', {}));
  assert.equal(await c.inside(), false);
});

test('предел просмотров: поднимает руководитель, а не сам человек', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' } });
  const rows = [await base.add({ Имя: 'Анна' }), await base.add({ Имя: 'Борис' })];
  await roleFor(t, 'every_limit', base.id, { view: 'all', limits: { card: { day: 1 } } });
  const u = await t.user({ roles: ['every_limit'] });
  await ok(u.get(`/rows/${rows[0]}`));
  await fails(u.get(`/rows/${rows[1]}`), 429);
  await t.settle();
  const [hit] = await t.sql`select id from view_limits where user_id = ${u.id}`;
  assert.ok((await ok(a.get(`/guard/limits/${hit.id}`))).id);
  await fails(junior.get(`/guard/limits/${hit.id}`), 404);
  await fails(a.get(`/guard/limits/${NOWHERE}`), 404);
  await fails(a.post(`/guard/limits/${hit.id}/raise`, { extra: 1.5 }), 400);
  await ok(a.post(`/guard/limits/${hit.id}/raise`, { extra: 1 }));
  await ok(u.get(`/rows/${rows[1]}`));
  assert.ok((await ok(a.get('/guard/fields'))).kinds.secret);
});

// Адреса чужих сервисов пишутся прямо в базу: при создании система спрашивает их у интернета, а проверкам туда нельзя.
test('веб-хук, сервис и бот: отключённое возвращается, несуществующее нет', async () => {
  const hook = (await t.sql`insert into webhooks (name, url, events, secret) values ('Сайт', 'https://hooks.example.invalid/x', '{row.created}', 'x') returning id`)[0].id;
  await ok(a.del(`/webhooks/${hook}`));
  assert.equal(await gone('webhooks', hook), true);
  await fails(junior.post(`/webhooks/${hook}/restore`, {}), 403);
  await ok(a.post(`/webhooks/${hook}/restore`, {}));
  assert.equal(await gone('webhooks', hook), false);
  await fails(a.post(`/webhooks/${NOWHERE}/restore`, {}), 404);
  const service = (await t.sql`insert into connections (name, url) values ('Склад', 'https://mcp.example.invalid/mcp') returning id`)[0].id;
  await ok(a.del(`/connections/${service}`));
  await fails(junior.post(`/connections/${service}/restore`, {}), 403);
  await ok(a.post(`/connections/${service}/restore`, {}));
  assert.equal(await gone('connections', service), false);
  await fails(a.post(`/connections/${service}/restore`, {}), 404);
  const [bot] = await t.sql`insert into telegram_bots (name, kind, archived_at) values ('Рабочий', 'staff', now()) returning id`;
  await fails(junior.post(`/telegram/bots/${bot.id}/restore`, {}), 403);
  await ok(a.post(`/telegram/bots/${bot.id}/restore`, {}));
  assert.equal(await gone('telegram_bots', bot.id), false);
  await fails(a.post(`/telegram/bots/${bot.id}/restore`, {}), 404);
  const group = (await ok(a.post('/telegram/groups', { name: 'Дежурные', botId: bot.id }))).id;
  await ok(a.del(`/telegram/groups/${group}`));
  await fails(junior.post(`/telegram/groups/${group}/restore`, {}), 403);
  await ok(a.post(`/telegram/groups/${group}/restore`, {}));
  assert.equal(await gone('telegram_groups', group), false);
  assert.deepEqual(await ok(a.get(`/telegram/people/${junior.id}`)), { person: null });
  await fails(junior.get(`/telegram/people/${junior.id}`), 403);
  assert.ok(Array.isArray((await ok(a.get('/telegram/choices'))).processes));
  await fails(junior.get('/telegram/choices'), 403);
});
