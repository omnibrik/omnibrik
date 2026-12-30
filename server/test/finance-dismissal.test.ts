import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { addAccrual } from '../src/core/ledger.ts';
import { countFinal, payFinal } from '../src/modules/finance/dismissal.ts';
import { createRow } from '../src/core/rows.ts';

let t: TestApp;
let [fin, dir, hr, lead]: Client[] = [];
let processId = '';
const MONTH = '2026-11'; // 21 рабочий день, по 13 ноября включительно 10
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
/** Сотрудник со ставкой 2100 $ и начислением 50 $. */
const person = async (name: string) => {
  const user = await t.user({ roles: ['junior'], team: 'Команда 1', name });
  const card = (await t.sql.begin(async (tx) => {
    await addAccrual(tx, { userId: user.id, kind: 'task', amount: 5000, date: '2026-11-05', createdBy: null });
    return createRow(tx, await t.id('bases', 'staff'), { st_name: name, st_status: 'works', st_user: user.id, st_rate: '2100', st_team: await t.id('teams', 'Команда 1') }, { userId: null });
  })) as { id: string };
  return { id: user.id, card: card.id };
};
const finish = async (who: Client, data: object = {}) => {
  const [task] = ok(await who.get('/tasks'));
  assert.ok(task, 'задача пришла');
  if (task.kind === 'approval') ok(await who.post(`/tasks/${task.id}/decide`, { ok: true, comment: '', data }));
  else {
    await who.post(`/tasks/${task.id}/take`);
    ok(await who.post(`/tasks/${task.id}/complete`, { data }));
  }
  await t.settle();
};
const dismiss = async (card: string) => {
  const r = ok(await hr.post(`/processes/${processId}/start`, { data: { ds_person: [card], ds_reason: 'По желанию', ds_last: '2026-11-13' } }));
  await t.settle();
  await finish(lead);
  return (r as any).id ?? (r as any).requestId;
};
const cancelOpen = async () => {
  for (const r of await t.sql`select id from requests where status in ('active', 'error')`) ok(await t.admin.post(`/requests/${r.id}/cancel`, { comment: 'Остаётся' }));
  await t.settle();
};
const status = async () => (await t.sql`select id, status, error from requests order by no desc limit 1`)[0];
const sheet = async () => ok(await fin.get(`/finance/payrolls/${MONTH}`));
const rebuild = async () => ok(await fin.post(`/finance/payrolls/${(await sheet()).payroll.id}/rebuild`));
const line = async (id: string) => (await sheet()).people.find((p: any) => p.userId === id);
const salary = async () => (await t.sql`select o.amount from operations o join categories c on c.id = o.category_id where c.key = 'salary' and o.cancelled_at is null order by o.no`).map((o) => o.amount);

before(async () => {
  t = await testApp();
  [fin, dir, hr, lead] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] }), await t.user({ roles: ['hr'] }), await t.user({ roles: ['lead'], team: 'Команда 1' })];
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })})`;
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  processId = await t.id('processes', 'dismissal');
  assert.ok((await t.sql`select published from processes where id = ${processId}`)[0].published, 'процесс опубликован');
});
after(() => t.close());

const request = async () => {
  const [task] = ok(await fin.get('/tasks'));
  return ok(await fin.get(`/tasks/${task.id}`)) as any;
};
const settledLine = async (id: string) => (await sheet()).settled.find((x: any) => x.userId === id);

test('расчёт: сумма от системы, одна выплата, ведомость человека не считает', async () => {
  const a = await person('Анна');
  await person('Борис');
  ok(await fin.post('/finance/payrolls', { month: MONTH }));
  assert.equal((await line(a.id)).total, 215_000, 'до увольнения вошла целиком');
  await dismiss(a.card);
  const task = await request();
  assert.equal(task.values.ds_sum, 105_000, 'подставлена готовая сумма: 10 дней из 21 и начисление');
  assert.match(task.values.ds_how_much, /Ставка за ноябрь 2026, 10 из 21 рабочего дня/);
  assert.equal((await line(a.id)).total, 215_000, 'расчёт сам ничего не пишет');
  assert.deepEqual(await salary(), []);
  // Премия пришла, пока финансист сверяет: в сумму она не вошла и закрыться вместе с ней не должна.
  await t.sql.begin((tx) => addAccrual(tx, { userId: a.id, kind: 'bonus', amount: 700, date: '2026-11-12', createdBy: null }));
  await finish(fin, { ds_sum: 105_000 });
  await finish(dir);
  assert.equal((await status()).status, 'done', JSON.stringify(await status()));
  assert.deepEqual(await salary(), [105_000]);
  const s = await settledLine(a.id);
  assert.deepEqual([s.amount, s.lastDay, s.request.id], [105_000, '2026-11-13', (await status()).id]);
  const late = await line(a.id);
  assert.deepEqual([late.base, late.total], [0, 700], 'поздняя премия отдельной строкой');
  assert.match((await sheet()).payroll.warnings.join(), /Анна: расчёт при увольнении выплачен в заявке № \d+, но после него пришли начисления/);
  assert.equal((await t.sql`select data->>'st_left' as d from rows where id = ${a.card}`)[0].d, '2026-11-13');

  await dismiss(a.card);
  assert.match(JSON.stringify((await t.sql`select state from requests order by no desc limit 1`)[0].state) + (await status()).error, /уже выплачен в заявке/, 'второй раз за те же дни не заплатить');
  await cancelOpen();
});

test('поправленную сумму объясняют, а изменившиеся данные останавливают выплату', async () => {
  const b = await person('Инга');
  await rebuild();
  await dismiss(b.card);
  await finish(fin, { ds_sum: 90_000 });
  const why = await request();
  assert.match(why.action, /почему сумма другая/);
  assert.notEqual((await fin.post(`/tasks/${why.id}/complete`, { data: {} })).status, 200, 'без причины дальше не пройти');
  await finish(fin, { ds_why: 'Не вернула ноутбук' });
  // Ведомость с ней утвердили раньше, чем расчёт: иначе ноябрь оплатили бы дважды.
  const p = (await sheet()).payroll;
  ok(await fin.post(`/finance/payrolls/${p.id}/review`));
  ok(await t.admin.post(`/finance/payrolls/${p.id}/approve`, { rev: (await sheet()).payroll.rev }));
  await finish(dir);
  assert.match(JSON.stringify(await t.sql`select state, error from requests order by no desc limit 1`), /утвердили ведомость/);
  assert.deepEqual(await salary(), [105_000]);
  await cancelOpen();
  await t.sql`update payrolls set status = 'draft', approved_at = null, approved_by = null`;
  await t.sql`update payroll_items set lines = null, total = null, main_total = null`;
});

test('две выплаты разом проводят одну, отмена операции возвращает человека в ведомость', async () => {
  const g = await person('Глеб');
  await rebuild();
  const account = (await t.sql`select id from accounts limit 1`)[0].id;
  const [q] = await t.sql`select id from requests order by no limit 1`;
  const pay = () => t.sql.begin((tx) => payFinal(tx, { userId: g.id, lastDay: '2026-11-13', amount: 105_000, accountId: account, requestId: q.id, by: null }));
  const both = await Promise.allSettled([pay(), pay()]);
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.deepEqual(await salary(), [105_000, 105_000]);
  assert.equal(await line(g.id), undefined);
  assert.ok(await settledLine(g.id));
  ok(await fin.post('/finance/payrolls', { month: '2026-10' }));
  const early = ok(await fin.get('/finance/payrolls/2026-10')).people.find((p: any) => p.userId === g.id);
  assert.equal(early.base, 210_000, 'октябрь в расчёт не входил, его платит ведомость');
  await t.sql`delete from payroll_items i using payrolls p where p.id = i.payroll_id and p.month = '2026-10-01'`;
  await t.sql`delete from payrolls where month = '2026-10-01'`;
  const op = (both.find((x) => x.status === 'fulfilled') as any).value;
  ok(await fin.post(`/finance/operations/${op}/cancel`, { reason: 'Не тот счёт' }));
  assert.equal(await settledLine(g.id), undefined);
  assert.equal((await line(g.id)).total, 215_000, 'дни и начисление снова не оплачены');
});

test('вместе с ведомостью: процесс не платит, ведомость считает по последний день', async () => {
  assert.equal((await fin.put('/finance/payroll-settings', { finalPay: 'payroll' })).status, 403);
  ok(await dir.put('/finance/payroll-settings', { finalPay: 'payroll' }));
  const c = await person('Вера');
  await dismiss(c.card);
  assert.equal((await status()).status, 'done', JSON.stringify(await status()));
  assert.deepEqual(await salary(), [105_000], 'процесс ничего не провёл');
  await rebuild();
  const s = await line(c.id);
  assert.deepEqual([s.days, s.base, s.total], [10, 100_000, 105_000]);
});

test('уволили до утверждения прошлой ведомости: в расчёт входят оба месяца', async () => {
  const d = await person('Дина');
  await rebuild();
  const f = (await t.sql.begin((tx) => countFinal(tx, { userId: d.id, lastDay: '2026-12-04' }))) as any;
  assert.equal(f.from, '2026-11-01');
  // Ноябрь целиком, начисление и 4 рабочих дня из 23 в декабре.
  assert.equal(f.total, 210_000 + 5000 + Math.round((210_000 * 4) / 23), f.text);
});
