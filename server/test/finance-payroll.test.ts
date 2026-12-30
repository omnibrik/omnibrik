import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { addAccrual } from '../src/core/ledger.ts';
import { ratesChanged } from '../src/core/rates.ts';
import { createRow } from '../src/core/rows.ts';

let t: TestApp;
let [fin, fin2, dir, lead, lead2, ann, bob, eve]: Client[] = [];
let [account, staff] = ['', ''];
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const card = (c: Client, name: string, rate: string, more: object = {}) =>
  t.sql.begin((tx) => createRow(tx, staff, { st_name: name, st_status: 'works', st_user: c.id, st_rate: rate, ...more }, { userId: null })) as unknown as Promise<{ id: string }>;
const setRate = async (code: string, rate: number) => {
  await t.sql.begin(async (tx) => {
    await tx`insert into rates (set_id, code, rate, at) select id, ${code}, ${rate}, clock_timestamp() from rate_sets where key = 'main'`;
    await ratesChanged(tx);
  });
  await t.settle();
};
const accrue = (userId: string, o: object) => t.sql.begin((tx) => addAccrual(tx, { userId, kind: 'task', amount: 1000, date: '2026-11-15', createdBy: null, ...o })) as unknown as Promise<string>;
const sheet = async (c: Client, month: string) => ok(await c.get(`/finance/payrolls/${month}`));
const person = (s: any, c: Client) => s.people.find((p: any) => p.userId === c.id);

before(async () => {
  t = await testApp();
  fin = await t.user({ roles: ['finance'], name: 'Финансист' });
  fin2 = await t.user({ roles: ['finance'], name: 'Второй финансист' });
  dir = await t.user({ roles: ['findir'], name: 'Финдиректор' });
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид' });
  lead2 = await t.user({ roles: ['lead'], team: 'Команда 2', name: 'Чужой тимлид' });
  ann = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  bob = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Боб' });
  eve = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Ева' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  await t.sql`update teams set lead_id = ${lead2.id} where name = 'Команда 2'`;
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: ['2026-11-02'], timezone: 'UTC' })})`;
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  account = ok(await dir.post('/finance/accounts', { name: 'Зарплатный', currency: 'USD', opening: 100_000 })).id;
  staff = await t.id('bases', 'staff');
  // Ноябрь 2026: 21 будний день, один из них праздник, остаётся 20.
  await card(ann, 'Анна', '1000');
  await card(bob, 'Боб', '800', { st_hired: '2026-11-16' });
});
after(() => t.close());

test('неполный месяц, премии тимлида, чужое не видно', async () => {
  await accrue(ann.id, { amount: 5000 });
  ok(await lead.post('/finance/accruals', { userId: ann.id, kind: 'bonus', amount: '50', month: '2026-11', comment: 'За скорость' }));
  assert.equal((await lead.post('/finance/accruals', { userId: bob.id, kind: 'bonus', amount: 1, month: '2026-11', comment: 'Чужому' })).status, 403);
  assert.equal((await lead.post('/finance/accruals', { userId: lead.id, kind: 'bonus', amount: 1, month: '2026-11', comment: 'Себе' })).status, 403);
  assert.equal((await lead.post('/finance/payrolls', { month: '2026-11' })).status, 403);
  ok(await fin.post('/finance/payrolls', { month: '2026-11' }));
  assert.equal((await fin2.post('/finance/payrolls', { month: '2026-11' })).status, 409, 'на месяц одна ведомость');

  const s = await sheet(fin, '2026-11');
  const [a, b] = [person(s, ann), person(s, bob)];
  assert.deepEqual([a.base, a.total], [100_000, 110_000]);
  assert.deepEqual([b.days, b.daysTotal, b.base], [11, 20, 44_000], 'приняли 16 ноября');
  assert.equal(s.total, 154_000);

  // Штраф в открытой ведомости попадает в неё сразу.
  ok(await lead2.post('/finance/accruals', { userId: bob.id, kind: 'penalty', amount: 40, month: '2026-11', comment: 'Опоздание' }));
  assert.equal(person(await sheet(fin, '2026-11'), bob).total, 40_000);

  const seen = await sheet(lead, '2026-11');
  assert.deepEqual(seen.people.map((p: any) => p.userId), [ann.id], 'тимлид видит только свою команду');
  assert.deepEqual([seen.total, seen.people[0].total, seen.people[0].base, seen.people[0].baseFull], [null, null, null, null]);
  assert.deepEqual(seen.people[0].lines.map((l: any) => l.kind), ['task', 'bonus']);
  assert.ok(!JSON.stringify(seen).includes('100000'), 'ставки нет нигде в ответе');
  assert.equal((await lead.get(`/finance/payrolls/${s.payroll.id}/people/${bob.id}`)).status, 403);
  assert.equal((await lead.get('/finance/payrolls/2026-11/export')).status, 403);
  for (const url of ['/finance/payrolls', '/finance/payrolls/2026-11', `/finance/payrolls/${s.payroll.id}/people/${bob.id}`, `/finance/payrolls/${s.payroll.id}/people/${ann.id}`]) assert.equal((await ann.get(url)).status, 403, url);
  const mine = ok(await ann.get('/finance/mine'));
  assert.deepEqual([mine.slips.length, mine.open.map((x: any) => x.amount)], [0, [5000, 5000]], 'до утверждения видны только сами начисления');
});

test('утверждает не тот, кто собирал; двойная выплата проводит один расход', async () => {
  await t.sql`insert into user_roles (user_id, role_id) select ${fin2.id}, id from roles where key = 'findir'`;
  const { id } = (await sheet(fin, '2026-11')).payroll;
  ok(await fin2.post(`/finance/payrolls/${id}/rebuild`));
  ok(await fin.post(`/finance/payrolls/${id}/review`));
  let s = await sheet(fin2, '2026-11');
  assert.equal(s.can.approve, false);
  assert.equal((await fin2.post(`/finance/payrolls/${id}/approve`, { rev: s.payroll.rev })).status, 403, 'пересобирал, значит не утверждает');
  assert.equal((await fin.post(`/finance/payrolls/${id}/approve`, { rev: s.payroll.rev })).status, 403);
  assert.equal((await fin.post(`/finance/payrolls/${id}/pay`, { accountId: account })).status, 409, 'без утверждения не выплатить');
  s = await sheet(dir, '2026-11');
  ok(await lead.post('/finance/accruals', { userId: ann.id, kind: 'bonus', amount: 10, month: '2026-11', comment: 'Ещё' }));
  assert.equal((await dir.post(`/finance/payrolls/${id}/approve`, { rev: s.payroll.rev })).status, 409, 'сумма изменилась, пока смотрели');
  ok(await dir.post(`/finance/payrolls/${id}/approve`, { rev: (await sheet(dir, '2026-11')).payroll.rev }));
  assert.equal((await lead.post('/finance/accruals', { userId: ann.id, kind: 'bonus', amount: 10, month: '2026-11', comment: 'Поздно' })).status, 409);
  assert.equal((await fin.post(`/finance/payrolls/${id}/rebuild`)).status, 409);

  const paid = await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? fin : fin2).post(`/finance/payrolls/${id}/pay`, { accountId: account })));
  assert.deepEqual(paid.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409]);
  const ops = await t.sql`select o.id, o.amount from operations o join categories c on c.id = o.category_id where c.key = 'salary'`;
  assert.deepEqual(ops.map((o) => o.amount), [151_000]);
  const slip = ok(await ann.get('/finance/mine')).slips[0];
  assert.deepEqual([slip.status, slip.item.total, slip.item.base], ['paid', 111_000, 100_000]);
  assert.equal((await ann.get(`/finance/payrolls/${id}/people/${ann.id}`)).status, 200);
  assert.equal((await ann.get(`/finance/payrolls/${id}/people/${bob.id}`)).status, 403);

  // Систему могли начать с пустого места, без статьи с ключом salary: найдётся статья с тем же названием.
  await t.sql`update categories set key = null where key = 'salary'`;
  // Отменили расход: ведомость снова ждёт выплаты, и выплатить её можно ещё один раз.
  ok(await fin.post(`/finance/operations/${ops[0].id}/cancel`, { reason: 'Не тот счёт' }));
  assert.equal((await sheet(fin, '2026-11')).payroll.status, 'approved');
  ok(await fin.post(`/finance/payrolls/${id}/pay`, { accountId: account }));
  assert.equal((await t.sql`select count(*) as n from categories where lower(name) = 'зарплата'`)[0].n, 1);
});

test('начисление входит только в одну ведомость, опоздавшее идёт в следующую', async () => {
  const late = await accrue(bob.id, { amount: 700, date: '2026-11-20' });
  ok(await fin.post('/finance/payrolls', { month: '2026-12' }));
  const { payroll } = await sheet(fin, '2026-12');
  const all = await t.sql`select a.id, p.month from accruals a join payrolls p on p.id = a.payroll_id`;
  assert.equal(all.filter((a) => a.month === '2026-12-01').map((a) => a.id).join(), late, 'ноябрьские начисления второй раз не взяты');
  await Promise.all([fin.post(`/finance/payrolls/${payroll.id}/rebuild`), fin2.post(`/finance/payrolls/${payroll.id}/rebuild`)]);
  const s = await sheet(fin, '2026-12');
  assert.deepEqual([person(s, bob).total, person(s, bob).days === person(s, bob).daysTotal], [80_700, true]);
});

test('ведомость в трёх валютах не меняется, когда курс вырос', async () => {
  await card(eve, 'Ева', '500000', { st_currency: 'KZT' });
  await accrue(eve.id, { amount: 20_000_000, currency: 'USDT', date: '2026-12-05' });
  await accrue(eve.id, { amount: 1000, currency: 'EUR', kind: 'bonus', date: '2026-12-06' });
  await setRate('KZT', 0.002);
  await setRate('USDT', 1);
  let s = await sheet(fin, '2026-12');
  ok(await fin.post(`/finance/payrolls/${s.payroll.id}/rebuild`));
  s = await sheet(fin, '2026-12');
  assert.deepEqual([person(s, eve).total, s.total, s.gaps], [null, null, ['EUR к KZT']], 'нет курса: не ноль, а пусто с причиной');
  ok(await fin.post(`/finance/payrolls/${s.payroll.id}/review`));
  assert.match((await dir.post(`/finance/payrolls/${s.payroll.id}/approve`, { rev: (await sheet(dir, '2026-12')).payroll.rev })).body.error.message, /EUR к KZT/);
  await setRate('EUR', 1.1);
  s = await sheet(dir, '2026-12');
  // 500 000 ₸ + 20 USDT по 500 + 10 € по 550.
  assert.equal(person(s, eve).total, 51_550_000);
  ok(await dir.post(`/finance/payrolls/${s.payroll.id}/approve`, { rev: s.payroll.rev }));
  const before = await sheet(fin, '2026-12');
  await setRate('KZT', 0.004);
  await setRate('EUR', 2);
  const after = await sheet(fin, '2026-12');
  assert.deepEqual([after.people, after.total], [before.people, before.total]);
  assert.deepEqual([person(after, eve).total, person(after, eve).main, after.payroll.rates.prices], [51_550_000, 103_100, { KZT: 0.002, USDT: 1, EUR: 1.1 }]);
  ok(await fin.post(`/finance/payrolls/${s.payroll.id}/pay`, { accountId: account }));
  const [op] = await t.sql`select amount from operations where cancelled_at is null order by no desc limit 1`;
  assert.equal(op.amount, after.total, 'расход равен утверждённой сумме');
});

test('готовый процесс «Выплата зарплат» проходит до конца', async () => {
  const processId = await t.id('processes', 'payroll');
  assert.ok((await t.sql`select published from processes where id = ${processId}`)[0].published, 'процесс опубликовался, когда появились действия');
  const hr = await t.user({ roles: ['hr'], name: 'HR' });
  // Прежние ведомости уносим в прошлое: процесс собирает прошлый месяц, какой бы сегодня ни был.
  await t.sql`update payrolls set month = (month - interval '6 years')::date`;
  await t.sql`update accruals set date = (date - interval '6 years')::date`;
  ok(await fin.post(`/processes/${processId}/start`, { data: {} }));
  await t.settle();
  const finish = async (who: Client, data: object = {}) => {
    const tasks = ok(await who.get('/tasks'));
    assert.ok(tasks.length, 'задача пришла');
    const task = tasks[0];
    if (task.kind === 'approval') ok(await who.post(`/tasks/${task.id}/decide`, { ok: true, comment: '', data }));
    else {
      await who.post(`/tasks/${task.id}/take`);
      ok(await who.post(`/tasks/${task.id}/complete`, { data }));
    }
    await t.settle();
  };
  const month = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  assert.equal((await sheet(fin, month)).payroll.status, 'review');
  // Проверяют все тимлиды по очереди, каждый свою команду.
  for (let i = 0; i < 2; i++) await finish(ok(await lead.get('/tasks')).length ? lead : lead2);
  await finish(hr);
  const cashier = ok(await fin.get('/tasks')).length ? fin : fin2;
  await finish(cashier, { pr_total: (await sheet(fin, month)).total });
  await finish(ok(await dir.get('/tasks')).length ? dir : fin2);
  const [r] = await t.sql`select status, error, state from requests order by no desc limit 1`;
  const approved = (await sheet(fin, month)).payroll;
  assert.equal(approved.status, 'approved', JSON.stringify([r, approved]));
  await finish(ok(await fin.get('/tasks')).length ? fin : fin2);
  assert.equal((await sheet(fin, month)).payroll.status, 'paid');
  assert.equal((await t.sql`select status from requests order by no desc limit 1`)[0].status, 'done');
});
