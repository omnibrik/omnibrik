import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { toMinor } from '@crm/shared/money';
import { earn, emptyCommission, type CheckReply, type CommissionDef, type CommissionsReply, type Growth, type PeopleReply, type RuleRow } from '@crm/shared/motivation';
import { emptyReport, type ReportResult } from '@crm/shared/report';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { close, DEAL, finish, ok, publish, rowsOf, start } from './motivation-kit.ts';
import { drain, emit } from '../src/core/events.ts';
import { registerHours } from '../src/core/ledger.ts';
import { createRow } from '../src/core/rows.ts';
import { countOld } from '../src/modules/motivation/growth.ts';

let t: TestApp;
let [boss, fin, dir, lead, ann, bob]: Client[] = [];
let deal = '';
let rateSet = '';
const id = {} as Record<'line' | 'junior' | 'senior', string>;
const month = ourToday().slice(0, 7);
const usdt = (n: number) => toMinor(n, 'USDT');
const kzt = (n: number) => toMinor(n, 'KZT');
/** В суммах стоят неразрывные пробелы. */
const plain = (s: string | null) => s?.replace(/\s/g, ' ');

const rule = async (name: string, def: Partial<CommissionDef>, on = true): Promise<string> => {
  const { id: made } = ok<any>(await boss.post('/motivation/rules', { name, def: { ...emptyCommission(), processes: [deal], ...def } }));
  if (on) ok(await boss.post(`/motivation/rules/${made}/on`));
  return made;
};
const off = async (ruleId: string) => ok(await boss.post(`/motivation/rules/${ruleId}/archive`));
const setGrade = async (c: Client, gradeId: string | null, lineId = id.line) => ok(await boss.post(`/motivation/users/${c.id}/grade`, { lineId, gradeId, reason: 'Решили на встрече' }));

before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })})`;
  // Мотивацией управляет обычная роль с одним правом: администратору видно всё и без неё.
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values ('grow', 'Мотивация') returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'cap', 'motivation', 'true')`;
  [boss, fin, dir] = [await t.user({ roles: ['grow'] }), await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] })];
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  [ann, bob] = [await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['sales'], team: 'Команда 2', name: 'Боб' })];
  ok(await dir.put('/finance/main', { currency: 'KZT' }));
  await t.settle();
  rateSet = ok<any>(await dir.get('/finance/rates')).sets.find((s: any) => s.main ?? s.key === 'main').id;
  ok(await dir.put('/finance/rates', { setId: rateSet, code: 'USDT', rate: '500', sure: true }));
  await t.settle();
  deal = await publish(t, 'Быстрая сделка', DEAL);
  id.line = ok<any>(await boss.post('/motivation/lines', { name: 'Продажи' })).id;
  id.junior = ok<any>(await boss.post('/motivation/grades', { lineId: id.line, name: 'Джун' })).id;
  id.senior = ok<any>(await boss.post('/motivation/grades', { lineId: id.line, name: 'Старший', color: 'violet' })).id;
});
after(async () => {
  registerHours(null);
  await t?.close();
});

test('процент в USDT начисляется один раз и попадает в ведомость в основной валюте', async () => {
  const r = await rule('Процент со сделки', { of: ['data.sum'], rate: 1 });
  const one = await start(ann, deal, { cur: 'USDT', sum: '1000' });
  await finish(ann, one);
  await t.settle();
  // То же событие пришло ещё раз, и сразу дважды.
  await t.sql.begin(async (tx) => {
    for (let i = 0; i < 4; i++) await emit(tx, 'request_finished', { requestId: one, processId: deal, status: 'done' });
  });
  await Promise.all([drain(t.sql), drain(t.sql), drain(t.sql)]);
  await t.settle();
  const rows = await rowsOf(t, one);
  assert.deepEqual(rows.map((x) => [x.user_id, Number(x.accrued), x.accrued_in, x.kind, Number(x.main_amount), Number(x.rate)]), [[ann.id, usdt(10), 'USDT', 'percent', kzt(5000), 1]]);

  ok(await fin.post('/finance/payrolls', { month }));
  const sheet = async () => ok<any>(await fin.get(`/finance/payrolls/${month}`)).people.find((p: any) => p.userId === ann.id);
  assert.deepEqual([(await sheet()).currency, (await sheet()).total], ['KZT', kzt(5000)]);

  // Ошибку исправляет обратное начисление: прежнее остаётся на месте.
  assert.equal((await boss.post(`/motivation/commissions/${rows[0].id}/reverse`, { reason: '' })).status, 400);
  ok(await boss.post(`/motivation/commissions/${rows[0].id}/reverse`, { reason: 'Клиент вернул деньги' }));
  assert.equal((await boss.post(`/motivation/commissions/${rows[0].id}/reverse`, { reason: 'Ещё раз' })).status, 409);
  await t.settle();
  assert.deepEqual((await t.sql`select amount from accruals where request_id = ${one} order by created_at, amount desc`).map((x) => Number(x.amount)), [usdt(10), -usdt(10)]);
  const mine = ok(await ann.get<Growth>('/motivation/me'));
  assert.deepEqual([mine.total, mine.commissions[0].reversed?.reason, plain(mine.commissions[0].how)], [0, 'Клиент вернул деньги', '1% от 1 000 USDT']);
  await off(r);
});

test('отменённая и неудачная заявка комиссии не даёт, условие по полю отсекает лишнее', async () => {
  const fails = await publish(t, 'Сделка с отказом', { ...DEAL, steps: [...DEAL.steps!, { id: 'e', kind: 'end', label: 'Не вышло', outcome: 'fail' }] });
  const r = await rule('Крупные', { processes: [deal, fails], of: ['data.sum'], rate: 10, filter: { match: 'all', items: [{ id: 'c', field: 'data.size', op: 'eq', value: 'big' }] } });
  const big = { cur: 'KZT', sum: '1000', size: 'big' };
  const failed = await close(t, ann, fails, big);
  const cancelled = await start(ann, deal, big);
  ok(await t.admin.post(`/requests/${cancelled}/cancel`, { reason: 'Передумали' }));
  const small = await close(t, ann, deal, { ...big, size: 'small' });
  const good = await close(t, ann, deal, big);
  await t.settle();
  assert.deepEqual([(await rowsOf(t, failed)).length, (await rowsOf(t, cancelled)).length, (await rowsOf(t, small)).length], [0, 0, 0]);
  assert.deepEqual((await rowsOf(t, good)).map((x) => Number(x.accrued)), [kzt(100)]);
  await off(r);
});

test('ставка берётся по уровню на момент закрытия, правка правила действует на новые заявки', async () => {
  await setGrade(bob, id.junior);
  const r = await rule('По уровню', { of: ['data.sum'], rate: 1, lineId: id.line, rates: { [id.senior]: 1.5 } });
  const data = { cur: 'KZT', sum: '10000' };
  const first = await start(bob, deal, data);
  await finish(bob, first);
  // Уровень сменили после закрытия, а событие обрабатывается уже потом.
  await setGrade(bob, id.senior);
  await t.settle();
  const second = await close(t, bob, deal, data);
  const amounts = async (x: string) => (await rowsOf(t, x)).map((y) => [Number(y.accrued), y.version]);
  assert.deepEqual([await amounts(first), await amounts(second)], [[[kzt(100), 1]], [[kzt(150), 1]]]);

  const early = await start(bob, deal, data);
  const now = ok(await boss.get<RuleRow[]>('/motivation/rules')).find((x) => x.id === r)!;
  assert.match(now.text, /исполнители получают поровну 1% от поля «Сумма сделки», на уровне «Старший» 1,5%/);
  ok(await boss.patch(`/motivation/rules/${r}`, { def: { ...now.def, rates: { [id.senior]: 3 } } }));
  await finish(bob, early);
  await t.settle();
  const late = await close(t, bob, deal, data);
  assert.deepEqual([await amounts(early), await amounts(late)], [[[kzt(150), 1]], [[kzt(300), 2]]]);
  await off(r);
});

test('месячный предел не превышается и при одновременном закрытии', async () => {
  const r = await rule('С пределом', { how: 'fixed', rate: 400, limit: 1000 });
  const list = await Promise.all(Array.from({ length: 4 }, () => start(ann, deal, { cur: 'KZT', sum: '1' })));
  for (const x of list) await finish(ann, x);
  await Promise.all([drain(t.sql), drain(t.sql), drain(t.sql), drain(t.sql)]);
  await t.settle();
  const rows = (await Promise.all(list.map((x) => rowsOf(t, x)))).flat();
  assert.deepEqual(rows.map((x) => Number(x.amount)).sort((a, b) => b - a), [kzt(400), kzt(400), kzt(200), 0]);
  assert.deepEqual(new Set(rows.map((x) => Number(x.full_amount))), new Set([kzt(400)]));
  await off(r);
});

test('кому: поровну всем, запустившему, исполнителю шага, тимлиду; без курса комиссия ждёт, пока его добавят', async () => {
  const step = (x: string, userId: string) => ({ id: x, kind: 'task', who: { kind: 'user', userId }, action: `делает ${x}`, form: [], due: null, late: 'remind', watchers: [] }) as const;
  const team = await publish(t, 'Вдвоём', { ...DEAL, steps: [step('a', ann.id), step('b', bob.id)] as never });
  const base: Partial<CommissionDef> = { processes: [team], how: 'fixed', currency: 'KZT' };
  const rules = [await rule('Всем', { ...base, rate: 0.03, who: 'doers' }), await rule('Запустившему', { ...base, rate: 2, who: 'starter' }), await rule('Шагу', { ...base, rate: 3, who: 'step', steps: ['b'] }), await rule('Тимлиду', { ...base, rate: 4, who: 'lead' }), await rule('Формула', { ...base, how: 'formula', expr: '{data.sum} * {rate} + 1', rate: 0.5, who: 'step', steps: ['a'] })];
  const x = await start(lead, team, { cur: 'KZT', sum: '100' });
  await finish(ann, x);
  await finish(bob, x);
  await t.settle();
  const got = Object.fromEntries((await t.sql`select r.name, array_agg(c.user_id || ':' || c.amount order by c.amount, c.user_id) as list from commissions c join commission_rules r on r.id = c.rule_id where c.request_id = ${x} group by 1`).map((y) => [y.name, y.list]));
  assert.deepEqual(got.Всем.map((s: string) => Number(s.split(':')[1])), [1, 2], 'три тиына на двоих: ни одного не потеряли');
  assert.deepEqual([got.Запустившему, got.Шагу, got.Тимлиду, got.Формула], [[`${lead.id}:200`], [`${bob.id}:300`], [`${lead.id}:400`], [`${ann.id}:5100`]]);
  for (const r of rules) await off(r);

  ok(await dir.post('/finance/currencies', { code: 'TOK', name: 'Токен', digits: 2 }));
  await t.settle();
  const r = await rule('В тенге', { of: ['data.sum'], rate: 10, currency: 'KZT' });
  const y = await close(t, ann, deal, { cur: 'TOK', sum: '50' });
  const [wait] = await rowsOf(t, y);
  assert.match(wait.problem, /Нет курса TOK к KZT/);
  assert.equal(wait.accrual_id, null);
  assert.equal(ok(await boss.get<CommissionsReply>('/motivation/commissions?problem=true')).rows[0].id, wait.id);
  assert.equal((await boss.post(`/motivation/commissions/${wait.id}/retry`)).status, 409);
  ok(await dir.put('/finance/rates', { setId: rateSet, code: 'TOK', rate: '20', sure: true }));
  await t.settle();
  ok(await boss.post(`/motivation/commissions/${wait.id}/retry`));
  assert.equal(Number((await rowsOf(t, y))[0].accrued), kzt(100));
  await off(r);
});

test('проверка на прошлом месяце совпадает с начислением и ничего не записывает', async () => {
  const [x, y] = [await start(ann, deal, { cur: 'KZT', sum: '1000' }), await start(bob, deal, { cur: 'USDT', sum: '10' })];
  for (const [u, r] of [[ann, x], [bob, y]] as const) await finish(u, r);
  await t.settle();
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 15));
  await t.sql`update requests set finished_at = ${last} where id in (${x}, ${y})`;
  await t.sql`insert into rates (set_id, code, rate, at) values (${rateSet}, 'USDT', 500, ${last}::timestamptz - interval '1 day')`;
  const before = await t.sql`select (select count(*) from commissions) as c, (select count(*) from accruals) as a`;
  const def = { ...emptyCommission(), processes: [deal], of: ['data.sum'], rate: 10, lineId: id.line, rates: { [id.senior]: 20 }, limit: 150 };
  // Боб получил уровень позже: проверка берёт первый известный.
  const r = ok(await boss.post<CheckReply>('/motivation/check', { def: { ...def, limit: null } }));
  assert.deepEqual([r.month, r.requests, r.matched, r.people.map((p) => [p.user.name, p.grade, p.amounts, p.main])], [last.toISOString().slice(0, 7), 2, 2, [['Боб', 'Джун', [{ currency: 'USDT', amount: usdt(1) }], kzt(500)], ['Анна', null, [{ currency: 'KZT', amount: kzt(100) }], kzt(100)]]]);
  assert.equal(r.total, kzt(600));
  const cut = ok(await boss.post<CheckReply>('/motivation/check', { def }));
  assert.deepEqual([cut.total, cut.people.map((p) => p.cut)], [kzt(250), [true, false]]);
  assert.deepEqual(await t.sql`select (select count(*) from commissions) as c, (select count(*) from accruals) as a`, before);
  const bad = await boss.post('/motivation/check', { def: { ...def, of: ['data.size'] } });
  assert.deepEqual([bad.status, Object.keys(bad.body.error.fields)], [400, ['of']]);
});

test('чужие комиссии и ставки закрыты: сотрудник видит себя, тимлид свою команду, остальное по праву', async () => {
  const r = await rule('Закрытая', { of: ['data.sum'], rate: 7 });
  await close(t, ann, deal, { cur: 'KZT', sum: '1000' });
  await close(t, bob, deal, { cur: 'KZT', sum: '1000' });
  for (const url of [`/motivation/people/${ann.id}`, '/motivation/people?scope=team', '/motivation/people?scope=all', '/motivation/commissions', '/motivation/rules', '/motivation/lines', `/motivation/users/${ann.id}/level`, `/motivation/people/${boss.id}`])
    assert.equal((await bob.get(url)).status, 403, url);
  for (const [url, body] of [['/motivation/rules', {}], ['/motivation/check', {}], [`/motivation/rules/${r}/off`, {}], [`/motivation/users/${bob.id}/grade`, {}]] as const) assert.equal((await bob.post(url, body)).status, 403, url);
  assert.equal(ok(await bob.get<Growth>('/motivation/me')).rates?.length, 1);

  const seen = ok(await lead.get<Growth>(`/motivation/people/${ann.id}`));
  assert.deepEqual([seen.rates, seen.commissions[0].amount, seen.commissions[0].how, seen.hours], [null, kzt(70), null, null]);
  assert.equal((await lead.get(`/motivation/people/${bob.id}`)).status, 403);
  assert.equal((await lead.get('/motivation/people?scope=all')).status, 403);
  assert.deepEqual(ok(await lead.get<PeopleReply>('/motivation/people')).people.map((p) => p.name), ['Анна']);
  const all = ok(await boss.get<PeopleReply>('/motivation/people?scope=all')).people;
  assert.ok(all.find((p) => p.id === ann.id)!.commission! > 0 && all.some((p) => p.id === bob.id));
  // Название чужой заявки по праву «Мотивация» не открывается, номер и суммы видны.
  const [row] = ok(await boss.get<CommissionsReply>(`/motivation/commissions?userId=${ann.id}`)).rows;
  assert.deepEqual([row.title, plain(row.how)], [null, '7% от 1 000 ₸']);
  // Тот же источник в отчётах: каждый видит только своих.
  const config = { ...emptyReport('growth', null), period: { field: null, kind: 'all' }, groups: [{ field: 'user' }], measures: [{ id: 's', name: 'Комиссии', fn: 'sum', field: 'commission' }, { id: 'd', name: 'Сумма', fn: 'sum', field: 'sum' }] };
  const report = ok<any>(await t.admin.post('/reports', { name: 'Работа людей', config })).id;
  for (const role of ['lead', 'sales', 'grow']) ok(await t.admin.put('/grants', { roleId: await t.id('roles', role), object: 'report', objectId: report, rights: { view: true } }));
  const people = async (c: Client) => ok(await c.post<ReportResult>(`/data/reports/${report}/run`, {})).rows.map((x) => x.label).sort();
  assert.deepEqual([await people(bob), await people(lead)], [['Боб'], ['Анна', 'Тимлид']]);
  const wide = ok(await boss.post<ReportResult>(`/data/reports/${report}/run`, {}));
  assert.ok(wide.rows.some((x) => x.label === 'Анна' && x.cells[0].length > 0) && wide.rows.every((x) => !x.cells[1].length), 'комиссии видны, а суммы закрытых ему заявок нет');
  assert.equal((await boss.post(`/motivation/users/${boss.id}/grade`, { lineId: id.line, gradeId: id.junior, reason: 'Себе' })).status, 403);

  // В начислении записано, по какой ставке посчитано. Тимлид видит сумму и название правила, сам сотрудник видит расчёт.
  const accruals = { ...emptyReport('accruals', null), period: { field: null, kind: 'all' }, measures: [{ id: 's', name: 'Сумма', fn: 'sum', field: 'amount' }] };
  const paid = ok<any>(await t.admin.post('/reports', { name: 'Кому начислено', config: accruals })).id;
  for (const role of ['lead', 'sales']) ok(await t.admin.put('/grants', { roleId: await t.id('roles', role), object: 'report', objectId: paid, rights: { view: true } }));
  const titles = async (c: Client) => plain(JSON.stringify(ok(await c.post(`/data/reports/${paid}/rows`, {}))))!;
  assert.match(await titles(lead), /Анна\. Закрытая/);
  assert.doesNotMatch(await titles(lead), /Закрытая: |7%/);
  assert.match(await titles(ann), /Закрытая: 7% от 1 000 ₸/);
  await off(r);
});

test('прогноз считает по последним заявкам самого человека: учтены условия, дележ и предел', async () => {
  const eva = await t.user({ roles: ['sales'], name: 'Ева' });
  await setGrade(eva, id.junior);
  const only = { filter: { match: 'all' as const, items: [{ id: 'c', field: 'data.size', op: 'eq' as const, value: 'big' }] }, lineId: id.line, rates: { [id.senior]: 30 } };
  const list = [await rule('Процент с крупных', { ...only, of: ['data.sum'], rate: 10, limit: 5000 }), await rule('Сумма за крупную', { ...only, how: 'fixed', rate: 20 })];
  const rates = async () => ok(await eva.get<Growth>('/motivation/me')).rates!;
  const [first] = await rates();
  assert.deepEqual([first.gives, first.nextGives, first.sample, earn(first, false, 10, 100_000)], [0.1, 0.3, 0, 5000], 'заявок ещё не было: берётся сама ставка, но не больше предела');
  assert.equal(plain(first.text), 'За закрытую заявку «Быстрая сделка», если «Размер» равно «Крупная», исполнители получают поровну 10% от поля «Сумма сделки», не больше 5 000 ₸ за месяц');
  await close(t, eva, deal, { cur: 'KZT', sum: '1000', size: 'big' });
  await close(t, eva, deal, { cur: 'KZT', sum: '3000', size: 'small' });
  const now = await rates();
  assert.deepEqual(now.map((r) => [r.gives, r.nextGives, r.sample]), [[0.025, 0.075, 2], [10, 15, 2]]);
  for (const r of list) await off(r);
});

test('ставка часа меняется вместе с уровнем и видна в «Мой рост»', async () => {
  const hourly = await t.user({ roles: ['junior'], name: 'Вера' });
  await t.sql.begin(async (tx) => createRow(tx, await t.id('bases', 'staff'), { st_name: 'Вера', st_status: 'works', st_user: hourly.id }, { userId: null }));
  registerHours(async (_db, userId) => (userId === hourly.id ? { hours: 10, waiting: 2 } : { hours: 0, waiting: 0 }));
  ok(await boss.patch(`/motivation/grades/${id.junior}`, { hourRate: '1500' }));
  await setGrade(hourly, id.junior);
  const scheme = ok<any>(await dir.post('/finance/pay-schemes', { name: 'По часам', monthly: false, hourly: true, rate: '100' })).id;
  ok(await fin.post('/finance/pay-terms', { userId: hourly.id, schemeId: scheme, from: `${month}-01`, byLevel: true }));
  const { hours } = ok(await hourly.get<Growth>('/motivation/me'));
  assert.deepEqual([hours?.items.at(-1)?.price, hours?.waiting], [kzt(1500), 2]);
  assert.equal(ok(await boss.get<Growth>(`/motivation/people/${hourly.id}`)).hours, null, 'заработок по часам видит только сам человек');
  registerHours(null);
});

test('закрытая заявка, чьё событие потерялось, досчитывается сама', async () => {
  const r = await rule('Дозачёт', { how: 'fixed', rate: 5 });
  const x = await start(ann, deal, { cur: 'KZT', sum: '1' });
  await finish(ann, x);
  await t.sql`delete from outbox where kind = 'request_finished' and payload ->> 'requestId' = ${x}`;
  await t.settle();
  assert.equal((await rowsOf(t, x)).length, 0);
  await t.sql`update commission_rules set enabled_at = now() - interval '1 hour' where id = ${r}`;
  await t.sql`update requests set finished_at = now() - interval '20 minutes' where id = ${x}`;
  await countOld(t.sql);
  await countOld(t.sql);
  assert.deepEqual((await rowsOf(t, x)).map((y) => Number(y.accrued)), [kzt(5)]);
  await off(r);
});
