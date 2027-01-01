// Правила о деньгах: при обычном ответе всё как раньше, другой ответ действительно действует, поменять его может не каждый.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import type { CommissionDef } from '@crm/shared/motivation';
import { createRow } from '../src/core/rows.ts';
import { giveAdvance } from '../src/modules/finance/advances.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { close, DEAL, ok, publish, rowsOf } from './motivation-kit.ts';

let t: TestApp;
let [fin, dir, ann, bob]: Client[] = [];
let [account, staff, deal] = ['', '', ''];
const choose = async (id: string, value: unknown) => ok(await t.admin.put(`/choices/${id}`, { value }));
const NOW = ourToday().slice(0, 7);
const back = (n: number): string => { const d = new Date(`${NOW}-15T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 7); };
const [LAST, OLD] = [back(1), back(2)];
const sheet = async (month: string, c = fin) => ok(await c.get(`/finance/payrolls/${month}`)) as any;
const person = (s: any, c: Client) => s.people.find((p: any) => p.userId === c.id);
const review = async (month: string) => {
  const id = ok(await fin.post('/finance/payrolls', { month })).id as string;
  ok(await fin.post(`/finance/payrolls/${id}/review`));
  return id;
};
const approve = async (id: string, month: string) => dir.post(`/finance/payrolls/${id}/approve`, { rev: (await sheet(month)).payroll.rev });
const give = (c: Client, userId: string, kind: string, amount: number, month: string) => c.post('/finance/accruals', { userId, kind, amount, month, comment: 'Проверка' });
const count = async (table: string, id: string) => Number((await t.sql`select count(*) as n from ${t.sql(table)} where payroll_id = ${id}`)[0].n);

before(async () => {
  t = await testApp();
  [fin, dir] = [await t.user({ roles: ['finance'], name: 'Финансист' }), await t.user({ roles: ['findir'], name: 'Финдиректор' })];
  [ann, bob] = [await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Боб' })];
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  account = ok(await dir.post('/finance/accounts', { name: 'Зарплатный', currency: 'USD', opening: 1_000_000 })).id;
  staff = await t.id('bases', 'staff');
  for (const [c, name] of [[ann, 'Анна'], [bob, 'Боб']] as const) await t.sql.begin((tx) => createRow(tx, staff, { st_name: name, st_status: 'works', st_user: c.id, st_rate: '1000' }, { userId: null }));
  deal = await publish(t, 'Сделка', DEAL);
});
after(() => t?.close());

test('утверждённую ведомость возвращает тот, кому разрешила компания: удержания, авансы и курсы снимаются, второй раз ничего не вычитается', async () => {
  const [{ id: requestId }] = await t.sql`insert into requests (process_id, version, title, status, starter_id) values (${deal}, 1, 'Аванс', 'done', ${ann.id}) returning id`;
  await t.sql.begin((tx) => giveAdvance(tx, { userId: ann.id, amount: 10_000, currency: 'USD', accountId: account, requestId, by: fin.id }));
  await t.sql`update advances set date = ${`${OLD}-10`}`;
  ok(await fin.post('/finance/deductions', { name: 'Профсоюз', kind: 'withhold', percent: 10, amount: null, currency: null, base: 'accrued', monthLimit: null, totalLimit: null, scope: 'user', userId: ann.id, roleId: null, companyId: null, categoryId: null, from: null, to: null }));

  const id = await review(OLD);
  ok(await approve(id, OLD));
  assert.deepEqual([person(await sheet(OLD), ann).total, await count('advance_returns', id), await count('withholdings', id)], [80_000, 1, 1]);
  assert.equal(ok(await ann.get('/finance/mine')).slips.length, 1);

  const send = (c: Client) => c.post(`/finance/payrolls/${id}/back`, { comment: 'Забыли премию' });
  assert.deepEqual([(await sheet(OLD, dir)).can.back, (await send(dir)).status], [false, 403]);
  assert.match((await t.admin.post(`/finance/payrolls/${id}/back`, { comment: 'Пробую' })).body.error.message, /«Настройках», «Правила»/, 'тому, кто может поменять правило, отказ говорит где');
  assert.equal((await dir.put('/choices/payrollReturn', { value: 'approve' })).status, 403, 'правило меняет только администратор');

  await choose('payrollReturn', 'approve');
  assert.deepEqual([(await send(fin)).status, (await sheet(OLD, fin)).can.back, (await sheet(OLD, dir)).can.back], [403, false, true]);
  ok(await send(dir));
  const open = await sheet(OLD);
  assert.deepEqual([open.payroll.status, open.payroll.approvedBy, open.payroll.rates, await count('advance_returns', id), await count('withholdings', id)], ['draft', null, null, 0, 0]);
  assert.equal(ok(await ann.get('/finance/mine')).slips.length, 0, 'пока не утвердили снова, листка нет');

  ok(await give(fin, ann.id, 'bonus', 100, OLD));
  ok(await fin.post(`/finance/payrolls/${id}/review`));
  ok(await approve(id, OLD));
  assert.deepEqual([person(await sheet(OLD), ann).total, await count('advance_returns', id), await count('withholdings', id)], [89_000, 1, 1], '1100 минус 10 % и минус аванс 100');

  await choose('payrollReturn', 'both');
  ok(await send(fin));
  ok(await fin.post(`/finance/payrolls/${id}/review`));
  ok(await approve(id, OLD));
  const [one, two] = await Promise.all([fin.post(`/finance/payrolls/${id}/pay`, { accountId: account }), send(dir)]);
  assert.deepEqual([one.status, two.status].sort(), [200, 409], 'выплата и возврат одновременно: проходит что-то одно');
  if (one.status !== 200) {
    ok(await fin.post(`/finance/payrolls/${id}/review`));
    ok(await approve(id, OLD));
    ok(await fin.post(`/finance/payrolls/${id}/pay`, { accountId: account }));
  }
  assert.equal((await send(dir)).status, 409, 'выплаченную не вернуть');
});

test('штрафы больше заработка: не утверждать, перенести остаток или простить', async () => {
  ok(await give(fin, bob.id, 'penalty', 1300, LAST));
  const id = await review(LAST);
  const stop = await approve(id, LAST);
  assert.equal(stop.status, 400);
  assert.match(stop.body.error.message, /Штрафы больше заработка: Боб/);

  await choose('payrollReturn', 'approve');
  await choose('payMinus', 'next');
  ok(await approve(id, LAST));
  assert.equal(person(await sheet(LAST), bob).total, 0);
  const moved = () => t.sql`select amount, date, payroll_id from accruals where from_payroll = ${id}`;
  assert.deepEqual((await moved()).map((a) => [a.amount, a.date]), [[-30_000, `${NOW}-01`]]);

  // Остаток попал в следующую открытую ведомость. Вернули прежнюю, и он из неё исчез.
  const next = ok(await fin.post('/finance/payrolls', { month: NOW })).id as string;
  const now = async () => person(await sheet(NOW), bob).lines.find((l: any) => l.kind === 'penalty')?.amount ?? 0;
  assert.equal(await now(), -30_000);
  ok(await dir.post(`/finance/payrolls/${id}/back`, { comment: 'Проверим' }));
  assert.deepEqual([(await moved()).length, await now()], [0, 0]);

  // Утвердили обе: возврат первой оставил бы вычет без основания.
  ok(await fin.post(`/finance/payrolls/${id}/review`));
  ok(await approve(id, LAST));
  assert.equal(await now(), -30_000, 'в открытую ведомость остаток приходит сразу');
  ok(await fin.post(`/finance/payrolls/${next}/review`));
  ok(await approve(next, NOW));
  const no = await dir.post(`/finance/payrolls/${id}/back`, { comment: 'Поздно' });
  assert.deepEqual([no.status, /Сначала верните её/.test(no.body.error.message)], [409, true]);
  ok(await dir.post(`/finance/payrolls/${next}/back`, { comment: 'Сначала эту' }));
  ok(await dir.post(`/finance/payrolls/${id}/back`, { comment: 'Теперь можно' }));

  await choose('payMinus', 'forgive');
  ok(await fin.post(`/finance/payrolls/${id}/review`));
  ok(await approve(id, LAST));
  const item = person(await sheet(LAST), bob);
  assert.deepEqual([item.total, item.slip.over, (await moved()).length], [0, { amount: 30_000, next: false }, 0]);
  ok(await fin.post(`/finance/payrolls/${id}/pay`, { accountId: account }));
});

test('премия задним числом, курс руками и резкий скачок', async () => {
  const far = back(5);
  assert.equal((await give(fin, ann.id, 'bonus', 5, far)).status, 200);
  await choose('bonusMonths', 'last');
  assert.deepEqual([(await give(fin, ann.id, 'bonus', 5, far)).status, (await give(fin, ann.id, 'bonus', 5, NOW)).status, (await sheet(far)).can.add], [403, 200, false]);
  await choose('bonusMonths', 'now');
  assert.equal((await give(fin, ann.id, 'bonus', 5, back(1))).status, 403);
  await choose('bonusMonths', 'open');

  const rates = ok(await dir.get('/finance/rates?all=1')) as any;
  const setId = rates.sets.find((s: any) => s.key === 'main').id;
  const put = async (c: Client, rate: number) => { const r = await c.put('/finance/rates', { setId, code: 'EUR', rate }); await t.settle(); return r; };
  assert.deepEqual([(await put(dir, 1)).status, (await put(fin, 1.1)).status, (await put(dir, 5)).body.error?.code], [200, 403, 'jump']);
  await choose('rateHand', 'operate');
  await choose('rateJump', 10);
  assert.deepEqual([ok(await fin.get('/finance/rates?all=1')).mayRate, (await put(fin, 5)).status, (await put(fin, 60)).body.error?.code], [true, 200, 'jump']);
  await choose('rateJump', null);
  assert.equal((await put(fin, 600)).status, 200);
  await choose('rateHand', 'admin');
  assert.deepEqual([(await put(dir, 601)).status, (await put(t.admin, 601)).status, ok(await dir.get('/finance/rates?all=1')).mayRate], [403, 200, false]);
});

test('несколько правил комиссии: все, самое выгодное, первое в списке; выплаченную комиссию можно запретить отменять', async () => {
  const def = (more: Partial<CommissionDef>) => ({ processes: [deal], kinds: [], filter: { match: 'all', items: [] }, who: 'doers', steps: [], how: 'percent', of: ['data.sum'], expr: '', rate: 1, lineId: null, rates: {}, currency: 'USD', limit: null, limitCurrency: null, from: null, to: null, ...more });
  const rule = async (name: string, more: Partial<CommissionDef>) => {
    const { id } = ok(await t.admin.post('/motivation/rules', { name, def: def(more) }));
    ok(await t.admin.post(`/motivation/rules/${id}/on`));
    return id as string;
  };
  const flat = await rule('Постоянная', { how: 'fixed', rate: 20, of: [] });
  const share = await rule('Процент', { rate: 5 });
  const paid = async (sum: number) => (await rowsOf(t, await close(t, ann, deal, { cur: 'USD', sum: String(sum) }))).map((r) => [r.rule_id, r.accrued]);
  assert.deepEqual(await paid(1000), [[flat, 2000], [share, 5000]], 'обычно платят по всем');

  await choose('commissionMany', 'best');
  assert.deepEqual([await paid(1000), await paid(100)], [[[share, 5000]], [[flat, 2000]]]);
  ok(await t.admin.patch(`/motivation/rules/${share}`, { def: def({ rate: 5, limit: 10 }) }));
  assert.deepEqual(await paid(1000), [[flat, 2000]], 'сравнивают то, что останется после месячного предела');

  await choose('commissionMany', 'first');
  assert.deepEqual(await paid(5000), [[flat, 2000]]);
  assert.equal((await fin.put('/motivation/rules/order', { ids: [share, flat] })).status, 403);
  ok(await t.admin.put('/motivation/rules/order', { ids: [share, flat] }));
  assert.deepEqual((ok(await t.admin.get('/motivation/rules')) as any[]).map((r) => r.id), [share, flat]);
  assert.deepEqual((await paid(100)).map(([id]) => id), [share]);

  const [c] = await t.sql`select id, accrual_id from commissions where rule_id = ${flat} and reversed_at is null order by id limit 1`;
  await t.sql`update accruals set payroll_id = (select id from payrolls where status = 'paid' limit 1) where id = ${c.accrual_id}`;
  await choose('commissionPaid', false);
  assert.equal((await t.admin.post(`/motivation/commissions/${c.id}/reverse`, { reason: 'Клиент вернул деньги' })).status, 409);
  await choose('commissionPaid', true);
  assert.equal((await t.admin.post(`/motivation/commissions/${c.id}/reverse`, { reason: 'Клиент вернул деньги' })).status, 200);
});
