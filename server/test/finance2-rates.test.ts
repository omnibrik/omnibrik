import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { catalogName, currencyCatalog, searchCurrencies } from '@crm/shared/currencies';
import { currencyList, digitsOf, unpackCurrencies } from '@crm/shared/money';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { bad } from '../src/core/errors.ts';
import { postOperation } from '../src/core/ledger.ts';
import { rateNow, ratesChanged } from '../src/core/rates.ts';
import { createRow } from '../src/core/rows.ts';
import { loadFrankfurter, providers, ratesIdle, staleTick, type Prices } from '../src/modules/finance/providers.ts';

let t: TestApp;
let [dir, fin, ann]: Client[] = [];
let main = '';
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const DAY = ourToday();
/** Сколько тенге стоит единица: у остальных валют цена придумана, но постоянна. */
const PRICE: Record<string, number> = { USD: 456.13, EUR: 487.28, JPY: 2.9156, KWD: 1486.2, BTC: 22_610_616, USDT: 455.9 };
const price = (c: string) => (c === 'KZT' ? 1 : (PRICE[c] ?? 1 + (c.charCodeAt(0) * 7 + c.charCodeAt(1)) / 10));
let asked: string[] = [];
let down = false;
/** Источник, как настоящий: пять значащих цифр в ответе. */
const get = async (path: string) => {
  asked.push(path);
  if (down) throw bad('Сервис не ответил за 15 секунд');
  const q = new URLSearchParams(path.split('?')[1]);
  const quotes = q.get('quotes')?.split(',') ?? currencyCatalog().map((c) => c.code).filter((c) => c !== q.get('base'));
  return { status: 200, text: JSON.stringify(quotes.map((quote) => ({ date: DAY, base: q.get('base'), quote, rate: Number((price(q.get('base')!) / price(quote)).toPrecision(5)) }))) };
};
const settle = async () => {
  await t.settle();
  await ratesIdle();
  await t.settle();
};
const update = async () => {
  await t.sql`update rate_sets set updated_at = null`;
  const r = ok(await dir.post(`/finance/rate-sets/${main}/update`)) as any;
  await settle();
  return r;
};

before(async () => {
  t = await testApp();
  providers.frankfurter = { ...providers.frankfurter, load: (codes, m, exact) => loadFrankfurter(codes, m, exact, get) };
  dir = await t.user({ roles: ['findir'], name: 'Финдиректор' });
  fin = await t.user({ roles: ['finance'], name: 'Финансист' });
  ann = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  main = (await t.sql`select id from rate_sets where key = 'main'`)[0].id;
});
after(() => t.close());

test('курсы приходят сами с первого дня: выбрали основную валюту, и всё', async () => {
  assert.equal(currencyList().length < 20, true);
  ok(await dir.put('/finance/main', { currency: 'KZT' }));
  await settle();
  assert.ok(asked.length > 0 && Math.abs(rateNow('USD', 'KZT')! / 456.13 - 1) < 1e-4, String(rateNow('USD', 'KZT')));
  const set = (ok(await dir.get('/finance/rates')) as any).sets.find((s: any) => s.id === main);
  assert.deepEqual([set.sources, set.everyMinutes], [['frankfurter'], 60]);
  assert.equal((await dir.patch(`/finance/rate-sets/${main}`, { everyMinutes: 5 })).status, 400, 'чаще 10 минут только свой источник');
  ok(await dir.patch(`/finance/rate-sets/${main}`, { everyMinutes: 10 }));
});

test('включены все валюты каталога: к источнику единицы запросов, ответ directory не раздувается', async () => {
  const all = currencyCatalog().map((c) => c.code);
  assert.ok(all.length >= 199, String(all.length));
  asked = [];
  const { added } = ok(await dir.post('/finance/currencies', { codes: all })) as any;
  assert.ok(added.length > 180);
  await settle();
  assert.equal(asked.filter((p) => !p.includes('quotes')).length, 1, 'все валюты одним запросом');
  assert.ok(asked.length <= 8, `запросов: ${asked.length}`);
  const missing = all.filter((c) => c !== 'KZT' && !rateNow(c, 'KZT'));
  assert.deepEqual(missing, []);
  const worst = Math.max(...all.filter((c) => c !== 'KZT').map((c) => Math.abs(rateNow(c, 'KZT')! / price(c) - 1)));
  assert.ok(worst < 1e-4, `наибольшая погрешность ${worst}`);

  const dirs = ok(await ann.get('/directory')) as any;
  assert.ok(dirs.currencies.length < 30, `целиком пришло ${dirs.currencies.length}`);
  assert.ok(JSON.stringify([dirs.currencies, dirs.moreCurrencies]).length < 4000);
  const back = unpackCurrencies(dirs);
  assert.deepEqual([back.length, back.find((c) => c.code === 'JPY')?.digits, back.find((c) => c.code === 'KWD')?.digits, back.find((c) => c.code === 'KWD')?.name], [all.length, 0, 3, catalogName('KWD')]);
  const table = ok(await dir.get('/finance/rates')) as any;
  assert.ok(table.currencies.length < 30 && table.hidden > 150, 'в таблице только те, что в ходу');
  assert.equal((ok(await dir.get('/finance/rates?all=1')) as any).currencies.length, all.length - 1);
});

test('названия и поиск на двух языках, по стране и коду', async () => {
  assert.deepEqual([catalogName('GBP', 'ru-RU'), catalogName('GBP', 'en-GB')], ['Британский фунт стерлингов', 'British Pound']);
  assert.deepEqual([catalogName('BTC', 'ru-RU'), catalogName('BTC', 'en-GB')], ['Биткоин', 'Bitcoin']);
  for (const text of ['фунт', 'Британия', 'gbp', 'pound', 'United Kingdom']) assert.ok(searchCurrencies(currencyCatalog(), text).slice(0, 12).some((c) => c.code === 'GBP'), text);
  const list = ok(await dir.get('/finance/currencies')) as any[];
  assert.deepEqual(list.filter((c) => ['JPY', 'KWD'].includes(c.code)).map((c) => [c.code, c.digits, c.own, c.custom]).sort(), [['JPY', 0, false, false], ['KWD', 3, false, false]]);
});

test('иена, динар и своя валюта без копеек: база, процесс, операция, отчёт', async () => {
  ok(await dir.post('/finance/currencies', { code: 'BALL', name: 'Баллы', symbol: 'б', digits: 0, peg: { base: 'KWD', rate: '0,5' } }));
  await settle();
  assert.equal(rateNow('BALL', 'KZT'), rateNow('KWD', 'KZT')! / 2, 'доля считается от другой валюты');
  assert.equal((await dir.patch('/finance/currencies/KWD', { peg: { base: 'BALL', rate: 1 } })).status, 400, 'по кругу нельзя');
  assert.equal((await dir.post('/finance/currencies', { code: 'XXZ' })).status, 400, 'у своей валюты должно быть название');

  // База: сумма с валютой в соседнем поле.
  const base = ok(await t.admin.post('/bases', { name: 'Покупки' })).id;
  const field = async (o: object) => ok(await t.admin.post(`/bases/${base}/fields`, o)).id as string;
  const cur = await field({ name: 'Валюта', type: 'currency' });
  const sum = await field({ name: 'Сумма', type: 'money', currencyField: cur });
  const title = (await t.sql`select id from fields where base_id = ${base} order by position limit 1`)[0].id;
  const stored: number[] = [];
  for (const [code, text] of [['JPY', '1500'], ['KWD', '12,345'], ['BALL', '7']]) {
    const { id } = (await t.sql.begin((tx) => createRow(tx, base, { [title]: code, [cur]: code, [sum]: text }, { userId: null }))) as { id: string };
    stored.push((await t.sql`select data from rows where id = ${id}`)[0].data[sum]);
  }
  assert.deepEqual(stored, [1500, 12_345, 7]);

  // Процесс проводит расход в валюте заявки со счетов в этих же валютах и со счёта в тенге.
  const account = async (currency: string) => ok(await dir.post('/finance/accounts', { name: `Счёт ${currency}`, currency, opening: '100000' })).id as string;
  const [jpy, kwd, ball, kzt] = [await account('JPY'), await account('KWD'), await account('BALL'), await account('KZT')];
  const category = await t.id('categories', 'Прочие расходы');
  const step = (id: string, accountId: string) => ({ id, kind: 'money', op: 'expense', categoryId: category, accountId, amount: { ref: 'data.sum' }, currency: { ref: 'data.cur' }, who: null, comment: 'Покупка' });
  const def = (accountId: string) => ({ start: { kind: 'button' }, title: 'Покупка', teams: null, form: [{ id: 'cur', name: 'Валюта', type: 'currency', required: true }, { id: 'sum', name: 'Сумма', type: 'money', currencyField: 'cur', required: true }], steps: [step('m1', accountId)] });
  const kind = await t.id('process_kinds', 'finance');
  const run = async (accountId: string, code: string, amount: number) => {
    const { id } = ok(await t.admin.post('/processes', { name: `Покупка ${code} ${accountId.slice(-4)}`, kindId: kind })) as any;
    const { rev } = ok(await t.admin.put(`/processes/${id}/draft`, { def: def(accountId), rev: 1 })) as any;
    ok(await t.admin.post(`/processes/${id}/publish`, { rev }));
    ok(await t.admin.post(`/processes/${id}/start`, { data: { cur: code, sum: amount } }));
    await settle();
    const [r] = await t.sql`select status, error from requests order by no desc limit 1`;
    assert.equal(r.status, 'done', JSON.stringify(r));
    return (await t.sql`select amount, orig_amount, orig_currency, main_amount from operations order by no desc limit 1`)[0];
  };
  assert.equal((await run(jpy, 'JPY', 1500)).amount, 1500);
  assert.equal((await run(kwd, 'KWD', 12_345)).amount, 12_345);
  assert.equal((await run(ball, 'BALL', 7)).amount, 7);
  const inTenge = await run(kzt, 'KWD', 1_001);
  assert.deepEqual([inTenge.orig_amount, inTenge.orig_currency, inTenge.amount], [1_001, 'KWD', Math.round(1.001 * rateNow('KWD', 'KZT')! * 100)], '1,001 динара');

  // Отчёт: остатки в своих единицах, итог в тенге.
  const accounts = ok(await fin.get('/finance/accounts')) as any[];
  assert.deepEqual([jpy, kwd, ball].map((id) => accounts.find((a) => a.id === id).balance), [98_500, 99_987_655, 99_993]);
  const month = DAY.slice(0, 7);
  const flow = ok(await fin.get(`/finance/cashflow?from=${month}&to=${month}`)) as any;
  const line = (c: string) => flow.currencies.find((x: any) => x.currency === c);
  assert.deepEqual([line('JPY').expense, line('JPY').closing, line('KWD').expense, line('BALL').expense], [[1500], [98_500], [12_345], [7]]);
  const mains = (await t.sql<{ s: number }[]>`select sum(main_amount) as s from operations`)[0].s;
  assert.equal(flow.expense[0], Number(mains));
  assert.equal((await dir.patch('/finance/currencies/BALL', { digits: 2 })).status, 409, 'после первых сумм точность не меняется');
  assert.equal(digitsOf('BALL'), 0);
});

test('пара без общей валюты считается через основную, на сегодня и на дату; график и избранное', async () => {
  const c = ok(await ann.post('/finance/convert', { amount: '10000', from: 'JPY', to: 'KWD' })) as any;
  const direct = rateNow('JPY', 'KZT')! / rateNow('KWD', 'KZT')!;
  assert.ok(Math.abs(c.rate / direct - 1) < 1e-9);
  assert.equal(c.amount, Math.round(10_000 * direct * 1000));
  await t.sql.begin(async (tx) => {
    for (const [code, rate] of [['JPY', 3], ['KWD', 1500]] as const) await tx`insert into rates (set_id, code, rate, at) values (${main}, ${code}, ${rate}, '2026-10-05T10:00:00Z')`;
    await ratesChanged(tx);
  });
  await settle();
  assert.equal((ok(await ann.post('/finance/convert', { amount: '10000', from: 'JPY', to: 'KWD', date: '2026-10-07' })) as any).amount, 20_000, '10 000 ¥ по 3 ₸ и 1500 ₸ за динар это 20 динаров');
  assert.equal((await ann.post('/finance/convert', { amount: 1, from: 'JPY', to: 'KWD', date: '2026-10-01' })).status, 400, 'раньше курса не было');

  const { points } = ok(await dir.get(`/finance/rates/history?base=JPY&quote=KWD&from=2026-10-01&to=${DAY}`)) as any;
  assert.deepEqual([points[0].rate, points[0].at.slice(0, 10)], [0.002, '2026-10-05']);
  assert.ok(Math.abs(points.at(-1).rate / direct - 1) < 1e-9);
  ok(await ann.put('/finance/pairs', { pairs: [{ from: 'JPY', to: 'KWD' }, { from: 'USD', to: 'EUR' }] }));
  assert.deepEqual((ok(await ann.get('/finance/pairs')) as any).pairs.map((p: any) => [p.from, p.to, p.rate > 0]), [['JPY', 'KWD', true], ['USD', 'EUR', true]]);
  assert.deepEqual((ok(await fin.get('/finance/pairs')) as any).pairs, [], 'избранное у каждого своё');
  assert.equal((ok(await fin.get('/finance/pairs?list=BTC-USD')) as any).pairs.length, 1);
});

test('источник упал, сменился и вернулся', async () => {
  let ecb: () => Prices = () => { throw bad('Поставщик ответил ошибкой 503'); };
  providers.ecb = { ...providers.ecb, load: async () => ecb() };
  ok(await dir.patch(`/finance/rate-sets/${main}`, { sources: ['frankfurter', 'ecb'] }));
  await settle();
  const usd = rateNow('USD', 'KZT')!;
  down = true;
  assert.match((await update()).error, /не ответил.*503/s);
  assert.equal(rateNow('USD', 'KZT'), usd, 'оба молчат: остался прежний курс');
  const cell = async () => (ok(await dir.get('/finance/rates')) as any).cells[main].USD;
  // Второй источник знает цены к евро, тенге в нём нет: пересчёт идёт через действующий курс евро.
  ecb = () => ({ in: 'EUR', prices: { USD: { rate: 1 / 1.07, asOf: DAY } } });
  await update();
  assert.equal((await cell()).source, 'Европейский центральный банк');
  assert.ok(Math.abs(rateNow('USD', 'KZT')! / (rateNow('EUR', 'KZT')! / 1.07) - 1) < 1e-9);
  down = false;
  const back = await update();
  assert.deepEqual([(await cell()).source, back.error], ['Центробанки мира, среднее', null], 'первый ожил и снова главный');
});

test('старый курс: возраст виден, финансисты узнают один раз, операции можно запретить', async () => {
  await t.sql`update rates set at = at - interval '60 hours', checked_at = checked_at - interval '60 hours'`;
  await t.sql.begin((tx) => ratesChanged(tx));
  await t.settle();
  const cell = (ok(await dir.get('/finance/rates')) as any).cells[main].USD;
  assert.ok(cell.hours >= 59.9 && cell.hours < 62, String(cell.hours));
  const told = async (c: Client) => (await t.sql`select text from notifications where user_id = ${c.id} and text like 'Курс %не обновляли%'`).length;
  await staleTick(t.sql, true);
  await staleTick(t.sql, true);
  assert.deepEqual([await told(fin), await told(dir), await told(ann)], [1, 1, 0]);

  const spend = () => t.sql.begin((tx) => postOperation(tx, { kind: 'expense', accountId: kzt, amount: 100, currency: 'USD', userId: null })) as unknown as Promise<string>;
  const kzt = await t.id('accounts', 'Счёт KZT');
  await spend();
  assert.equal((await fin.put('/finance/rate-rules', { maxAgeHours: 24, block: true })).status, 403);
  ok(await dir.put('/finance/rate-rules', { maxAgeHours: 24, block: true }));
  await assert.rejects(spend(), /старый: его не подтверждали 60 часов/);
  await t.sql.begin((tx) => postOperation(tx, { kind: 'expense', accountId: kzt, amount: 100, userId: null }));
  await update();
  await spend();
  assert.equal((await cellHours()) < 1, true);
});
const cellHours = async () => (ok(await dir.get('/finance/rates')) as any).cells[main].USD.hours as number;

test('валюту с деньгами не убрать, свободную убрать можно', async () => {
  const r = await dir.post('/finance/currencies/JPY/archive');
  assert.equal(r.status, 409);
  assert.match(JSON.stringify(r.body), /в операциях/);
  ok(await dir.post('/finance/currencies/ISK/archive'));
  assert.equal(currencyList().some((c) => c.code === 'ISK'), false);
  assert.deepEqual((ok(await dir.post('/finance/currencies', { codes: ['ISK'] })) as any).added, ['ISK']);
});
