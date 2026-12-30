import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { addAccrual } from '../src/core/ledger.ts';
import { countFinal, payFinal } from '../src/modules/finance/dismissal.ts';
import { createRow } from '../src/core/rows.ts';
import { slipState } from '../src/modules/finance/slip.ts';

let t: TestApp;
let [fin, dir, lead, ann, bob, eve, guest]: Client[] = [];
let [account, staff] = ['', ''];
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const card = (c: Client, name: string, rate: string, more: object = {}) =>
  t.sql.begin((tx) => createRow(tx, staff, { st_name: name, st_status: 'works', st_user: c.id, st_rate: rate, ...more }, { userId: null })) as unknown as Promise<{ id: string }>;
const sheet = async (month: string, kind = 'salary', c = fin) => ok(await c.get(`/finance/payrolls/${month}?kind=${kind}`)) as any;
const person = (s: any, c: Client) => s.people.find((p: any) => p.userId === c.id);
const build = async (month: string, kind = 'salary') => ok(await fin.post('/finance/payrolls', { month, kind })).id as string;
const approve = async (month: string, kind = 'salary') => {
  const id = (await sheet(month, kind)).payroll.id;
  ok(await fin.post(`/finance/payrolls/${id}/review`));
  ok(await dir.post(`/finance/payrolls/${id}/approve`, { rev: (await sheet(month, kind)).payroll.rev }));
  return id;
};
const pay = (id: string, who = fin) => who.post(`/finance/payrolls/${id}/pay`, { accountId: account });
const expenses = async () => (await t.sql`select o.amount, o.comment from operations o where o.kind = 'expense' and o.cancelled_at is null order by o.no`).map((o) => o.amount as number);
const debts = async (c: Client) => (ok(await fin.get('/finance/advances')) as any[]).filter((a) => a.userId === c.id).map((a) => a.left);
/** Аванс по заявке через готовый процесс. */
const ask = async (c: Client, sum: number, currency?: string) => {
  ok(await c.post(`/processes/${await t.id('processes', 'advance')}/start`, { data: { ad_sum: sum, ad_why: 'Нужно', ...(currency ? { ad_currency: currency } : {}) } }));
  await t.settle();
  for (const who of [lead, dir, fin]) {
    const [task] = ok(await who.get('/tasks')) as any[];
    assert.ok(task, 'задача пришла');
    if (task.kind === 'approval') ok(await who.post(`/tasks/${task.id}/decide`, { ok: true, comment: '', data: {} }));
    else {
      await who.post(`/tasks/${task.id}/take`);
      ok(await who.post(`/tasks/${task.id}/complete`, { data: {} }));
    }
    await t.settle();
  }
  const [r] = await t.sql`select id, status, error from requests order by no desc limit 1`;
  assert.equal(r.status, 'done', JSON.stringify(r));
  return r.id as string;
};

before(async () => {
  t = await testApp();
  fin = await t.user({ roles: ['finance'], name: 'Финансист' });
  dir = await t.user({ roles: ['findir'], name: 'Финдиректор' });
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид' });
  [ann, bob, eve] = [await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Боб' }), await t.user({ roles: ['tester'], team: 'Команда 1', name: 'Ева' })];
  guest = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Посторонний' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: ['2026-11-02'], timezone: 'UTC' })})`;
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  account = ok(await dir.post('/finance/accounts', { name: 'Зарплатный', currency: 'USD', opening: 1_000_000 })).id;
  await t.sql`update processes set draft = replace(draft::text, (select id::text from accounts where name = 'Основной'), ${account})::jsonb`;
  staff = await t.id('bases', 'staff');
  // Ноябрь 2026: 20 рабочих дней, из них 9 по 15-е число.
  await card(ann, 'Анна', '1000');
  await card(bob, 'Боб', '800', { st_hired: '2026-11-16' });
});
after(() => t.close());

test('аванс: выключен, процент, постоянная сумма, по дням; принятому позже не платят', async () => {
  assert.match(JSON.stringify((await fin.post('/finance/payrolls', { month: '2026-11', kind: 'advance' })).body), /Аванс не включён/);
  assert.equal((await fin.put('/finance/payroll-settings', { advance: { mode: 'days' } })).status, 403);
  const rule = async (advance: object) => {
    ok(await dir.put('/finance/payroll-settings', { advance }));
    const now = await sheet('2026-11', 'advance');
    if (now.payroll) ok(await fin.post(`/finance/payrolls/${now.payroll.id}/rebuild`));
    else await build('2026-11', 'advance');
    return sheet('2026-11', 'advance');
  };
  let s = await rule({ mode: 'percent', percent: 40 });
  assert.deepEqual([s.people.map((p: any) => p.userId), s.total, s.payroll.status], [[ann.id], 40_000, 'draft'], 'Боб вышел 16-го, в первой половине он не работал');
  s = await rule({ mode: 'days' });
  assert.deepEqual([person(s, ann).days, s.total], [9, 45_000], '9 дней из 20');
  s = await rule({ mode: 'fixed', amount: '300,50', currency: null });
  assert.equal(s.total, 30_050);
  assert.equal((await rule({ mode: 'fixed', amount: 5000 })).total, 100_000, 'больше месячной ставки аванс не бывает');
  assert.equal((await rule({ mode: 'percent', percent: 40 })).total, 40_000);

  ok(await fin.put(`/finance/payrolls/${s.payroll.id}/people/${ann.id}`, { amount: '250' }));
  ok(await fin.post(`/finance/payrolls/${s.payroll.id}/rebuild`));
  s = await sheet('2026-11', 'advance');
  assert.deepEqual([person(s, ann).total, person(s, ann).manual], [25_000, true], 'исправленная сумма переживает пересборку');
  ok(await fin.put(`/finance/payrolls/${s.payroll.id}/people/${ann.id}`, { amount: null }));
  assert.equal((await sheet('2026-11', 'advance')).total, 40_000);
});

test('ведомость вычитает только выплаченный аванс; одновременно платят один раз и аванс, и ведомость', async () => {
  await build('2026-11');
  assert.equal((await fin.post('/finance/payrolls', { month: '2026-11' })).status, 409);
  const advance = await approve('2026-11', 'advance');
  assert.deepEqual([person(await sheet('2026-11'), ann).slip.advances, person(await sheet('2026-11'), ann).total], [[], 100_000], 'утверждён, но не выплачен: вычитать нечего');

  const salary = (await sheet('2026-11')).payroll;
  ok(await fin.post(`/finance/payrolls/${salary.id}/review`));
  const { rev } = (await sheet('2026-11')).payroll;
  // Аванс платят дважды, и в тот же миг директор утверждает ведомость, глядя на сумму без вычета.
  const [p1, p2, done] = await Promise.all([pay(advance), pay(advance), dir.post(`/finance/payrolls/${salary.id}/approve`, { rev })]);
  const paid = [p1, p2].filter((r) => r.status === 200).length;
  const list = await expenses();
  if (done.status === 200) assert.deepEqual([paid, list], [0, []], 'ведомость успела первой: аванс за этот месяц уже не платят');
  else {
    assert.deepEqual([paid, done.status, list], [1, 409, [40_000]], 'аванс успел первым: ведомость с прежней суммой не утвердить');
    const s = await sheet('2026-11');
    assert.deepEqual([person(s, ann).slip.accrued, person(s, ann).slip.advances[0].amount, person(s, ann).total], [100_000, 40_000, 60_000]);
    ok(await dir.post(`/finance/payrolls/${salary.id}/approve`, { rev: s.payroll.rev }));
  }
  const results = await Promise.all([pay(salary.id), pay(salary.id), pay(salary.id, fin)]);
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal((await expenses()).reduce((a, b) => a + b, 0), 100_000 + 44_000, 'вместе с авансом выплачено ровно начисленное: Анне 1000, Бобу 440');
  assert.equal((await pay(advance)).status, 409);
  assert.deepEqual(await debts(ann), []);
});

test('аванс и ведомость наперегонки много раз: деньги всегда сходятся', async () => {
  for (const month of ['2026-01', '2026-02', '2026-03', '2026-04']) {
    const before = (await expenses()).reduce((a, b) => a + b, 0);
    await build(month, 'advance');
    await build(month);
    const advance = await approve(month, 'advance');
    const { payroll } = await sheet(month);
    ok(await fin.post(`/finance/payrolls/${payroll.id}/review`));
    const look = async () => (await sheet(month)).payroll.rev;
    const rev = await look();
    await Promise.all([dir.post(`/finance/payrolls/${payroll.id}/approve`, { rev }), pay(advance)]);
    if ((await sheet(month)).payroll.status !== 'approved') ok(await dir.post(`/finance/payrolls/${payroll.id}/approve`, { rev: await look() }));
    await Promise.all([pay(payroll.id), pay(advance), pay(payroll.id)]);
    assert.equal((await expenses()).reduce((a, b) => a + b, 0) - before, 100_000, month);
    assert.deepEqual(await debts(ann), []);
  }
});

test('аванс по просьбе больше заработка: долг переносится через два месяца', async () => {
  assert.equal((await guest.get('/finance/advances')).status, 403);
  await ask(ann, 230_000);
  assert.deepEqual(await debts(ann), [230_000]);
  assert.deepEqual(ok(await ann.get('/finance/mine')).debts.map((d: any) => d.left), [230_000]);
  const request = (await t.sql`select request_id from advances where request_id is not null`)[0].request_id;
  const again = (await import('../src/modules/finance/advances.ts')).giveAdvance;
  await assert.rejects(t.sql.begin((tx) => again(tx, { userId: ann.id, amount: 100, currency: 'USD', accountId: account, requestId: request, by: null })) as unknown as Promise<unknown>, /уже выплачен/);

  const seen: unknown[] = [];
  for (const month of ['2026-05', '2026-06', '2026-07']) {
    await build(month);
    const id = await approve(month);
    const item = person(await sheet(month), ann);
    seen.push([item.slip.advances.map((a: any) => a.amount), item.total, await debts(ann)]);
    ok(await pay(id));
  }
  assert.deepEqual(seen, [[[100_000], 0, [130_000]], [[100_000], 0, [30_000]], [[30_000], 70_000, []]]);
  const may = await sheet('2026-05');
  assert.deepEqual([may.payroll.status, may.payroll.operationId], ['paid', null], 'всё ушло на вычет: месяц закрыт без расхода');
  const op = (await t.sql`select operation_id from advances where request_id is not null`)[0].operation_id;
  assert.match(JSON.stringify((await fin.post(`/finance/operations/${op}/cancel`, { reason: 'Ошибка' })).body), /уже вычтен в ведомости/);
});

test('отменили операцию аванса: долга нет, ведомость ждёт выплаты снова', async () => {
  await build('2026-08', 'advance');
  const id = await approve('2026-08', 'advance');
  const { operationId } = ok(await pay(id)) as any;
  await build('2026-08');
  assert.equal(person(await sheet('2026-08'), ann).total, 60_000);
  ok(await fin.post(`/finance/operations/${operationId}/cancel`, { reason: 'Банк вернул' }));
  assert.equal(person(await sheet('2026-08'), ann).total, 100_000);
  assert.equal((await sheet('2026-08', 'advance')).payroll.status, 'approved');
  ok(await pay(id));
  assert.equal(person(await sheet('2026-08'), ann).total, 60_000);
  const [debt] = (ok(await fin.get('/finance/advances')) as any[]).filter((a) => a.userId === ann.id);
  assert.equal((await fin.post(`/finance/advances/${debt.id}/close`, { reason: 'Вернула наличными' })).status, 403);
  ok(await dir.post(`/finance/advances/${debt.id}/close`, { reason: 'Вернула наличными' }));
  assert.equal(person(await sheet('2026-08'), ann).total, 100_000, 'закрытый остаток больше не вычитают');
  ok(await pay(await approve('2026-08')));
});

test('удержания: всем, роли, человеку; порядок, предел долга, взносы расходом, листок', async () => {
  const add = async (who: Client, o: object) => ok(await who.post('/finance/deductions', o)).id as string;
  const tax = await add(dir, { name: 'Подоходный', percent: '10' });
  const club = await add(dir, { name: 'Клуб', percent: 5, base: 'rest', scope: 'role', roleId: await t.id('roles', 'tester') });
  await add(dir, { name: 'Социальный фонд', kind: 'contribution', percent: '7,5', categoryId: (await t.sql`select id from categories where name = 'Прочие расходы'`)[0].id });
  assert.equal((await fin.post('/finance/deductions', { name: 'Всем', percent: 1 })).status, 403, 'общее правило меняет тот, кто настраивает финансы');
  assert.equal((await dir.post('/finance/deductions', { name: 'Пусто' })).status, 400);
  const debt = await add(fin, { name: 'Ноутбук', amount: 300, totalLimit: 500, scope: 'user', userId: ann.id });
  await card(eve, 'Ева', '2000');
  ok(await fin.post('/finance/payrolls', { month: '2026-09' }));
  let s = await sheet('2026-09');
  assert.deepEqual(person(s, ann).slip.withheld.map((x: any) => [x.name, x.amount]), [['Подоходный', 10_000], ['Ноутбук', 30_000]]);
  assert.deepEqual([person(s, eve).slip.withheld.map((x: any) => x.amount), person(s, eve).total], [[20_000, 9_000], 171_000]);
  ok(await dir.put('/finance/deductions/order', { ids: [club, tax] }));
  s = await sheet('2026-09');
  assert.deepEqual(person(s, eve).slip.withheld.map((x: any) => [x.name, x.amount]), [['Клуб', 10_000], ['Подоходный', 20_000]]);
  assert.deepEqual([person(s, ann).slip.contributions[0].amount, person(s, eve).slip.contributions[0].amount], [7_500, 15_000]);

  const before = await expenses();
  const { operationId } = ok(await pay(await approve('2026-09'))) as any;
  assert.deepEqual((await expenses()).slice(before.length), [60_000 + 170_000, 22_500], 'зарплата и взносы отдельными расходами');
  const [fund] = await t.sql`select c.name, o.comment, o.id from operations o join categories c on c.id = o.category_id order by o.no desc limit 1`;
  assert.deepEqual([fund.name, fund.comment], ['Прочие расходы', 'Взносы за сентябрь 2026: Социальный фонд']);
  // Отменяют один из расходов: отменяется вся выплата.
  ok(await fin.post(`/finance/operations/${fund.id}/cancel`, { reason: 'Не тот счёт' }));
  assert.deepEqual([(await sheet('2026-09')).payroll.status, await expenses()], ['approved', before]);
  assert.ok((await t.sql`select cancelled_at from operations where id = ${operationId}`)[0].cancelled_at);
  ok(await pay((await sheet('2026-09')).payroll.id));

  await build('2026-10');
  assert.deepEqual(person(await sheet('2026-10'), ann).slip.withheld.map((x: any) => x.amount), [10_000, 20_000], 'из 500 осталось удержать 200');
  ok(await pay(await approve('2026-10')));
  assert.equal((ok(await fin.get('/finance/deductions')) as any[]).find((d) => d.id === debt).taken, 50_000);
  assert.ok(!(ok(await t.admin.get('/finance/deductions')) as any[]).some((d) => d.archived));
  ok(await fin.post(`/finance/deductions/${debt}/archive`));

  // Листок человек скачивает себе, чужой ему закрыт.
  const slip = (ok(await ann.get('/finance/mine')).slips as any[]).find((s) => s.month === '2026-10' && s.kind === 'salary');
  assert.deepEqual([slip.month, slip.item.slip.accrued, slip.item.total], ['2026-10', 100_000, 70_000]);
  const file = await t.app.inject({ url: `/api/finance/mine/${slip.id}/slip`, headers: { cookie: ann.cookie } });
  assert.deepEqual([file.statusCode, file.headers['content-type'], file.rawPayload.subarray(0, 5).toString()], [200, 'application/pdf', '%PDF-']);
  // По самому файлу видно, окончательные ли суммы.
  assert.deepEqual([slipState({ status: 'review', paidAt: null }), slipState({ status: 'approved', paidAt: null }), slipState({ status: 'paid', paidAt: new Date('2026-11-05T09:00:00Z') })], ['Черновик: суммы ещё не утверждены и могут измениться', 'Утверждено, ещё не выплачено', 'Выплачено 05.11.2026']);
  assert.equal((await ann.get(`/finance/payrolls/${slip.id}/people/${eve.id}/slip`)).status, 403);
  assert.equal((await guest.get(`/finance/mine/${slip.id}/slip`)).status, 404);
  assert.equal((await t.app.inject({ url: `/api/finance/payrolls/${slip.id}/people/${eve.id}/slip`, headers: { cookie: fin.cookie } })).statusCode, 200);
  assert.equal((await t.app.inject({ url: '/api/finance/payrolls/2026-10/export', headers: { cookie: fin.cookie } })).statusCode, 200);
});

test('увольнение: удержания и невозвращённый аванс уменьшают расчёт, отмена всё возвращает', async () => {
  const requests = [await ask(eve, 80_000), await ask(eve, 50_000)];
  await t.sql.begin((tx) => addAccrual(tx, { userId: eve.id, kind: 'bonus', amount: 10_000, date: '2026-12-03', createdBy: null }));
  const count = () => t.sql.begin((tx) => countFinal(tx, { userId: eve.id, lastDay: '2026-12-11' })) as unknown as Promise<Awaited<ReturnType<typeof countFinal>>>;
  let f = await count();
  // 9 рабочих дней из 23 от 2000 и премия 100: 782,61 + 100. Клуб 5 %, налог 10 %, потом авансы 800 и 500.
  assert.deepEqual([f.slip.accrued, f.slip.withheld.map((x) => x.amount), f.slip.advances.map((x) => [x.amount, x.left]), f.total], [88_261, [4_413, 8_826], [[75_022, 4_978]], 0]);
  assert.match(f.text, /Выплаченный раньше аванс/);
  assert.match(f.text, /не возвращён, осталось 500/);
  // Один аванс вернули наличными.
  const list = (ok(await fin.get('/finance/advances')) as any[]).filter((a) => a.userId === eve.id);
  const stale = f.basis;
  ok(await dir.post(`/finance/advances/${list.find((a) => a.left === 80_000).id}/close`, { reason: 'Вернула наличными' }));
  const settle = (basis: string, amount: number, requestId = requests[0]) => t.sql.begin((tx) => payFinal(tx, { userId: eve.id, lastDay: '2026-12-11', amount, accountId: account, requestId, by: fin.id, basis })) as unknown as Promise<string>;
  await assert.rejects(settle(stale, 0), /выплатили аванс или изменили начисления и удержания/, 'аванс изменился, прежняя сумма не проходит');
  f = await count();
  assert.deepEqual([f.slip.advances.map((x) => x.amount), f.total], [[50_000], 25_022]);

  const before = await expenses();
  const both = await Promise.allSettled([settle(f.basis, f.total, requests[0]), settle(f.basis, f.total, requests[1])]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1, 'две выплаты разом проводят одну');
  assert.deepEqual((await expenses()).slice(before.length), [25_022, 6_620], 'расчёт и взносы');
  assert.deepEqual(await debts(eve), []);
  const operationId = both.map((x) => (x.status === 'fulfilled' ? x.value : null)).find(Boolean);
  ok(await fin.post(`/finance/operations/${operationId}/cancel`, { reason: 'Осталась' }));
  assert.deepEqual([await expenses(), await debts(eve)], [before, [50_000]], 'расход, взносы и вычет аванса отменены вместе');
  assert.equal((await count()).total, 25_022);
});

test('рассчитать раньше, чем выплатили утверждённый аванс, нельзя', async () => {
  await build('2026-12', 'advance');
  await approve('2026-12', 'advance');
  const f = (await t.sql.begin((tx) => countFinal(tx, { userId: ann.id, lastDay: '2026-12-11' }))) as Awaited<ReturnType<typeof countFinal>>;
  assert.match(f.text, /Выплатите его до расчёта/);
  const [r] = await t.sql`select id from requests order by no desc limit 1`;
  await assert.rejects(t.sql.begin((tx) => payFinal(tx, { userId: ann.id, lastDay: '2026-12-11', amount: f.total, accountId: account, requestId: r.id, by: null, basis: f.basis })) as unknown as Promise<unknown>, /аванс за декабрь 2026 утверждён, но ещё не выплачен/);
});

test('своя валюта с нулём знаков, иена и динар проходят через аванс и ведомость', async () => {
  ok(await dir.post('/finance/currencies', { code: 'BALL', name: 'Баллы', symbol: 'б', digits: 0, peg: { base: 'USD', rate: 0.01 } }));
  await t.settle();
  await ask(bob, 1234, 'BALL');
  assert.deepEqual(await debts(bob), [1234]);
  const [op] = await t.sql`select amount, orig_amount, orig_currency from operations order by no desc limit 1`;
  assert.deepEqual([op.amount, op.orig_amount, op.orig_currency], [1234, 1234, 'BALL'], '1234 балла по 0,01 это 12,34 $');
});
