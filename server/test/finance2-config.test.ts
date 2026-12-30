import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { currencyCatalog } from '@crm/shared/currencies';
import { currencyList, mainCurrency } from '@crm/shared/money';
import { testApp, type TestApp } from './helpers.ts';
import { rateRules } from '../src/core/rates.ts';

let [a, b]: TestApp[] = [];
const PARTS = ['roles', 'rights', 'currencies', 'money', 'rateSets', 'rateRules', 'companyFields', 'companies', 'accounts', 'categories', 'payroll', 'deductions'];
const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const read = async (t: TestApp) => Object.fromEntries(Object.entries((ok(await t.admin.post('/config/export')) as any).parts).filter(([k]) => PARTS.includes(k))) as any;
const plan = async (t: TestApp, body: object) => ok(await t.admin.post('/config/plan', body)) as any;
const apply = async (t: TestApp, body: object) => {
  const p = await plan(t, body);
  assert.deepEqual(p.problems, []);
  return ok(await t.admin.post('/config/apply', { ...body, stamp: p.stamp })) as any;
};
const doc = (parts: object, remove?: string[]) => ({ doc: { version: 1, parts, ...(remove ? { remove } : {}) } });

before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
});
after(async () => {
  await a?.close();
  await b?.close();
});

test('валюты, компании, аванс, удержания и права переносятся на пустую систему, повтор ничего не меняет', async () => {
  const c = a.admin;
  ok(await c.put('/finance/main', { currency: 'JPY' }));
  ok(await c.post('/finance/currencies', { codes: ['KWD', 'GBP', 'KZT', 'ETH'] }));
  ok(await c.post('/finance/currencies', { code: 'BALL', name: 'Баллы', symbol: 'б', digits: 0, peg: { base: 'KWD', rate: '0,01' } }));
  ok(await c.patch('/finance/currencies/GBP', { name: 'Фунты', symbol: 'GB' }));
  ok(await c.put('/finance/rate-rules', { maxAgeHours: 12, block: true }));
  ok(await c.put('/finance/company-fields', { fields: [{ id: 'tax_id', name: 'БИН', type: 'text' }, { id: 'founded', name: 'Основана', type: 'date' }] }));
  const [{ id: main }] = await a.sql`select id from companies where main`;
  ok(await c.patch(`/finance/companies/${main}`, { name: 'Альфа', data: { tax_id: '123' } }));
  const beta = ok(await c.post('/finance/companies', { name: 'Бета', data: { founded: '2020-02-03' } })).id;
  const account = ok(await c.post('/finance/accounts', { name: 'Счёт Беты', currency: 'KWD', companyId: beta })).id;
  ok(await c.patch(`/finance/companies/${beta}`, { payAccountId: account, main: true }));
  ok(await c.put('/finance/payroll-settings', { advance: { mode: 'fixed', amount: '12,345', currency: 'KWD', day: 10 } }));
  const person = await a.user({ roles: ['junior'] });
  ok(await c.post('/finance/deductions', { name: 'Личный долг', amount: 100, scope: 'user', userId: person.id }));
  ok(await c.post('/finance/deductions', { name: 'Налог', percent: '13', from: '2027-01' }));
  ok(await c.post('/finance/deductions', { name: 'Фонд', kind: 'contribution', amount: '1,5', currency: 'KWD', companyId: beta, scope: 'role', roleId: await a.id('roles', 'lead'), categoryId: await a.id('categories', 'Прочие расходы') }));
  ok(await c.put('/grants', { roleId: await a.id('roles', 'finance'), object: 'companies', objectId: '*', rights: { only: [beta] } }));

  const from = await read(a);
  assert.deepEqual([from.currencies.JPY, from.currencies.GBP, from.currencies.BALL], [{}, { name: 'Фунты', symbol: 'GB' }, { name: 'Баллы', symbol: 'б', digits: 0, peg: { base: 'KWD', rate: 0.01 } }], 'из каталога ничего не повторяется');
  assert.deepEqual([from.companies.main.primary, from.companies.beta], [false, { name: 'Бета', primary: true, details: { tax_id: null, founded: '2020-02-03' }, payAccount: `accounts.${Object.keys(from.accounts).find((k) => from.accounts[k].name === 'Счёт Беты')}` }]);
  assert.deepEqual(from.payroll.advance, { mode: 'fixed', percent: 40, amount: 12.345, currency: 'KWD', day: 10 });
  assert.deepEqual([Object.values<any>(from.deductions).map((d) => [d.name, d.amount, d.role, d.company]), from.rights.finance.companies, from.rights.findir.companies], [[['Налог', null, null, null], ['Фонд', 1.5, 'roles.lead', 'companies.beta']], ['companies.beta'], null]);
  assert.ok(!JSON.stringify(from).includes('Личный долг'));

  // Права ссылаются на базы и процессы, поэтому сначала целиком уходит вся система.
  const whole = ok(await a.admin.post('/config/export')) as any;
  await apply(b, { doc: whole, publish: true });
  assert.deepEqual(await read(b), from);
  assert.deepEqual([mainCurrency(), rateRules()], ['JPY', { maxAgeHours: 12, block: true }]);
  const again = await plan(b, { doc: ok(await a.admin.post('/config/export')), publish: true });
  assert.deepEqual([again.changes, again.problems], [[], []]);
});

test('все валюты каталога включаются одним документом; прежний документ с названиями значит то же самое', async () => {
  const all = Object.fromEntries(currencyCatalog().map((x) => [x.code, {}]));
  const p = await plan(b, doc({ currencies: all }));
  assert.deepEqual([p.problems, p.changes.length > 180], [[], true]);
  assert.ok(currencyList().length < 20, 'сравнение ничего не включило и в памяти');
  await apply(b, doc({ currencies: all }));
  assert.ok(currencyList().length >= currencyCatalog().length);
  assert.deepEqual((await plan(b, doc({ currencies: { USD: { name: 'Доллар США', symbol: '$', digits: 2 }, JPY: { digits: 0 } } }))).changes, []);
  const [bad] = (await plan(b, doc({ currencies: { NEWC: {} } }))).problems;
  assert.match(bad.text, /нужно название|Напишите название/);
  await apply(b, doc({}, ['currencies.ISK']));
  assert.equal(currencyList().some((x) => x.code === 'ISK'), false);
});

test('основная компания ровно одна, порядок удержаний не трогает личные, ошибки понятны', async () => {
  assert.match(JSON.stringify((await plan(a, doc({ companies: { main: { primary: true } } }))).problems), /Основная компания может быть только одна/);
  assert.match(JSON.stringify((await plan(a, doc({ companies: { beta: { details: { inn: '1' } } } }))).problems), /реквизита inn нет/);
  const { deductions } = await read(a);
  const [x, y] = Object.keys(deductions);
  await apply(a, doc({ deductions: { [y]: deductions[y], [x]: deductions[x] } }));
  assert.deepEqual((await a.sql`select name from deductions order by position`).map((d) => d.name), ['Личный долг', 'Фонд', 'Налог']);
  const p = await plan(a, doc({ rights: { finance: { companies: null } } }));
  assert.match(JSON.stringify([p.changes, p.warnings]), /Увидит финансы всех компаний/);
  await apply(a, doc({ companies: { main: { primary: true }, beta: { primary: false } } }));
  assert.equal((await a.sql`select name from companies where main`)[0].name, 'Альфа');
});
