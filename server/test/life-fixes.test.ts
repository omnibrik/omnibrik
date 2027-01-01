// Найдено прогоном life.test.ts и сведено к самому короткому повтору.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { channelTick } from '../src/core/channels.ts';
import { emit, on, runOne } from '../src/core/events.ts';
import type { Sql } from '../src/db.ts';
import { shiftDate } from '@crm/shared/sandbox';
import { instant, zoned } from '@crm/shared/zone';
import { task as step } from './accept-kit.ts';
import { publishDef } from './talk-kit.ts';
import { rescueTask } from '../src/modules/engine/tasks.ts';
import { engineTick } from '../src/modules/engine/ticks.ts';
import { nextRun } from '../src/modules/engine/time.ts';
import { providers } from '../src/modules/finance/providers.ts';
import { askProof, proofs, turned, useProof } from '../../web/src/pages/settings/signin/ask.ts';
import { agent, all } from './agent-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());
const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => { const x = await r; assert.equal(x.status, 200, JSON.stringify(x.body)); return x.body; };

test('курсы записываются, даже если в этот миг применяли настройку', async () => {
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  await ok(t.admin.post('/finance/currencies', { codes: ['EUR'] }));
  const [{ id }] = await t.sql<{ id: string }[]>`select id from rate_sets where key = 'main'`;
  await ok(t.admin.patch(`/finance/rate-sets/${id}`, { sources: ['frankfurter'], everyMinutes: 60 }));
  providers.frankfurter = { ...providers.frankfurter, load: async (_codes, main) => ({ in: main, prices: { EUR: { rate: 1.25, asOf: null } } }) };
  let update: Promise<{ status: number; body: any }> | null = null;
  await t.sql.begin(async (tx) => {
    // Применение настройки запирает курсы целиком, а потом меняет то, что обновление курсов уже держит.
    await tx`set local deadlock_timeout = '20s'`;
    await tx`lock table rates in share row exclusive mode`;
    update = t.admin.post(`/finance/rate-sets/${id}/update`);
    for (let i = 0; i < 700 && !(await t.sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).length; i++) await sleep(20);
    await tx`update settings set value = value where key = 'currency'`;
  });
  assert.equal((await update!).status, 200, JSON.stringify((await update!).body));
  const [r] = await t.sql<{ rate: number }[]>`select rate from rates where set_id = ${id} and code = 'EUR' order by at desc limit 1`;
  assert.equal(r?.rate, 1.25);
});

test('связь оборвалась, когда событие уже записалось: второй раз оно не выполняется', async () => {
  let times = 0;
  on('проба_обрыва', async () => void times++);
  await t.settle();
  await emit(t.sql, 'проба_обрыва', {});
  // База успела всё сохранить, а подтверждение до сервера не дошло: для него это такая же ошибка, как любой обрыв.
  const torn = new Proxy(t.sql, { get: (sql, key) => (key !== 'begin' ? Reflect.get(sql, key) : async (fn: never) => {
    await sql.begin(fn);
    throw Object.assign(new Error('write CONNECTION_CLOSED'), { code: 'CONNECTION_CLOSED' });
  }) }) as Sql;
  await runOne(torn);
  const [e] = await t.sql<{ done: boolean; attempts: number }[]>`select done_at is not null as done, attempts from outbox where kind = 'проба_обрыва'`;
  await t.sql`update outbox set run_at = now() where done_at is null`;
  await t.settle();
  assert.deepEqual([e.done, times], [true, 1], 'событие выполнено ровно один раз');
});

test('часы базы спешат на десять минут: расписание срабатывает один раз, а не пока сервер не догонит', async () => {
  const id = await publishDef(t, [step('x', { kind: 'user', userId: t.admin.id }, 'делает')], { start: { kind: 'schedule', every: 'min', n: 5, day: 1, time: '09:00' } as never });
  await t.settle();
  const report = (await ok(t.admin.get<{ id: string }[]>('/reports')) as unknown as { id: string }[])[0]?.id ?? (await t.sql<{ id: string }[]>`select id from reports limit 1`)[0].id;
  await t.sql`update reports set next_at = null`;
  const role = await t.id('roles', 'admin');
  let behind = 0;
  shiftDate(() => behind);
  try {
    // Пятиминутная отметка по часам базы уже прошла, а по часам сервера она ещё впереди.
    behind = -10 * 60_000;
    await t.sql`update timers set fire_at = date_bin('5 minutes', now(), 'epoch') where process_id = ${id} and kind = 'schedule' and done_at is null`;
    await t.sql`update reports set schedule = ${t.sql.json({ every: 'day', day: 1, time: new Date(Date.now() + 300_000).toISOString().slice(11, 16), roleIds: [role] })}, next_at = now() where id = ${report}`;
    await t.settle();
  } finally {
    behind = 0;
  }
  const [{ n }] = await t.sql<{ n: number }[]>`select count(*)::int as n from requests where process_id = ${id}`;
  assert.equal(n, 1, 'заявок по расписанию');
  const [timer] = await t.sql<{ later: boolean }[]>`select fire_at > now() - interval '5 minutes' and fire_at > date_bin('5 minutes', now(), 'epoch') as later from timers where process_id = ${id} and kind = 'schedule' and done_at is null`;
  assert.ok(timer.later, 'следующий запуск позже сработавшего');
  const [{ said }] = await t.sql<{ said: number }[]>`select count(*)::int as said from notifications where kind = 'report' and user_id = ${t.admin.id}`;
  assert.ok(said <= 1, `о готовом отчёте сказали ${said} раз`);
});

test('просьба агента: связь оборвалась на подтверждении, второе нажатие не платит ещё раз', async () => {
  const robot = await agent(t, t.admin, { scopes: all('write', 'money') });
  const paid = async () => (await t.sql`select 1 from operations where comment = 'Возврат клиенту'`).length;
  const { ask } = await robot.ok('run', { operation: 'money.add', input: { kind: 'expense', account: 'Основной', amount: 500, category: 'Прочие расходы', comment: 'Возврат клиенту' }, ask_human: true });
  const begin = t.sql.begin;
  let n = 0;
  // Первая транзакция отмечает просьбу, вторая платит. У второй теряется ответ базы.
  (t.sql as { begin: unknown }).begin = async (...args: never[]) => {
    const r = await (begin as (...a: never[]) => Promise<unknown>).apply(t.sql, args);
    if (++n === 2) throw Object.assign(new Error('write CONNECTION_CLOSED'), { code: 'CONNECTION_CLOSED' });
    return r;
  };
  try { await t.admin.post(`/agents/asks/${ask}/accept`, {}); } finally { (t.sql as { begin: unknown }).begin = begin; }
  assert.ok(n >= 2, `транзакций было ${n}`);
  await t.admin.post(`/agents/asks/${ask}/accept`, {});
  assert.equal(await paid(), 1, 'деньги ушли один раз');
});

test('сервер упал, пока отмечал потерянное сообщение клиенту: заявка об этом всё равно узнает', async () => {
  const [d] = await t.sql<{ id: string }[]>`insert into dialogs (name, status) values ('Клиент', 'open') returning id`;
  const [c] = await t.sql<{ id: string }[]>`insert into contacts (dialog_id, channel, account, address, name) values (${d.id}, 'site', '', 'клиент-1', 'Клиент') returning id`;
  const [m] = await t.sql<{ id: string }[]>`insert into client_messages (dialog_id, contact_id, kind, incoming, text, status, next_at) values (${d.id}, ${c.id}, 'text', false, 'Привет', 'sending', now() - interval '1 minute') returning id`;
  await t.sql`create function no_event() returns trigger language plpgsql as $$ begin raise exception 'питание пропало'; end $$`;
  await t.sql`create trigger no_event before insert on outbox for each row when (new.kind = 'client_failed') execute function no_event()`;
  await assert.rejects(channelTick(t.sql));
  await t.sql`drop trigger no_event on outbox`;
  const status = async () => (await t.sql<{ status: string }[]>`select status from client_messages where id = ${m.id}`)[0].status;
  assert.equal(await status(), 'sending', 'без события нет и отметки');
  await channelTick(t.sql);
  assert.deepEqual([await status(), (await t.sql`select 1 from outbox where kind = 'client_failed'`).length], ['failed', 1]);
});

test('связь оборвалась на напоминании о просрочке: его пришлют в следующий раз, а не потеряют', async () => {
  const id = await publishDef(t, [step('x', { kind: 'user', userId: t.admin.id }, 'делает срочное', { due: { n: 1, unit: 'hour' } })]);
  const { requestId } = await ok(t.admin.post(`/processes/${id}/start`, { data: {} }));
  await t.settle();
  await t.sql`update tasks set due_at = now() - interval '1 minute' where request_id = ${requestId}`;
  const torn = new Proxy(t.sql, { get: (sql, key) => (key !== 'begin' ? Reflect.get(sql, key) : async () => { throw Object.assign(new Error('write CONNECTION_CLOSED'), { code: 'CONNECTION_CLOSED' }); }) }) as Sql;
  await engineTick(torn);
  await engineTick(t.sql);
  const [x] = await t.sql<{ late: boolean; said: number }[]>`select late_at is not null as late, (select count(*)::int from notifications n where n.link = '/tasks/' || t.id and n.kind = 'late') as said from tasks t where request_id = ${requestId}`;
  assert.deepEqual([x.late, x.said], [true, 1], 'напоминание пришло один раз');
});

test('связь оборвалась, пока искали замену уволенному, а нового исполнителя тут же тоже уволили: задача не ждёт минуту', async () => {
  const [first, second] = [await t.user({ roles: ['junior'] }), await t.user({ roles: ['junior'] })];
  const id = await publishDef(t, [step('x', { kind: 'user', userId: first.id }, 'делает')]);
  const { requestId } = await ok(t.admin.post(`/processes/${id}/start`, { data: {} }));
  await t.settle();
  const holder = async () => (await t.sql<{ id: string }[]>`select assignee_id as id from tasks where request_id = ${requestId} and status = 'open'`)[0].id;
  const dismiss = (who: string) => t.sql`update users set status = 'dismissed' where id = ${who}`;
  assert.equal(await holder(), first.id);
  await dismiss(first.id);
  const torn = new Proxy(t.sql, { get: (sql, key) => (key !== 'begin' ? Reflect.get(sql, key) : async () => { throw Object.assign(new Error('write CONNECTION_CLOSED'), { code: 'CONNECTION_CLOSED' }); }) }) as Sql;
  await engineTick(torn);
  assert.equal(await holder(), first.id, 'связи не было, и передать не вышло');
  await engineTick(t.sql);
  assert.equal(await holder(), t.admin.id, 'через секунду попробовали снова');
  // Администратор передал задачу другому, а его в ту же минуту тоже уволили.
  await t.sql`update tasks set assignee_id = ${second.id} where request_id = ${requestId} and status = 'open'`;
  await dismiss(second.id);
  await engineTick(t.sql);
  assert.equal(await holder(), t.admin.id, 'недавняя замена новой не мешает');
});

test('часы переводят в полночь: ежедневное расписание не пропускает этот день и не повторяет вчерашний', () => {
  for (const [timezone, day] of [['America/Havana', '2028-03-12'], ['America/Santiago', '2027-09-05'], ['Europe/Berlin', '2028-03-26'], ['America/New_York', '2028-03-12']] as const) {
    for (const time of ['00:00', '00:30', '02:30', '23:30']) {
      let at = new Date(Date.parse(`${day}T12:00:00Z`) - 5 * 86_400_000);
      const days = Array.from({ length: 8 }, () => zoned((at = nextRun({ kind: 'schedule', every: 'day', day: 1, time }, at, { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone } as never)), timezone).date);
      assert.equal(new Set(days).size, 8, `${timezone} ${time}: ${days}`);
      assert.ok(days.includes(day), `${timezone} ${time} пропустило ${day}: ${days}`);
    }
    assert.equal(zoned(instant(day, '00:00', timezone), timezone).date, day, 'день начинается в свой день');
  }
});

test('задачу закрыли, пока ей искали нового исполнителя: это не ошибка сервера', async () => {
  const id = await publishDef(t, [step('x', { kind: 'user', userId: t.admin.id }, 'делает')]);
  const { requestId } = await ok(t.admin.post(`/processes/${id}/start`, { data: {} }));
  await t.settle();
  const [x] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${requestId}`;
  await ok(t.admin.post(`/tasks/${x.id}/complete`, { data: {} }));
  await t.sql.begin((tx) => rescueTask(tx, x.id));
  assert.equal((await t.sql<{ status: string }[]>`select status from tasks where id = ${x.id}`)[0].status, 'done');
});

test('вход подтвердили, пока шёл соседний запрос: сайт повторяет его с новым ключом, а не просит войти', async () => {
  const before = proofs();
  assert.equal(await turned(before), false, 'никто ничего не подтверждал: отказ настоящий');
  const asked = askProof();
  setTimeout(() => useProof.getState().done!(true), 30);
  assert.equal(await turned(before), true, 'отказ обогнал ответ на подтверждение: его дожидаются');
  assert.equal(await asked, true);
  assert.equal(await turned(before), true, 'подтвердили раньше, чем пришёл отказ');
  const now = proofs();
  void askProof();
  setTimeout(() => useProof.getState().done!(false), 30);
  assert.equal(await turned(now), false, 'окно закрыли: ключ прежний');
});
