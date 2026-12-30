// Ответы «Правил» и действия процессов, которых не касался ни один тест: проверяем не сохранение, а то, что от ответа меняется поведение.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import { emptyReport } from '@crm/shared/report';
import { runTicks } from '../src/core/events.ts';
import { createRow } from '../src/core/rows.ts';
import { tellWhom } from '../src/modules/system/people.ts';
import { systemRules } from '../src/modules/system/rules.ts';
import { finished, makeBase, ok, publish, start, testApp, turn, until, view, type Client, type TestApp } from './bricks-kit.ts';
import { roleFor } from './guard-kit.ts';
import { step } from './portal-kit.ts';

let t: TestApp;
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const usual = () => t.sql`delete from settings where key = 'choices'`;
const role = async (key: string, ...caps: string[]) => {
  const [r] = await t.sql`insert into roles (key, name) values (${key}, ${key}) returning id`;
  for (const c of caps) await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'cap', ${c}, 'true')`;
  return r.id as string;
};
before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })}) on conflict (key) do update set value = excluded.value`;
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  await t.settle();
});
after(() => t.close());

// ——— Правила ———

test('модули: удачные запуски без записей, с записями и ошибки хранятся столько, сколько выбрано', async (c) => {
  await choose('moduleKeepOk', 3);
  await choose('moduleKeepLog', 10);
  const [p] = await t.sql`insert into plugins ${t.sql({ code: 'test.keep', name: 'Проба', version: '1.0.0', file: t.sql.json({}) as never, rights: t.sql.json({ rights: [], hosts: [] }) as never, hook_token: 'every-keep', sign_secret: Buffer.from('x') })} returning id`;
  const run = async (state: string, days: number, log: string[] = []) => (await t.sql`insert into plugin_runs (plugin_id, kind, handler, state, log, created_at) values (${p.id}, 'event', '{}', ${state}, ${log}, now() - make_interval(days => ${days})) returning id`)[0].id as string;
  const [stays, goes] = [[await run('ok', 2), await run('ok', 5, ['Записал']), await run('failed', 5)], [await run('ok', 4), await run('ok', 11, ['Записал']), await run('failed', 11)]];
  // Уборка идёт раз в час, и первый раз она уже прошла.
  c.mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * 3_600_000 });
  await runTicks(t.sql);
  c.mock.timers.reset();
  const left = async () => (await t.sql`select id from plugin_runs where plugin_id = ${p.id}`).map((x) => x.id as string);
  await until(t, 'старые запуски убраны', async () => (await left()).length === stays.length, 40);
  assert.deepEqual((await left()).sort(), stays.sort());
  assert.ok(goes.length);
  await t.sql`delete from plugins where id = ${p.id}`;
  await usual();
});

test('обновления и копии: служба получает выбранное, а сообщения идут тем, кого назвали', async () => {
  const plain = await systemRules(t.sql);
  const [keeper, plainOne] = [await t.user({ roles: [] }), await t.user({ roles: ['junior'] })];
  await t.sql`insert into user_roles (user_id, role_id) values (${keeper.id}, ${await role('keeps', 'settings')})`;
  assert.ok(!(await tellWhom(t.sql)).includes(keeper.id), 'обычно узнают только администраторы');
  for (const [id, value, key] of [
    ['updateLook', 'never', 'look'], ['updateTell', 'settings', 'tell'], ['updateBack', 7, 'keepBack'], ['backupDays', 5, 'days'], ['backupMonths', 2, 'months'], ['backupTry', 'week', 'try'],
  ] as const) {
    assert.notEqual(plain[key], value, id);
    await choose(id, value);
    assert.equal((await systemRules(t.sql))[key], value, id);
  }
  const told = await tellWhom(t.sql);
  assert.ok(told.includes(t.admin.id) && told.includes(keeper.id) && !told.includes(plainOne.id));
  await usual();
});

test('свой уровень: обычно меняет другой, компания может разрешить', async () => {
  const boss = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${boss.id}, ${await role('grows', 'motivation')})`;
  const line = (await ok(t.admin.post('/motivation/lines', { name: 'Рост', roleId: null }))).id;
  const grade = (await ok(t.admin.post('/motivation/grades', { lineId: line, name: 'Старший' }))).id;
  const set = (who: Client) => who.post(`/motivation/users/${boss.id}/grade`, { lineId: line, gradeId: grade, reason: 'Проверка' });
  assert.equal((await set(boss)).status, 403);
  assert.equal((await boss.put('/choices/gradeSelf', { value: true })).status, 403);
  await choose('gradeSelf', true);
  assert.equal((await set(boss)).status, 200);
  await usual();
});

// ——— Источник отчёта «Выдача строк» ———

test('отчёт по выданным строкам: сколько у кого, и только своё без права смотреть всех', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  for (let i = 0; i < 3; i++) await b.add({ Имя: `Лид ${i}` });
  const p = await publish(t, { steps: [{ id: 'give', kind: 'issue', baseId: b.id, filter: everything, who: { kind: 'starter' }, perTake: 2, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [] }, step('task', { id: 's', who: { kind: 'starter' }, action: 'звонит' })] } as never);
  await start(t.admin, p);
  await turn(t);
  const config = { ...emptyReport('issued'), period: { field: null, kind: 'all' }, view: 'table', groups: [{ field: 'status' }] };
  const total = async (who: Client) => (await who.post('/data/reports/run', { config })) as { status: number; body: any };
  const mine = await total(t.admin);
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.match(JSON.stringify(mine.body.rows), /"v":2/);
  await roleFor(t, 'counts', b.id, { view: 'none' }, [{ object: 'cap', id: 'reports', rights: true }]);
  const other = await total(await t.user({ roles: ['counts'] }));
  assert.equal(other.status, 200, JSON.stringify(other.body));
  assert.doesNotMatch(JSON.stringify(other.body.rows), /"v":2/, 'чужие выдачи не считаются');
});

// ——— Действия процессов про деньги ———

test('аванс и расчёт при увольнении: сумма как на бумаге, второй раз не платит', async () => {
  const staff = await t.id('bases', 'staff');
  const ann = await t.user({ roles: ['junior'], name: 'Анна' });
  // 21 рабочий день в ноябре 2026 года, ставка 2100: день стоит 100. С 1 по 13 ноября 10 рабочих дней.
  await t.sql.begin((tx) => createRow(tx, staff, { st_name: 'Анна', st_status: 'works', st_user: ann.id, st_rate: '2100', st_hired: '2026-11-01' } as never, { userId: null }));
  await t.sql`update row_history set at = '2026-10-01T09:00:00Z' where row_id in (select id from rows where base_id = ${staff} and data ->> 'st_user' = ${ann.id})`;
  const account = (await ok(t.admin.post('/finance/accounts', { name: 'Зарплатный', currency: 'USD', opening: 1_000_000 }))).id;
  const val = (value: unknown) => ({ value });
  const advance = await publish(t, { steps: [step('action', { id: 'pay', action: 'payroll.advance', inputs: { userId: val(ann.id), currency: val('USD'), amount: val(30_000), accountId: val(account), comment: val('Ремонт') } })] } as never);
  const first = await start(t.admin, advance);
  await finished(t, first);
  const spent = async () => Number((await t.sql`select coalesce(sum(amount), 0)::bigint as n from operations where kind = 'expense' and cancelled_at is null`)[0].n);
  assert.deepEqual([(await view(t, first)).status, await spent()], ['done', 30_000]);

  const leaver = { userId: val(ann.id), lastDay: val('2026-11-13') };
  const final = await publish(t, { steps: [
    step('action', { id: 'count', action: 'payroll.final', inputs: leaver }),
    step('action', { id: 'pay', action: 'payroll.settle', inputs: { ...leaver, amount: { ref: 'step.count.total' }, accountId: val(account), basis: { ref: 'step.count.basis' } } }),
  ] } as never);
  const request = await start(t.admin, final);
  await finished(t, request);
  assert.equal((await view(t, request)).status, 'done', JSON.stringify((await view(t, request)).error ?? null));
  // 10 дней по 100 минус аванс 300.
  assert.equal(await spent(), 30_000 + 70_000);
  assert.deepEqual((await t.sql`select last_day::text as day, amount::int as n from dismissals where user_id = ${ann.id}`).map((x) => [x.day, x.n]), [['2026-11-13', 70_000]]);
  const twice = await start(t.admin, final);
  await turn(t);
  const stuck = await view(t, twice);
  assert.equal(stuck.status, 'error');
  assert.match(JSON.stringify(stuck), /расчёт по .* уже выплачен/);
  assert.equal(await spent(), 100_000, 'вторая заявка ничего не выплатила');
});

test('курс из процесса: пишется, а скачок, ноль и основная валюта останавливают заявку', async () => {
  const [set] = await t.sql`select id from rate_sets where key = 'main'`;
  const setRate = async (currency: string, rate: unknown) => {
    const p = await publish(t, { form: [{ id: 'r', name: 'Курс', type: 'number' }], steps: [step('action', { id: 'rate', action: 'rate.set', inputs: { setId: { value: set.id }, currency: { value: currency }, rate: { ref: 'data.r' } } })] } as never);
    const id = await start(t.admin, p, { data: { r: rate } });
    await turn(t);
    return view(t, id);
  };
  assert.equal((await setRate('GBP', 1.25)).status, 'done');
  assert.equal(Number((await t.sql`select rate from rates where set_id = ${set.id} and code = 'GBP' order by at desc limit 1`)[0].rate), 1.25);
  for (const [currency, rate, why] of [['GBP', 125, /изменился с/], ['GBP', 0, /больше нуля/], ['GBP', -1, /больше нуля/], ['USD', 2, /всегда 1/]] as const) {
    const r = await setRate(currency, rate);
    assert.equal(r.status, 'error', `${currency} ${rate}`);
    assert.match(JSON.stringify(r), why);
  }
  assert.equal(Number((await t.sql`select rate from rates where set_id = ${set.id} and code = 'GBP' order by at desc limit 1`)[0].rate), 1.25);
});

test('данные из кабинета записывает только заявка, которую завёл кабинет', async () => {
  const p = await publish(t, { steps: [step('action', { id: 'apply', action: 'profile.apply', inputs: {} })] } as never);
  const id = await start(t.admin, p);
  await turn(t);
  const r = await view(t, id);
  assert.equal(r.status, 'error');
  assert.match(JSON.stringify(r), /В этой заявке нет изменений/);
});
