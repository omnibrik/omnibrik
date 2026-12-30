// Случайные цепочки: начислить, собрать, утвердить, вернуть, выплатить, отменить операцию, аванс. Часть действий нажата дважды и трижды сразу.
// После каждого шага сверяется закон сохранения: заработанное = выплаченное + удержанное + вычтенный аванс, и каждая сумма учтена один раз.
// Сколько шагов: CHECK_STEPS (обычно 220), с какого числа начинать случайность: CHECK_SEED.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addAccrual } from '../src/core/ledger.ts';
import { createRow } from '../src/core/rows.ts';
import { testApp, type Client, type Reply, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
let [fin, dir]: Client[] = [];
let account = '';
const people: { id: string; rate: number }[] = [];
const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05'];
const STEPS = Number(process.env.CHECK_STEPS ?? 220);
let state = Number(process.env.CHECK_SEED ?? 5);
const random = () => ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32);
const upTo = (n: number) => Math.floor(random() * n);
const pick = <T>(list: readonly T[]): T => list[upTo(list.length)];

before(async () => {
  t = await testApp();
  [fin, dir] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] })];
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })})`;
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  account = ok(await dir.post('/finance/accounts', { name: 'Зарплатный', currency: 'USD', opening: 10_000_000 })).id;
  ok(await dir.put('/finance/payroll-settings', { advance: { mode: 'percent', percent: 37 } }));
  const staff = await t.id('bases', 'staff');
  for (const rate of [100_001, 77_777, 33_333]) {
    const u = await t.user({ roles: ['junior'] });
    await t.sql.begin((tx) => createRow(tx, staff, { st_name: `Человек ${rate}`, st_status: 'works', st_user: u.id, st_rate: String(rate / 100), st_hired: '2025-01-01' }, { userId: null }));
    people.push({ id: u.id, rate });
  }
  await t.sql`update row_history set at = '2025-01-01'`;
  // Удержания с округлением: процент со всего, сумма с пределом долга, взнос сверху.
  ok(await dir.post('/finance/deductions', { name: 'Налог', kind: 'withhold', percent: 13.13, base: 'accrued', scope: 'all' }));
  ok(await fin.post('/finance/deductions', { name: 'Долг', kind: 'withhold', amount: '199,99', totalLimit: '700', base: 'accrued', scope: 'user', userId: people[1].id }));
});
after(() => t.close());

interface Sheet { id: string; month: string; kind: 'salary' | 'advance'; status: string; rev: number; operation_id: string | null }
const sheets = () => t.sql<Sheet[]>`select id, to_char(month, 'YYYY-MM') as month, kind, status, rev, operation_id from payrolls order by month, kind`;

async function check(step: string): Promise<void> {
  const list = await sheets();
  const done = list.filter((p) => ['approved', 'paid'].includes(p.status));
  const accruals = await t.sql`select id, user_id, amount, payroll_id, from_payroll from accruals`;
  const returns = await t.sql`select r.*, a.user_id from advance_returns r join advances a on a.id = r.advance_id`;
  const taken = await t.sql`select * from withholdings`;
  for (const p of list) {
    const items = await t.sql`select * from payroll_items where payroll_id = ${p.id}`;
    const closed = done.includes(p);
    if (!closed) assert.ok(!accruals.some((a) => a.from_payroll === p.id) && !returns.some((r) => r.payroll_id === p.id) && !taken.some((w) => w.payroll_id === p.id), `${step}: от возвращённой ведомости ничего не осталось`);
    if (!closed || p.kind === 'advance') continue;
    for (const i of items) {
      const own = accruals.filter((a) => a.payroll_id === p.id && a.user_id === i.user_id).reduce((s, a) => s + a.amount, 0);
      const rate = people.find((x) => x.id === i.user_id)!.rate;
      const cut = (x: { amount: number }[]) => x.reduce((s, y) => s + y.amount, 0);
      const { slip } = i;
      assert.equal(i.base, rate, `${step}: полный месяц`);
      assert.equal(slip.accrued, rate + own, `${step}: начислено ставкой и начислениями`);
      assert.equal(slip.accrued + (slip.over?.amount ?? 0), i.total + cut(slip.withheld) + cut(slip.advances), `${step}: начислено = к выплате + удержано + аванс`);
      assert.ok(i.total >= 0, step);
      assert.deepEqual(accruals.filter((a) => a.from_payroll === p.id && a.user_id === i.user_id).map((a) => a.amount), slip.over ? [-slip.over.amount] : [], `${step}: остаток перенесён один раз`);
      assert.equal(cut(returns.filter((r) => r.payroll_id === p.id && r.user_id === i.user_id) as never), cut(slip.advances), `${step}: вычет аванса записан`);
      assert.equal(cut(taken.filter((w) => w.payroll_id === p.id && w.user_id === i.user_id) as never), cut(slip.withheld), `${step}: удержание записано`);
    }
    // Все начисления утверждённой ведомости принадлежат людям, которые в ней есть.
    for (const a of accruals) if (a.payroll_id === p.id) assert.ok(items.some((i) => i.user_id === a.user_id), `${step}: начисление без человека`);
  }
  // Деньги: у выплаченной ровно одна живая операция на сумму ведомости, у остальных ни одной.
  const ops = await t.sql`select id, amount, cancelled_at from operations where kind = 'expense'`;
  const live = ops.filter((o) => !o.cancelled_at);
  const paid = list.filter((p) => p.status === 'paid' && p.operation_id);
  assert.deepEqual(live.map((o) => o.id).sort(), paid.map((p) => p.operation_id!).sort(), `${step}: операции только у выплаченных`);
  for (const p of paid) assert.equal(live.find((o) => o.id === p.operation_id)!.amount, Number((await t.sql`select sum(total) as n from payroll_items where payroll_id = ${p.id}`)[0].n), `${step}: сумма выплаты`);
  // Аванс: выдано = возвращено + ещё должны, и долг не бывает отрицательным.
  for (const a of await t.sql`select a.*, o.cancelled_at from advances a join operations o on o.id = a.operation_id`) {
    const back = returns.filter((r) => r.advance_id === a.id).reduce((s, r) => s + r.amount, 0);
    assert.ok(back <= a.amount && (!a.cancelled_at || back === 0), `${step}: вычли не больше выданного`);
  }
  const [{ n: debt }] = await t.sql`select coalesce(sum(w.amount), 0) as n from withholdings w join deductions d on d.id = w.deduction_id where d.name = 'Долг'`;
  assert.ok(Number(debt) <= 70_000, `${step}: предел долга`);
}

test('случайные цепочки: деньги нигде не теряются и не двоятся', async () => {
  const seen = new Map<string, number>();
  let last = '';
  for (let n = 0; n < STEPS; n++) {
    const list = await sheets();
    const p = list.length ? pick(list) : null;
    const times = random() < 0.35 ? 2 + upTo(2) : 1;
    const all = (fn: () => Promise<Reply>) => Promise.all(Array.from({ length: times }, fn));
    const what = pick(['accrue', 'accrue', 'build', 'rebuild', 'review', 'review', 'approve', 'approve', 'approve', 'pay', 'pay', 'pay', 'back', 'back', 'back', 'cancel', 'mix'] as const);
    let r: Reply[] = [];
    if (what === 'accrue') {
      const kind = pick(['bonus', 'task', 'penalty'] as const);
      const amount = (1 + upTo(random() < 0.15 ? 250_000 : 20_000)) * (kind === 'penalty' ? -1 : 1);
      await t.sql.begin((tx) => addAccrual(tx, { userId: pick(people).id, kind, amount, currency: random() < 0.5 ? 'USD' : null, date: `${pick(MONTHS)}-${String(1 + upTo(28)).padStart(2, '0')}`, createdBy: fin.id }));
    } else if (what === 'build') {
      const body = { month: pick(MONTHS), kind: random() < 0.4 ? 'advance' : 'salary' };
      r = await all(() => fin.post('/finance/payrolls', body));
    } else if (what === 'cancel') {
      const live = await t.sql`select id from operations where cancelled_at is null and kind = 'expense' order by no`;
      const o = live.length ? pick(live) : null;
      if (o) r = await all(() => fin.post(`/finance/operations/${o.id}/cancel`, { reason: 'Проверка' }));
    } else if (p) {
      const url = `/finance/payrolls/${p.id}`;
      const go = {
        rebuild: () => fin.post(`${url}/rebuild`), review: () => fin.post(`${url}/review`), approve: () => dir.post(`${url}/approve`, { rev: p.rev }),
        pay: () => fin.post(`${url}/pay`, { accountId: account }), back: () => dir.post(`${url}/back`, { comment: 'Поправить' }),
      };
      // mix: разные кнопки у разных людей в один миг.
      r = what === 'mix' ? await Promise.all([go.approve(), go.back(), go.pay(), go.rebuild()]) : await all(go[what]);
      if (what === 'approve' || what === 'pay') assert.ok(r.filter((x) => x.status === 200).length <= 1, `${what} прошло дважды`);
    }
    last = `шаг ${n}, ${what} ×${times}, было «${last.slice(0, 60)}»`;
    for (const x of r) assert.ok(x.status < 500, `${last}: ${JSON.stringify(x.body)}`);
    if (r.some((x) => x.status === 200)) seen.set(what, (seen.get(what) ?? 0) + 1);
    if (what !== 'accrue') await check(last);
  }
  // Проверка чего-то стоит, только если все действия и правда случались.
  if (STEPS >= 200) for (const x of ['build', 'approve', 'pay', 'back', 'cancel']) assert.ok(seen.get(x), `${x}: ${JSON.stringify([...seen])}`);
});
