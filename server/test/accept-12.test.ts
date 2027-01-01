// Приёмка, пункты 12 и 13. P2P-сделка проходит целиком: вторая сторона отвечает по ссылке, комиссия считается и попадает в доход.
// Сделка в USDT с оплатой в другой валюте: курс зафиксирован, новый курс её не меняет, операция попала на счёт в его валюте, общий итог верный. Любая пара из каталога пересчитывается.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { currencyCatalog } from '@crm/shared/currencies';
import { rateAtNow } from '../src/core/rates.ts';
import { loadFrankfurter, providers, ratesIdle } from '../src/modules/finance/providers.ts';
import { hire, mine, ok, request, shut, start, testApp, work, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let [seller, findir, finance]: Person[] = [];
let sets: Record<string, string> = {};
let deal = '';
const month = ourToday().slice(0, 7);
/** Сколько долларов стоит единица. У остальных валют каталога цена придумана, но постоянна. */
const PRICE: Record<string, number> = { USD: 1, USDT: 1.25, EUR: 1.6, GBP: 2 };
const price = (c: string) => PRICE[c] ?? 1 + (c.charCodeAt(0) * 7 + c.charCodeAt(1) * 3 + c.charCodeAt(2)) / 100;
const source = async (path: string) => {
  const q = new URLSearchParams(path.split('?')[1]);
  const quotes = q.get('quotes')?.split(',') ?? currencyCatalog().map((c) => c.code).filter((c) => c !== q.get('base'));
  return { status: 200, text: JSON.stringify(quotes.map((quote) => ({ date: ourToday(), base: q.get('base'), quote, rate: Number((price(q.get('base')!) / price(quote)).toPrecision(12)) }))) };
};
before(async () => {
  t = await testApp();
  providers.frankfurter = { ...providers.frankfurter, load: (codes, main, exact) => loadFrankfurter(codes, main, exact, source) };
  [seller, findir, finance] = [await hire(t, 'Менеджер Сделок', ['sales'], 'Команда 1'), await hire(t, 'Финдиректор', ['findir']), await hire(t, 'Финансист', ['finance'])];
  await ok(findir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  await ratesIdle();
  await t.settle();
  sets = Object.fromEntries((await ok(findir.get('/finance/rates'))).sets.map((s: any) => [s.name, s.id]));
  // Продаём на 10% дороже биржи, покупаем на 10% дешевле.
  await ok(findir.patch(`/finance/rate-sets/${sets['Продажа']}`, { markup: 10 }));
  await ok(findir.patch(`/finance/rate-sets/${sets['Покупка']}`, { markup: -10 }));
  await t.settle();
  deal = await t.id('processes', 'p2p_deal');
});
after(() => t.close());

const linkOf = async (id: string) => (await request(seller, id)).now.find((x) => x.link)!.link!.split('/').at(-1)!;
/** Вторая сторона: ни входа, ни куки, только ссылка. */
const outside = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const x = await t.app.inject({ method, url: `/api${url}`, ...(payload ? { payload } : {}) });
  return { status: x.statusCode, body: x.json() };
};
const income = async (name = 'Комиссия за сделки') => (await ok(finance.get(`/finance/cashflow?from=${month}&to=${month}`))).rows.find((r: any) => r.name === name)?.total ?? 0;
const setRate = async (code: string, rate: string) => {
  await ok(findir.put('/finance/rates', { setId: sets['Основной'], code, rate, sure: true }));
  await t.settle();
};

test('пункт 12: сделка от кнопки до дохода, вторая сторона отвечает по ссылке', async () => {
  const id = await start(seller, deal, { p2_side: 'sell', p2_from: 'USDT', p2_sum: '1000', p2_to: 'EUR', p2_fee: '2', p2_partner: 'Борис', p2_details: 'Карта банка, оканчивается на 0042' });
  // 1000 USDT = 1250 $ = 781,25 €, плюс наценка 10% = 859,375 €. Комиссия 2% = 17,19 €.
  const r = await request(seller, id);
  assert.deepEqual([r.data.p2_total, r.data.p2_commission, r.data.p2_pay], [85_938, 1719, 87_657], JSON.stringify([r.error, r.log.map((l) => l.text)]));

  const token = await linkOf(id);
  const page = (await outside('GET', `/x/${token}`)).body;
  assert.equal(page.mode, 'fill');
  assert.match(page.title + page.about, /876,57/, 'сумма к оплате видна второй стороне');
  assert.match(page.title + page.about, /0042/, 'и куда платить');
  assert.deepEqual(page.form.map((f: any) => f.name), ['Оплата', 'Чек', 'Комментарий']);
  // Чужого на странице нет: ни курса, ни комиссии, ни имён сотрудников.
  assert.doesNotMatch(JSON.stringify(page), /Менеджер Сделок|Наша комиссия|17,19|p2_commission/);
  assert.equal((await outside('POST', `/x/${token}`, { data: {} })).status, 400, 'без ответа об оплате не отправить');
  assert.equal((await outside('POST', `/x/${token}`, { data: { p2_state: 'paid', p2_note: 'Перевёл' } })).status, 200);
  await t.settle();
  // Ссылка после ответа закрыта: второй ответ ничего не меняет.
  assert.notEqual((await outside('POST', `/x/${token}`, { data: { p2_state: 'problem' } })).status, 200);
  assert.ok(['closed', undefined].includes((await outside('GET', `/x/${token}`)).body.mode));

  assert.equal(await income(), 0, 'пока деньги не проверены, дохода нет');
  await work(t, seller, id, { p2_got: 'yes' });
  const done = await request(seller, id);
  assert.deepEqual([done.status, done.data.p2_state], ['done', 'paid'], done.error ?? '');
  // Счёт в долларах: 17,19 € × 1,6 = 27,504 $.
  assert.equal(await income(), 2750);
  const [op] = (await ok(finance.get('/finance/operations'))).items;
  assert.deepEqual([op.kind, op.amount, op.origAmount, op.origCurrency], ['income', 2750, 1719, 'EUR'], JSON.stringify(op));
});

test('покупаем: платит не вторая сторона, а мы, комиссию удерживаем, и заявка не закроется, пока не заплатили', async () => {
  const before = await income();
  const id = await start(seller, deal, { p2_side: 'buy', p2_from: 'USDT', p2_sum: '1000', p2_to: 'EUR', p2_fee: '2', p2_partner: 'Вера', p2_details: 'Кошелёк 0x77' });
  // 1000 USDT по 1,125 $ = 1125 $ = 703,125 €. Себе 2%, это 14,06 €, второй стороне 689,07 €.
  const r = await request(seller, id);
  assert.deepEqual([r.data.p2_total, r.data.p2_commission, r.data.p2_give, r.data.p2_pay], [70_313, 1406, 68_907, undefined], r.error ?? '');
  const token = await linkOf(id);
  const page = (await outside('GET', `/x/${token}`)).body;
  assert.match((page.title + page.about).replace(/\s/g, ' '), /1 000 USDT.*0x77.*689,07/, 'переводит USDT на наш кошелёк и видит, сколько получит');
  await outside('POST', `/x/${token}`, { data: { p2_state: 'paid' } });
  await t.settle();
  await work(t, seller, id, { p2_got: 'yes' });
  assert.equal((await request(seller, id)).status, 'active', 'мы ещё не заплатили');
  assert.match((await request(seller, id)).now[0].text.replace(/\s/g, ' '), /689,07/);
  await work(t, seller, id, {});
  assert.equal((await request(seller, id)).status, 'done');
  assert.equal(await income() - before, 2250, '14,06 € × 1,6 = 22,496 $');
});

test('наценка работает в нашу пользу, какая бы валюта ни была основной', async () => {
  const total = async (side: string, from: string, to: string) => (await request(seller, await start(seller, deal, { p2_side: side, p2_from: from, p2_sum: '1000', p2_to: to, p2_fee: '0', p2_partner: 'Проба', p2_details: '-' }))).data.p2_total;
  // Биржа: 1000 $ = 625 €, 1000 € = 1600 $, 1000 USDT = 781,25 €. Продаём дороже биржи, покупаем дешевле.
  assert.deepEqual([await total('sell', 'USD', 'EUR'), await total('buy', 'USD', 'EUR')], [69_444, 56_818]);
  assert.deepEqual([await total('sell', 'EUR', 'USD'), await total('buy', 'EUR', 'USD')], [176_000, 144_000]);
  assert.deepEqual([await total('sell', 'USDT', 'EUR'), await total('buy', 'USDT', 'EUR')], [85_938, 70_313]);
});

test('спор решает тимлид: отменённая сделка дохода не даёт', async () => {
  const boss = await hire(t, 'Тимлид', ['lead'], 'Команда 1');
  await ok(t.admin.patch(`/teams/${await t.id('teams', 'Команда 1')}`, { leadId: boss.id }));
  const before = await income();
  const id = await start(seller, deal, { p2_side: 'sell', p2_from: 'USDT', p2_sum: '500', p2_to: 'EUR', p2_fee: '2', p2_partner: 'Глеб', p2_details: 'Счёт' });
  await outside('POST', `/x/${await linkOf(id)}`, { data: { p2_state: 'paid' } });
  await t.settle();
  await work(t, seller, id, { p2_got: 'no' });
  assert.equal((await mine(seller, id)).length, 0, 'сам менеджер спор не решает');
  await work(t, boss, id, { p2_verdict: 'stop', p2_reason: 'Денег нет' });
  const r = await request(seller, id);
  assert.deepEqual([r.status, r.result, await income()], ['failed', 'Сделка отменена', before]);
});

test('пункт 13: курс сделки зафиксирован, новый курс её не меняет, операция на счёте в валюте счёта, итог верный', async () => {
  const [incomeBefore, balance] = [await income(), async () => (await ok(finance.get('/finance/accounts'))).find((a: any) => a.name === 'Основной')];
  const was = (await balance()).balance;
  const id = await start(seller, deal, { p2_side: 'sell', p2_from: 'USDT', p2_sum: '200', p2_to: 'GBP', p2_fee: '5', p2_partner: 'Дарья', p2_details: 'Счёт' });
  // 200 USDT = 250 $ = 125 £, с наценкой 137,50 £, комиссия 6,88 £ (6,875).
  const fixed = await request(seller, id);
  assert.deepEqual([fixed.data.p2_total, fixed.data.p2_commission], [13_750, 688]);
  const used = fixed.data.p2_used;
  // Пока вторая сторона думает, курсы изменились вдвое.
  await setRate('USDT', '2.5');
  await setRate('GBP', '1.9');
  await outside('POST', `/x/${await linkOf(id)}`, { data: { p2_state: 'paid' } });
  await t.settle();
  await work(t, seller, id, { p2_got: 'yes' });
  const done = await request(seller, id);
  assert.deepEqual([done.status, done.data.p2_total, done.data.p2_commission, done.data.p2_used], ['done', 13_750, 688, used], 'сделка осталась при своём курсе');
  // Операция записана сегодняшним курсом фунта: 6,88 × 1,9 = 13,072 $.
  const [op] = (await ok(finance.get('/finance/operations'))).items;
  assert.deepEqual([op.amount, op.origAmount, op.origCurrency], [1307, 688, 'GBP']);
  const account = await balance();
  assert.deepEqual([account.currency, account.balance - was, (await income()) - incomeBefore], ['USD', 1307, 1307], 'счёт и отчёт сошлись');

  // Проведённая операция от следующего курса тоже не меняется, а новая сделка идёт по новому.
  await setRate('GBP', '4');
  assert.deepEqual([(await balance()).balance - was, (await income()) - incomeBefore], [1307, 1307]);
  const next = await request(seller, await start(seller, deal, { p2_side: 'sell', p2_from: 'USDT', p2_sum: '200', p2_to: 'GBP', p2_fee: '5', p2_partner: 'Елена', p2_details: 'Счёт' }));
  assert.equal(next.data.p2_total, 13_750, '200 × 2,5 / 4 × 1,1');
  assert.notEqual(next.data.p2_used, 0);
});

test('любая пара из каталога пересчитывается, в обе стороны и без потерь', async () => {
  const all = currencyCatalog().map((c) => c.code);
  assert.ok(all.length >= 199, `в каталоге ${all.length}`);
  await ok(findir.post('/finance/currencies', { codes: all }));
  await t.settle();
  await ratesIdle();
  await t.settle();
  const wrong: string[] = [];
  let pairs = 0;
  for (const a of all) for (const b of all) {
    if (a === b) continue;
    pairs++;
    const [there, back] = [rateAtNow(a, b, null).rate, rateAtNow(b, a, null).rate];
    if (!there || !back || Math.abs(there * back - 1) > 1e-6) wrong.push(`${a} → ${b}: ${there}, ${back}`);
  }
  console.log(`валют ${all.length}, пар ${pairs}`);
  assert.deepEqual(wrong.slice(0, 10), []);
  // Тем же путём, что калькулятор на экране: каждая валюта участвует, точность у каждой своя.
  for (const [i, from] of all.entries()) {
    const to = all[(i * 37 + 11) % all.length];
    if (from === to) continue;
    const r = await seller.post('/finance/convert', { amount: '1000', from, to });
    assert.equal(r.status, 200, `${from} → ${to}: ${JSON.stringify(r.body)}`);
    assert.ok(Number.isInteger(r.body.amount) && r.body.amount >= 0, `${from} → ${to}: ${r.body.amount}`);
  }
  await shut(seller.put('/finance/rates', { setId: sets['Основной'], code: 'EUR', rate: '9', sure: true }), 'менеджер курс не меняет');
});
