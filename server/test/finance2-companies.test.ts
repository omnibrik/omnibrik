import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { MONEY_CAPS } from '@crm/shared/rights';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ourCompany } from '../src/core/companies.ts';
import { ratesChanged } from '../src/core/rates.ts';
import { createRow } from '../src/core/rows.ts';

let t: TestApp;
let [boss, checker, alpha, ann, bob]: Client[] = [];
let [main, beta, mainAccount, betaAccount, betaEuro, staff, rent]: string[] = [];
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const M = '2026-11';
/** Роль со всеми правами на деньги, но только этих компаний. */
const role = async (name: string, companies: string[] | null): Promise<string> => {
  const id = ok(await t.admin.post('/roles', { name, color: 'green', about: '' })).id as string;
  for (const cap of MONEY_CAPS) ok(await t.admin.put('/grants', { roleId: id, object: 'cap', objectId: cap, rights: true }));
  if (companies) ok(await t.admin.put('/grants', { roleId: id, object: 'companies', objectId: '*', rights: { only: companies } }));
  return id;
};
const withRole = async (roleId: string, name: string): Promise<Client> => {
  const c = await t.user({ roles: [], name });
  await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${roleId})`;
  return c;
};
const op = (o: object) => boss.post('/finance/operations', { date: `${M}-10`, ...o });
const sheets = async (url: string, c: Client) => {
  const r = await t.app.inject({ url: `/api${url}`, headers: { cookie: c.cookie } });
  if (!String(r.headers['content-type']).includes('spreadsheet')) return { status: r.statusCode, text: r.body };
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(r.rawPayload as never);
  return { status: r.statusCode, text: JSON.stringify(book.worksheets.map((s) => [s.name, s.getSheetValues()])) };
};

before(async () => {
  t = await testApp();
  ok(await t.admin.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  await t.sql.begin(async (tx) => {
    await tx`insert into rates (set_id, code, rate, at) select id, 'EUR', 1.1, '2026-10-01T00:00:00Z' from rate_sets where key = 'main'`;
    await ratesChanged(tx);
  });
  await t.settle();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })})`;
  staff = await t.id('bases', 'staff');
  main = (await t.sql`select id from companies where main`)[0].id;
  rent = await t.id('categories', 'Прочие расходы');
  boss = await withRole(await role('Финансы группы', null), 'Главный');
  checker = await withRole(await role('Проверка группы', null), 'Проверяющий');
  [ann, bob] = [await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Борис из Беты' })];
  for (const [c, name, rate] of [[ann, 'Анна', '1000'], [bob, 'Борис из Беты', '2000']] as const) await t.sql.begin((tx) => createRow(tx, staff, { st_name: name, st_status: 'works', st_user: c.id, st_rate: rate }, { userId: null }));
});
after(() => t.close());

test('пока компания одна, ответы прежние; старое относится к основной', async () => {
  mainAccount = ok(await boss.post('/finance/accounts', { name: 'Счёт Альфы', currency: 'USD', opening: 10_000 })).id;
  const [a] = await t.sql`select company_id from accounts where id = ${mainAccount}`;
  assert.equal(a.company_id, main);
  const s = ok(await boss.get(`/finance/payrolls/${M}`));
  assert.deepEqual([s.sheets, s.companyId], [null, main]);
  assert.equal(ok(await ann.get('/directory')).companies.length, 1);
});

test('реквизиты своими полями, основная меняется, документы берут our.*', async () => {
  ok(await boss.put('/finance/company-fields', { fields: [{ id: 'tax_id', name: 'БИН', type: 'text' }, { id: 'founded', name: 'Дата регистрации', type: 'date' }] }));
  assert.equal((await boss.put('/finance/company-fields', { fields: [{ id: 'name', name: 'Имя', type: 'text' }] })).status, 400);
  ok(await boss.patch(`/finance/companies/${main}`, { name: 'Альфа', data: { tax_id: '123456789012' } }));
  beta = ok(await boss.post('/finance/companies', { name: 'Бета', data: { tax_id: '999', founded: '2020-02-03' } })).id;
  assert.equal((await boss.post('/finance/companies', { name: 'бета' })).status, 409, 'две с одним названием нельзя');
  const our = await ourCompany(t.sql);
  assert.deepEqual([our.id, our.name, our.data], [main, 'Альфа', { tax_id: '123456789012', name: 'Альфа' }]);
  assert.deepEqual((await ourCompany(t.sql, beta)).data, { tax_id: '999', founded: '2020-02-03', name: 'Бета' });

  // Уведомление в процессе печатает реквизиты компании, выбранной в форме, а без выбора основной.
  const { id } = ok(await t.admin.post('/processes', { name: 'Реквизиты', kindId: await t.id('process_kinds', 'finance') }));
  const def = { start: { kind: 'button' }, title: 'Реквизиты', teams: null, form: [{ id: 'who', name: 'Компания', type: 'text', pick: 'company' }], steps: [{ id: 'n1', kind: 'notify', who: { kind: 'user', userId: ann.id }, text: 'Плательщик {{our.name}}, БИН {{our.tax_id}}' }] };
  const { rev } = ok(await t.admin.put(`/processes/${id}/draft`, { def, rev: 1 }));
  ok(await t.admin.post(`/processes/${id}/publish`, { rev }));
  for (const who of [null, beta]) ok(await t.admin.post(`/processes/${id}/start`, { data: who ? { who } : {} }));
  await t.settle();
  const texts = (await t.sql`select text from notifications where text like 'Плательщик%' order by text`).map((n) => n.text);
  assert.deepEqual(texts, ['Плательщик Альфа, БИН 123456789012', 'Плательщик Бета, БИН 999']);
});

test('перевод между своими компаниями не доход и не расход, но виден в отчёте каждой', async () => {
  betaAccount = ok(await boss.post('/finance/accounts', { name: 'Счёт Беты', currency: 'USD', opening: 50_000, companyId: beta })).id;
  betaEuro = ok(await boss.post('/finance/accounts', { name: 'Евро Беты', currency: 'EUR', opening: 0, companyId: beta })).id;
  assert.equal((await boss.post('/finance/accounts', { name: 'счёт беты', currency: 'USD', companyId: beta })).status, 409);
  for (const companyId of [main, beta]) ok(await boss.post('/finance/accounts', { name: 'Касса', currency: 'USD', companyId }));
  ok(await op({ kind: 'expense', accountId: mainAccount, amount: 100, categoryId: rent }));
  ok(await op({ kind: 'expense', accountId: betaAccount, amount: '7771,23', categoryId: rent, comment: 'Аренда Беты' }));
  ok(await op({ kind: 'transfer', accountId: mainAccount, toAccountId: betaEuro, amount: 1100, comment: 'Заём' }));
  const flow = async (company?: string) => ok(await boss.get(`/finance/cashflow?from=${M}&to=${M}${company ? `&company=${company}` : ''}`));
  const all = await flow();
  assert.deepEqual([all.income, all.expense, all.between], [[0], [787_123], null], 'в общем итоге перевода нет');
  const [a, b] = [await flow(main), await flow(beta)];
  assert.deepEqual([a.expense, a.between], [[10_000], { arrived: [0], sent: [110_000] }]);
  assert.deepEqual([b.expense, b.between], [[777_123], { arrived: [110_000], sent: [0] }]);
  assert.equal(b.currencies.find((c: any) => c.currency === 'EUR').closing[0], 100_000, '1100 $ по 1,1');
  const total = async (company?: string) => ok(await boss.get(`/finance/overview${company ? `?company=${company}` : ''}`)).total.main;
  assert.equal(await total(), (await total(main)) + (await total(beta)));

  // Бюджет у каждой свой, вместе складывается.
  assert.equal((await boss.put('/finance/budget', { month: M, categoryId: rent, amount: 500 })).status, 400, 'нужно сказать, чей план');
  ok(await boss.put('/finance/budget', { month: M, categoryId: rent, amount: 500, company: main }));
  ok(await boss.put('/finance/budget', { month: M, categoryId: rent, amount: '7000,99', company: beta }));
  const plan = async (q = '') => ok(await boss.get(`/finance/budget?month=${M}${q}`)).items.find((c: any) => c.id === rent);
  assert.deepEqual([(await plan()).plan, (await plan(`&company=${main}`)).plan, (await plan(`&company=${beta}`)).fact], [750_099, 50_000, 777_123]);
});

test('ведомость: каждому платит своя компания со своего счёта, есть общий итог', async () => {
  ok(await boss.post('/finance/pay-companies', { userId: bob.id, companyId: beta, from: M }));
  const { ids } = ok(await boss.post('/finance/payrolls', { month: M }));
  assert.equal(ids.length, 2);
  const all = ok(await boss.get(`/finance/payrolls/${M}`));
  assert.deepEqual([all.sheets.map((s: any) => [s.companyId, s.people.map((p: any) => p.userId), s.total]), all.total], [[[main, [ann.id], 100_000], [beta, [bob.id], 200_000]], 300_000]);
  // Премия человеку Беты попадает в ведомость Беты.
  ok(await boss.post('/finance/accruals', { userId: bob.id, kind: 'bonus', amount: 50, month: M, comment: 'Премия Беты' }));
  const of = async (company: string) => ok(await boss.get(`/finance/payrolls/${M}?company=${company}`));
  assert.deepEqual([(await of(beta)).total, (await of(main)).total], [205_000, 100_000]);
  const id = (await of(beta)).payroll.id;
  ok(await boss.post(`/finance/payrolls/${id}/review`));
  ok(await checker.post(`/finance/payrolls/${id}/approve`, { rev: (await of(beta)).payroll.rev }));
  assert.match(JSON.stringify((await boss.post(`/finance/payrolls/${id}/pay`, { accountId: mainAccount })).body), /со счёта той компании/);
  ok(await boss.post(`/finance/payrolls/${id}/pay`, { accountId: betaAccount }));
  const [o] = await t.sql`select o.amount, a.company_id from operations o join accounts a on a.id = o.account_id order by o.no desc limit 1`;
  assert.deepEqual([o.amount, o.company_id], [205_000, beta]);
  assert.equal((await boss.post('/finance/pay-companies', { userId: bob.id, companyId: main, from: M })).status, 409, 'ноябрь уже выплачен');
  // Смена с декабря: открытая ведомость сама отпускает человека.
  ok(await boss.post('/finance/payrolls', { month: '2026-12' }));
  ok(await boss.post('/finance/pay-companies', { userId: bob.id, companyId: main, from: '2026-12' }));
  const dec = ok(await boss.get('/finance/payrolls/2026-12'));
  assert.deepEqual(dec.sheets.map((s: any) => s.people.length), [2, 0]);
  ok(await boss.post('/finance/pay-companies', { userId: bob.id, companyId: beta, from: '2026-12' }));
});

test('процессы платят каждую ведомость со счёта её компании', async () => {
  const { getAction } = await import('../src/core/actions.ts');
  await t.sql`update payrolls set month = (month - interval '6 years')::date`;
  const [request] = await t.sql`select id, process_id from requests limit 1`;
  const ctx = { requestId: request.id, processId: request.process_id, stepId: 's', starterId: boss.id, teamId: null };
  const run = (id: string, inputs: object) => t.sql.begin((tx) => getAction(id)!.run(tx, inputs as never, ctx)) as unknown as Promise<any>;
  const made = await run('payroll.create', { month: '2026-10-15' });
  assert.deepEqual([made.payrollId.split(',').length, made.total], [1, 300_000], 'в октябре всем платила Альфа');
  const nov = await run('payroll.create', { month: '2026-11-15' });
  assert.deepEqual([nov.payrollId.split(',').length, nov.total], [2, 300_000]);
  await t.sql`insert into tasks (request_id, step_id, title, kind, status, done_by, done_at) select ${request.id}, 'x', 'Утвердить', 'approval', 'done', ${checker.id}, now()`;
  await run('payroll.approve', { payrollId: nov.payrollId });
  await assert.rejects(run('payroll.pay', { payrollId: nov.payrollId, accountId: mainAccount }), /Сотруднику платит компания «Бета»/);
  assert.equal((await t.sql`select count(*) as n from payrolls where status = 'paid' and month = '2026-11-01'`)[0].n, 0, 'не прошла одна, не прошла и другая');
  assert.equal((await boss.patch(`/finance/companies/${beta}`, { payAccountId: mainAccount })).status, 400);
  ok(await boss.patch(`/finance/companies/${beta}`, { payAccountId: betaAccount }));
  const paid = await run('payroll.pay', { payrollId: nov.payrollId, accountId: mainAccount });
  assert.equal(paid.operationId.split(',').length, 2);
  const ops = await t.sql`select a.company_id, o.amount from operations o join accounts a on a.id = o.account_id order by o.no desc limit 2`;
  assert.deepEqual(ops.map((o) => [o.company_id, o.amount]).sort(), [[main, 100_000], [beta, 200_000]].sort());
});

test('роль одной компании не видит другую ни в одном маршруте', async () => {
  // Бета наполнена: удержание, аванс, ведомость, схема оплаты. Все её суммы и названия узнаваемы.
  ok(await boss.post('/finance/deductions', { name: 'Сбор Беты', percent: '3,33', companyId: beta }));
  ok(await boss.post('/finance/deductions', { name: 'Долг Бориса', amount: '88,77', scope: 'user', userId: bob.id }));
  const scheme = ok(await boss.post('/finance/pay-schemes', { name: 'Оклад', monthly: true, hourly: false })).id;
  ok(await boss.post('/finance/pay-terms', { userId: bob.id, schemeId: scheme, from: '2027-02-01' }));
  const [request] = await t.sql`select id from requests limit 1`;
  const { giveAdvance } = await import('../src/modules/finance/advances.ts');
  await t.sql.begin((tx) => giveAdvance(tx, { userId: bob.id, amount: 33_377, currency: 'USD', accountId: mainAccount, requestId: request.id, by: null }));
  ok(await boss.post('/finance/payrolls', { month: '2026-12', company: beta }));

  const alphaRole = await role('Финансы Альфы', [main]);
  // Единую настройку выгружает тот, кому открыты настройки: чужих компаний и счетов в ней тоже нет.
  ok(await t.admin.put('/grants', { roleId: alphaRole, object: 'cap', objectId: 'settings', rights: true }));
  alpha = await withRole(alphaRole, 'Бухгалтер Альфы');
  const sheet = (await t.sql`select id from payrolls where company_id = ${beta} and month = '2026-12-01'`)[0].id;
  const mine = (await t.sql`select id from payrolls where company_id = ${main} and month = '2026-11-01'`)[0].id;
  const month = `from=2020-01&to=2021-12`;
  // Каждый маршрут чтения финансов: подставленные адреса и право видеть только своё.
  const GET: Record<string, string[]> = {
    '/finance/advances': [''], '/finance/accounts': [''], '/finance/categories': [''], '/finance/projects': [''], '/finance/months': [''], '/finance/companies': [''], '/finance/pay-companies': [''],
    '/finance/currencies': [''], '/finance/currencies/:code': ['/finance/currencies/USD'], '/finance/rate-rules': [''], '/finance/rates': [''], '/finance/rates/history': ['/finance/rates/history?code=EUR&from=2026-10-01&to=2026-12-01'], '/finance/pairs': [''], '/finance/rate-sources': [''],
    '/finance/deductions': [''], '/finance/operations': ['/finance/operations', '/finance/operations?text=Беты', `/finance/operations?categoryId=${rent}`], '/finance/operations/export': [''],
    '/finance/pay-schemes': [''], '/finance/pay-terms': [''], '/finance/payroll-settings': [''], '/finance/mine': [''],
    '/finance/payrolls': [''], '/finance/payrolls/:month': ['/finance/payrolls/2026-12', '/finance/payrolls/2026-11', '/finance/payrolls/2020-11'], '/finance/payrolls/:month/export': ['/finance/payrolls/2026-11/export'], '/finance/payrolls/:id/people/:userId': [`/finance/payrolls/${mine}/people/${ann.id}`],
    '/finance/payrolls/:id/people/:userId/slip': [], '/finance/mine/:id/slip': [],
    '/finance/budget': [`/finance/budget?month=${M}`], '/finance/cashflow': [`/finance/cashflow?from=${M}&to=2026-12`, `/finance/cashflow?${month}&by=team`], '/finance/cashflow/export': [`/finance/cashflow/export?from=${M}&to=2026-12`], '/finance/overview': [''],
  };
  const dir = new URL('../src/modules/finance/', import.meta.url);
  const known = readdirSync(dir).flatMap((f) => [...readFileSync(new URL(f, dir), 'utf8').matchAll(/app\.get\('([^']+)'/g)].map((m) => m[1]));
  assert.deepEqual(known.filter((r) => !(r in GET)), [], 'новый маршрут чтения нужно добавить в эту проверку');
  // Название перевода «Заём» общее, а чужой счёт, сумма прихода и всё остальное узнаваемы.
  const FOREIGN = [/Бет/, /Борис/, new RegExp(beta), new RegExp(betaAccount), new RegExp(betaEuro), new RegExp(bob.id), /777123|7771[.,]23/, /33377/, /8877/, /205000/, /700099/];
  let checked = 0;
  for (const [route, urls] of Object.entries(GET)) {
    for (const url of urls.map((u) => u || route)) {
      const all = await sheets(url, boss);
      const own = await sheets(url, alpha);
      assert.deepEqual([all.status, own.status], [200, 200], `${url} ${own.text.slice(0, 200)}`);
      for (const x of FOREIGN) assert.ok(!x.test(own.text), `${url}: ${x} в ${own.text.match(new RegExp(`.{0,80}${x.source}.{0,40}`))?.[0]}`);
      if (FOREIGN.some((x) => x.test(all.text))) checked++;
    }
  }
  assert.ok(checked >= 14, `чужое было что прятать в ${checked} маршрутах`);
  for (const [url, text] of [['/directory', JSON.stringify(ok(await alpha.get('/directory')).accounts) + JSON.stringify(ok(await alpha.get('/directory')).companies)], ['/config/export', JSON.stringify(ok(await alpha.post('/config/export')))]]) for (const x of FOREIGN.slice(0, 6)) assert.ok(!x.test(text), `${url}: ${x}`);

  // Прямые запросы к чужому: отказ, и ничего не меняется.
  const state = async () => JSON.stringify(await t.sql`select (select count(*) from operations) as o, (select json_agg(x order by x.id) from (select id, status, rev from payrolls) x) as p, (select json_agg(c order by c.id) from companies c) as c, (select json_agg(a order by a.id) from accounts a) as a, (select json_agg(d order by d.id) from deductions d) as d, (select json_agg(b) from budgets b) as b, (select count(*) from accruals) as n, (select count(*) from pay_terms) as t, (select json_agg(p) from pay_companies p) as pc, (select json_agg(v order by v.id) from advances v) as v`);
  const was = await state();
  const foreignOp = (await t.sql`select id from operations where account_id = ${betaAccount} order by no limit 1`)[0].id;
  const loan = (await t.sql`select id from operations where kind = 'transfer'`)[0].id;
  const [advance] = await t.sql`select id from advances`;
  const ded = await t.sql`select id, name from deductions order by name`;
  const accrual = (await t.sql`select id from accruals where user_id = ${bob.id} limit 1`)[0].id;
  const term = (await t.sql`select id from pay_terms`)[0].id;
  const deny: [string, Promise<{ status: number; body: unknown }>][] = [
    ...['/finance/operations', '/finance/operations/export', '/finance/accounts', `/finance/budget?month=${M}`, `/finance/cashflow?from=${M}&to=${M}`, `/finance/cashflow/export?from=${M}&to=${M}`, '/finance/overview', '/finance/payrolls', '/finance/payrolls/2026-12', '/finance/payrolls/2026-11/export'].map((u): [string, Promise<any>] => [u, alpha.get(`${u}${u.includes('?') ? '&' : '?'}company=${beta}`)]),
    ['лист', alpha.get(`/finance/payrolls/${sheet}/people/${bob.id}`)], ['листок', alpha.get(`/finance/payrolls/${sheet}/people/${bob.id}/slip`)],
    ['расход', alpha.post('/finance/operations', { kind: 'expense', accountId: betaAccount, amount: 1, categoryId: rent, date: `${M}-10` })],
    ['перевод оттуда', alpha.post('/finance/operations', { kind: 'transfer', accountId: betaAccount, toAccountId: mainAccount, amount: 1, date: `${M}-10` })], ['перевод туда', alpha.post('/finance/operations', { kind: 'transfer', accountId: mainAccount, toAccountId: betaAccount, amount: 1, date: `${M}-10` })],
    ['отмена', alpha.post(`/finance/operations/${foreignOp}/cancel`, { reason: 'Нет' })], ['отмена перевода', alpha.post(`/finance/operations/${loan}/cancel`, { reason: 'Нет' })],
    ['счёт', alpha.patch(`/finance/accounts/${betaAccount}`, { name: 'Мой' })], ['счёт в архив', alpha.post(`/finance/accounts/${betaEuro}/archive`)], ['новый счёт', alpha.post('/finance/accounts', { name: 'Чужой', currency: 'USD', companyId: beta })], ['отдать счёт', alpha.patch(`/finance/accounts/${mainAccount}`, { companyId: beta })],
    ['компания', alpha.patch(`/finance/companies/${beta}`, { name: 'Моя' })], ['новая компания', alpha.post('/finance/companies', { name: 'Гамма' })], ['архив компании', alpha.post(`/finance/companies/${beta}/archive`)], ['реквизиты', alpha.put('/finance/company-fields', { fields: [] })],
    ['план', alpha.put('/finance/budget', { month: M, categoryId: rent, amount: 1, company: beta })], ['копия плана', alpha.post('/finance/budget/copy', { month: '2026-12', company: beta })],
    ['сборка', alpha.post('/finance/payrolls', { month: '2026-08', company: beta })], ...['rebuild', 'review', 'back', 'approve', 'pay'].map((a): [string, Promise<any>] => [a, alpha.post(`/finance/payrolls/${sheet}/${a}`, { comment: 'Нет', rev: 1, accountId: betaAccount })]),
    ['валюта выплаты', alpha.put(`/finance/payrolls/${sheet}/people/${bob.id}`, { currency: 'EUR' })], ['начисление', alpha.post('/finance/accruals', { userId: bob.id, kind: 'bonus', amount: 1, month: '2026-12', comment: 'Нет' })], ['убрать начисление', alpha.del(`/finance/accruals/${accrual}`)],
    ['плательщик', alpha.post('/finance/pay-companies', { userId: bob.id, companyId: main, from: '2027-01' })], ['переманить', alpha.post('/finance/pay-companies', { userId: ann.id, companyId: beta, from: '2027-01' })],
    ['схема', alpha.post('/finance/pay-terms', { userId: bob.id, schemeId: scheme, from: '2027-01-01' })], ['убрать схему', alpha.del(`/finance/pay-terms/${term}`)],
    ...ded.flatMap((d): [string, Promise<any>][] => [[d.name, alpha.patch(`/finance/deductions/${d.id}`, { name: 'Моё' })], [d.name, alpha.post(`/finance/deductions/${d.id}/archive`)]]), ['общее удержание', alpha.post('/finance/deductions', { name: 'Всем', percent: 1 })], ['личное удержание', alpha.post('/finance/deductions', { name: 'Ему', percent: 1, scope: 'user', userId: bob.id })],
    ['закрыть аванс', alpha.post(`/finance/advances/${advance.id}/close`, { reason: 'Нет' })], ['закрыть месяц', alpha.post(`/finance/months/2026-10/close`)], ['правила зарплаты', alpha.put('/finance/payroll-settings', { finalPay: 'payroll' })],
  ];
  for (const [what, r] of deny) assert.ok([403, 404].includes((await r).status), `${what}: ${(await r).status} ${JSON.stringify((await r).body)}`);
  assert.equal(await state(), was, 'чужие данные не изменились');

  // Своё при этом работает, а перевод в чужую компанию виден без счёта и суммы той стороны.
  ok(await alpha.post('/finance/operations', { kind: 'expense', accountId: mainAccount, amount: 5, categoryId: rent, date: `${M}-11` }));
  const seen = ok(await alpha.get('/finance/operations?kind=transfer')).items;
  assert.deepEqual([seen.length, seen[0].amount, seen[0].toAccount, seen[0].toAmount, seen[0].toCompanyId], [1, 110_000, 'Счёт другой компании', null, null]);
  assert.deepEqual([ok(await alpha.get(`/finance/cashflow?from=${M}&to=${M}`)).between.sent, ok(await alpha.get(`/finance/payrolls/2026-11`)).sheets], [[110_000], null]);
});

test('открыть роли больше компаний, чем открыто себе, нельзя', async () => {
  const id = await role('Помощник', [main]);
  const roleId = (await t.sql`select role_id from user_roles where user_id = ${alpha.id}`)[0].role_id;
  ok(await t.admin.put('/grants', { roleId, object: 'cap', objectId: 'roles', rights: true }));
  assert.equal((await alpha.put('/grants', { roleId: id, object: 'companies', objectId: '*', rights: { only: [main, beta] } })).status, 403);
  assert.equal((await alpha.put('/grants', { roleId: id, object: 'companies', objectId: '*', rights: null })).status, 403);
  // Уведомления о ведомости Беты бухгалтеру Альфы не приходят.
  const { holders } = await import('../src/modules/finance/common.ts');
  assert.deepEqual([(await holders(t.sql, 'payroll_approve', beta)).includes(alpha.id), (await holders(t.sql, 'payroll_approve', main)).includes(alpha.id)], [false, true]);
});

test('сменили основную: люди остаются у прежней, компанию с деньгами в архив не убрать', async () => {
  assert.equal((await boss.post(`/finance/companies/${beta}/archive`)).status, 409);
  ok(await boss.patch(`/finance/companies/${beta}`, { main: true }));
  const list = ok(await boss.get('/finance/pay-companies'));
  assert.deepEqual([list.find((p: any) => p.userId === ann.id).companyId, list.find((p: any) => p.userId === bob.id).companyId], [main, beta]);
  assert.equal((await ourCompany(t.sql)).id, beta);
  assert.deepEqual(ok(await boss.get('/finance/companies')).companies.map((c: any) => [c.name, c.main]), [['Бета', true], ['Альфа', false]]);
});
