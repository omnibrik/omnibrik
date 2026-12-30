import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { calc } from '@crm/shared/expr';
import { parseValue, type FieldDef, type Filter } from '@crm/shared/fields';
import { convertMinor, digitsOf, formatMoney, toMajor, toMinor } from '@crm/shared/money';
import { whereSql } from '../src/core/filter-sql.ts';
import { postOperation, type NewOperation } from '../src/core/ledger.ts';
import { exprEnv, rateNow, rateOn, ratesChanged } from '../src/core/rates.ts';
import { createRow, updateRow } from '../src/core/rows.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let base: string;
const system = { userId: null };
const setId = async (key: string) => (await t.sql<{ id: string }[]>`select id from rate_sets where key = ${key}`)[0].id;
const setRate = async (key: string, code: string, rate: number, at = 'now()') => {
  const id = await setId(key);
  await t.sql.begin(async (tx) => {
    await tx`insert into rates (set_id, code, rate, at) values (${id}, ${code}, ${rate}, ${at === 'now()' ? tx`clock_timestamp()` : at})`;
    await ratesChanged(tx);
  });
  await t.settle();
};

before(async () => {
  t = await testApp();
  const { sql } = t;
  await sql.begin(async (tx) => {
    await tx`insert into settings (key, value) values ('currency', '"KZT"')`;
    await tx`insert into bases (key, name, title_field) values ('deals', 'Сделки', 'd_name')`;
    const [b] = await tx<{ id: string }[]>`select id from bases where key = 'deals'`;
    base = b.id;
    const field = (id: string, name: string, type: string, config: object, position: number) =>
      tx`insert into fields (id, base_id, name, type, config, position) values (${id}, ${b.id}, ${name}, ${type}, ${tx.json(config as never)}, ${position})`;
    await field('d_name', 'Название', 'text', {}, 0);
    await field('d_sum', 'Сумма', 'money', { currencyField: 'd_cur' }, 1);
    await field('d_cur', 'Валюта', 'currency', {}, 2);
    await field('d_kzt', 'В тенге', 'formula', { expr: 'конвертация({d_sum}; {d_cur}; "KZT")', resultType: 'money', currency: 'KZT' }, 3);
    await ratesChanged(tx);
  });
  await setRate('main', 'USD', 500);
  await setRate('main', 'USDT', 505);
  await setRate('main', 'BTC', 50_000_000);
});
after(() => t.close());

test('у каждой валюты своя точность', () => {
  assert.deepEqual([digitsOf('USD'), digitsOf('USDT'), digitsOf('BTC')], [2, 6, 8]);
  const f: FieldDef = { id: 'x', name: 'x', type: 'money', currencyField: 'c' };
  assert.deepEqual(parseValue(f, '0,015', { c: 'BTC' }), { ok: true, value: 1_500_000 });
  assert.deepEqual(parseValue(f, '1 500,50', { c: 'USD' }), { ok: true, value: 150_050 });
  assert.deepEqual(parseValue(f, '10', {}), { ok: true, value: 1000 }, 'без выбора: основная валюта');
  assert.equal(parseValue({ id: 'c', name: 'c', type: 'currency' }, 'abc').ok, false);
  assert.equal(toMinor(1.005, 'USD'), 101, 'двоичная дробь не теряет копейку');
  assert.equal(formatMoney(1_500_000, 'BTC').replace(/\s/g, ' '), '0,015 ₿');
  assert.equal(formatMoney(150_000, 'USD').replace(/\s/g, ' '), '1 500 $');
});

test('курсы: прямой, обратный, через основную валюту и с наценкой', async () => {
  assert.equal(rateNow('USD', 'KZT'), 500);
  assert.equal(rateNow('KZT', 'USD'), 1 / 500);
  assert.equal(rateNow('BTC', 'USD'), 100_000);
  assert.equal(rateNow('EUR', 'USD'), null, 'нет курса: не ноль, а пусто');
  await t.sql.begin(async (tx) => {
    await tx`update rate_sets set markup = 2 where key = 'sell'`;
    await tx`update rate_sets set markup = -2 where key = 'buy'`;
    await ratesChanged(tx);
  });
  await t.settle();
  assert.equal(rateNow('USDT', 'KZT', 'Продажа'), 505 * 1.02);
  assert.equal(rateNow('USDT', 'KZT', 'buy'), 505 * 0.98);
  await setRate('sell', 'USDT', 520);
  assert.equal(rateNow('USDT', 'KZT', 'sell'), 520, 'курс, введённый вручную, важнее наценки');
  assert.equal(calc('округлить(конвертация(1000; "usd"; "KZT") * 1,5%; 2)', () => null, undefined, exprEnv), 7500);
  assert.throws(() => calc('курс("EUR"; "KZT")', () => null, undefined, exprEnv), /Нет курса EUR/);
});

test('операция за прошлый день считается по курсу того дня', async () => {
  await setRate('main', 'USD', 400, '2026-01-10T12:00:00Z');
  assert.equal(await rateOn(t.sql, 'USD', 'KZT', '2026-01-15'), 400);
  assert.equal(await rateOn(t.sql, 'USD', 'KZT', '2026-01-05'), null);
  assert.equal(rateNow('USD', 'KZT'), 500, 'старый курс не перебил новый');
});

test('строка: смена валюты сохраняет сумму, формула пересчитывается, фильтр сравнивает деньги', async () => {
  const { sql } = t;
  const row = (await sql.begin((tx) => createRow(tx, base, { d_name: 'А', d_sum: '1500,50', d_cur: 'usd' }, system))) as any;
  assert.deepEqual([row.data.d_sum, row.data.d_cur, row.data.d_kzt], [150_050, 'USD', 75_025_000]);
  const moved = (await sql.begin((tx) => updateRow(tx, row.id, { d_cur: 'BTC' }, system))) as any;
  assert.equal(toMajor(moved.data.d_sum, 'BTC'), 1500.5);
  const same = (await sql.begin((tx) => updateRow(tx, row.id, { d_cur: 'USDT', d_sum: '20,000001' }, system))) as any;
  assert.equal(same.data.d_sum, 20_000_001);
  await sql.begin((tx) => createRow(tx, base, { d_name: 'Б', d_sum: '100', d_cur: 'KZT' }, system));
  const fields: FieldDef[] = [{ id: 'd_sum', name: 'Сумма', type: 'money', currencyField: 'd_cur' }];
  const over = async (n: number) => {
    const more: Filter = { match: 'all', items: [{ id: '1', field: 'd_sum', op: 'gt', value: toMinor(n) }] };
    return (await sql`select r.data->>'d_name' as n from rows r where r.base_id = ${base} and ${whereSql(sql, fields, more)} order by 1`).map((x) => x.n);
  };
  // 20 USDT по 505 это 10 100 тенге: порог в основной валюте.
  assert.deepEqual([await over(50), await over(10_000), await over(10_200)], [['А', 'Б'], ['А'], []], 'записаны большим числом, но больше 10 200 тенге не стали');
});

test('операция в чужой валюте пересчитывается в валюту счёта', async () => {
  const { sql, admin } = t;
  const account = async (name: string, currency: string) => (await sql<{ id: string }[]>`insert into accounts (name, currency) values (${name}, ${currency}) returning id`)[0].id;
  const [kzt, usd, eur] = [await account('Тенге', 'KZT'), await account('Доллары', 'USD'), await account('Евро', 'EUR')];
  const post = async (o: Partial<NewOperation>) => {
    const id = (await sql.begin((tx) => postOperation(tx, { kind: 'income', accountId: kzt, amount: 100, userId: admin.id, ...o }))) as string;
    return (await sql`select * from operations where id = ${id}`)[0];
  };
  const a = await post({ amount: toMinor(20, 'USDT'), currency: 'USDT' });
  assert.deepEqual([toMajor(a.amount, 'KZT'), toMajor(a.orig_amount, 'USDT'), a.orig_currency, a.rate], [10_100, 20, 'USDT', 505]);
  const b = await post({ accountId: usd, amount: 1000 });
  assert.deepEqual([b.amount, b.orig_currency, toMajor(b.main_amount, 'KZT')], [1000, null, 5000]);
  const c = await post({ kind: 'transfer', accountId: usd, toAccountId: kzt, amount: 1000 });
  assert.equal(toMajor(c.to_amount, 'KZT'), 5000);
  const d = await post({ kind: 'transfer', accountId: usd, toAccountId: kzt, amount: 1000, toAmount: 480_000 });
  assert.equal(d.to_amount, 480_000, 'фактическая сумма обмена важнее курса');
  assert.equal((await post({ accountId: eur, amount: 1000 })).main_amount, null, 'без курса операция проходит, но в общий итог не входит');
  await assert.rejects(post({ amount: 1000, currency: 'EUR' }), /Нет курса EUR к KZT/);
  assert.equal(convertMinor(toMinor(1, 'BTC'), 'BTC', 'USD', 100_000), 10_000_000);
});
