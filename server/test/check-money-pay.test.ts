// Зарплата на бумаге и в системе: ставка сменилась посреди месяца, часы одобрили поздно, деньги за один день не теряются и не двоятся.
// Числа справа посчитаны руками. Ноябрь 2026: 21 рабочий день, с 1 по 15 число их 10.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createRow, updateRow } from '../src/core/rows.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
let [fin, dir, ann]: Client[] = [];
let staff = '';
const sheet = async (month: string) => ok(await fin.get(`/finance/payrolls/${month}`)) as any;
const person = async (month: string, c: Client) => (await sheet(month)).people.find((p: any) => p.userId === c.id);
const rebuild = async (month: string) => ok(await fin.post(`/finance/payrolls/${(await sheet(month)).payroll.id}/rebuild`));
const card = (c: Client, data: object) => t.sql.begin((tx) => createRow(tx, staff, { st_status: 'works', st_user: c.id, ...data } as never, { userId: null })) as unknown as Promise<{ id: string }>;
/** Правка карточки, сделанная в этот день. */
const change = async (rowId: string, data: object, at: string) => {
  await t.sql.begin((tx) => updateRow(tx, rowId, data as never, { userId: null }));
  await t.sql`update row_history set at = ${at} where id = (select max(id) from row_history where row_id = ${rowId})`;
};

before(async () => {
  t = await testApp();
  [fin, dir, ann] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] }), await t.user({ roles: ['junior'], name: 'Анна' })];
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })})`;
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  ok(await dir.post('/finance/accounts', { name: 'Зарплатный', currency: 'USD', opening: 1_000_000 }));
  staff = await t.id('bases', 'staff');
});
after(() => t.close());

test('ставка сменилась: каждый день оплачен по той, что тогда действовала', async () => {
  const { id } = await card(ann, { st_name: 'Анна', st_rate: '2100' });
  await t.sql`update row_history set at = '2026-10-01T09:00:00Z' where row_id = ${id}`;
  // Повысили 1 декабря, а ноябрь собирают позже.
  await change(id, { st_rate: '4200' }, '2026-12-01T09:00:00Z');
  ok(await fin.post('/finance/payrolls', { month: '2026-11' }));
  assert.equal((await person('2026-11', ann)).base, 210_000, 'ноябрь по прежней ставке');
  // Повысили в понедельник 16 ноября: 10 дней по 100 и 11 дней по 200.
  await t.sql`update row_history set at = '2026-11-16T09:00:00Z' where row_id = ${id} and changes ? 'st_rate' and event = 'change'`;
  await rebuild('2026-11');
  const p = await person('2026-11', ann);
  assert.deepEqual([p.base, p.days, p.daysTotal, p.total], [320_000, 21, 21, 320_000]);
  assert.match(JSON.stringify((await sheet('2026-11')).payroll.warnings), /ставка сменилась.*с 16\.11\.2026 4\s200\s\$/);

  // День вписали в карточку: 1 день по 100 (понедельник 2 ноября) и 20 по 200.
  await change(id, { st_rate_from: '2026-11-03' }, '2026-11-20T09:00:00Z');
  await rebuild('2026-11');
  assert.equal((await person('2026-11', ann)).base, 410_000);
  // Следующая правка без новой даты: старая дата к ней не относится. Поменяли 27 ноября, последние два рабочих дня по 300.
  await change(id, { st_rate: '6300' }, '2026-11-27T09:00:00Z');
  await rebuild('2026-11');
  assert.equal((await person('2026-11', ann)).base, 10_000 + 18 * 20_000 + 2 * 30_000);
  // Ответ компании, когда дня нет: с начала месяца или со следующего.
  const rule = async (value: string) => {
    ok(await t.admin.put('/choices/rateSince', { value }));
    await rebuild('2026-11');
    return (await person('2026-11', ann)).base;
  };
  assert.deepEqual([await rule('month'), await rule('next'), await rule('day')], [630_000, 410_000, 430_000]);
});

test('ставку вписали позже, сняли, поменяли валюту; приняли и уволили посреди месяца', async () => {
  const who = async (data: object, at: string) => {
    const c = await t.user({ roles: ['junior'] });
    const { id } = await card(c, { st_name: 'Проверка', ...data });
    await t.sql`update row_history set at = ${at} where row_id = ${id}`;
    return { c, id };
  };
  const base = async (c: Client) => {
    await rebuild('2026-11');
    const p = await person('2026-11', c);
    return p && [p.base, p.baseCurrency, p.days];
  };
  // Работает с 9 ноября (16 рабочих дней), а ставку вписали 20-го: она действовала с первого дня.
  const late = await who({ st_hired: '2026-11-09' }, '2026-11-09T09:00:00Z');
  await change(late.id, { st_rate: '2100' }, '2026-11-20T09:00:00Z');
  assert.deepEqual(await base(late.c), [160_000, 'USD', 16]);
  // Последний день 13 ноября: 5 дней.
  await change(late.id, { st_left: '2026-11-13' }, '2026-11-13T09:00:00Z');
  assert.deepEqual(await base(late.c), [50_000, 'USD', 5]);
  // Перевели на часы и ставку убрали 16-го: 10 дней по ней отработаны.
  const cut = await who({ st_rate: '2100' }, '2026-10-01T09:00:00Z');
  await change(cut.id, { st_rate: null }, '2026-11-16T09:00:00Z');
  assert.deepEqual((await base(cut.c))!.slice(0, 2), [100_000, 'USD']);
  // Ставка была 2100 USD, с 16-го 1680 EUR по курсу 1,25: 10 дней по 80 EUR и 11 дней по 80 EUR.
  const moved = await who({ st_rate: '2100', st_currency: 'USD' }, '2026-10-01T09:00:00Z');
  ok(await dir.post('/finance/currencies', { codes: ['EUR'] }));
  await change(moved.id, { st_rate: '1680', st_currency: 'EUR' }, '2026-11-16T09:00:00Z');
  await rebuild('2026-11');
  assert.match(JSON.stringify((await sheet('2026-11')).payroll.warnings), /до 16\.11\.2026 ставка была в USD, а курса к EUR нет/);
  const set = ok(await dir.get('/finance/rates')).sets.find((s: any) => s.key === 'main').id;
  ok(await dir.put('/finance/rates', { setId: set, code: 'EUR', rate: '1.25' }));
  await t.settle();
  assert.deepEqual(await base(moved.c), [168_000, 'EUR', 21]);
  // Историю почистили: остаётся то, что в карточке.
  await t.sql`delete from row_history where row_id = ${moved.id}`;
  assert.deepEqual(await base(moved.c), [168_000, 'EUR', 21]);
});

test('случайные правки ставки: сходится со счётом по одному дню', async () => {
  let state = 7;
  const n = (to: number) => Math.floor(((state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32) * to);
  const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
  const works = days.filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
  const wanted: [Client, number][] = [];
  for (let k = 0; k < 12; k++) {
    const c = await t.user({ roles: ['junior'] });
    const first = 100_000 + n(900_000);
    const { id } = await card(c, { st_name: `Сотрудник ${k}`, st_rate: first });
    await t.sql`update row_history set at = '2026-10-05T09:00:00Z' where row_id = ${id}`;
    /** Ставка каждого дня, поздняя правка важнее ранней. */
    const paid = new Map(days.map((d) => [d, first]));
    const dates = [...new Set(Array.from({ length: 1 + n(4) }, () => days[n(30)]))].sort();
    for (const d of dates) {
      const rate = 100_000 + n(900_000);
      const from = n(2) ? days[n(30)] : null;
      await change(id, { st_rate: rate, st_rate_from: from }, `${d}T12:00:00Z`);
      for (const x of days) if (x >= (from ?? d)) paid.set(x, rate);
    }
    wanted.push([c, Math.round(works.reduce((s, d) => s + paid.get(d)!, 0) / works.length)]);
  }
  await rebuild('2026-11');
  for (const [c, sum] of wanted) assert.equal((await person('2026-11', c)).base, sum);
});
