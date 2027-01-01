// Операции, которых раньше не хватало агенту: люди, деньги, зарплата, выданные строки, журнал, обслуживание.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import type { Filter } from '@crm/shared/fields';
import { ASK_KINDS, fullAccess } from '@crm/shared/operations';
import { receive, registerChannel } from '../src/core/channels.ts';
import { agent, testApp, type AgentClient, type TestApp } from './agent-kit.ts';
import { makeBase } from './api-kit.ts';
import type { Client } from './helpers.ts';
import { publishDef } from './talk-kit.ts';

let t: TestApp;
let a: AgentClient & { id: string };
/** Спрашивает только о деньгах. */
let careful: AgentClient & { id: string };
let lead: Client;
let anna: Client;
let ivan: Client;
const read = (operation: string, input: object = {}) => a.ok('read', { operation, input });
const write = (operation: string, input: object = {}) => a.ok('write', { operation, input });
const run = (operation: string, input: object = {}) => a.ok('run', { operation, input });
before(async () => {
  t = await testApp();
  a = await agent(t, t.admin, { full: { ...fullAccess(), ask: [] } });
  careful = await agent(t, t.admin, { full: { ...fullAccess(), ask: ['money'] } });
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лидия Главная' });
  anna = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна Первая' });
  ivan = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Иван Второй' });
  await a.ok('apply_config', { doc: { parts: { currencies: { KZT: {}, USD: {} }, money: { currency: 'KZT' }, accounts: { proba: { name: 'Касса проверки', currency: 'KZT' }, proba2: { name: 'Банк проверки', currency: 'KZT' } }, categories: { arenda_p: { name: 'Аренда проверки', kind: 'expense' }, prodazhi_p: { name: 'Продажи проверки', kind: 'income' } } } } });
});
after(() => t.close());

test('люди: руководитель, отпуск, перевод, вход, пароль и второй шаг', async () => {
  const lead1 = await write('teams.lead', { team: 'Команда 1', lead: 'Лидия Главная' });
  assert.equal(lead1.lead.name, 'Лидия Главная');
  await write('people.away', { person: 'Анна Первая', from: '2030-01-10', until: '2030-01-20', substitute: 'Иван Второй' });
  const card = await read('people.get', { person: 'Анна Первая' });
  assert.deepEqual([card.away.from, card.away.substitute.name], ['2030-01-10', 'Иван Второй']);
  await write('people.away', { person: 'Анна Первая', from: null });

  const moved = await a.call('write', { operation: 'people.update', input: { person: 'Анна Первая', name: 'Анна Новая', team: 'Команда 2', add_roles: ['lead'] } });
  // Ответ говорит, как вернуть, и этот вызов действительно возвращает.
  const back = /people\.update с input (\{.*\})/.exec(moved.text)![1];
  await write('people.update', JSON.parse(back));
  const same = await read('people.get', { person: 'Анна Первая' });
  assert.deepEqual([same.team.name, same.roles.length], ['Команда 1', 1]);

  await write('people.access', { person: 'Иван Второй', action: 'close' });
  assert.equal((await ivan.get('/me')).status, 401);
  await write('people.access', { person: 'Иван Второй', action: 'open' });
  ivan = { ...ivan, ...(await login(t, ivan.id)) };

  const reset = await run('people.reset', { person: 'Анна Первая', what: ['password', 'second'] });
  const { password } = (await t.admin.post(`/password-slips/${reset.passwordAt.split('/').at(-1)}/open`)).body;
  assert.ok(password && !a.seen.join('').includes(password));
  assert.equal((await t.admin.post(`/password-slips/${reset.passwordAt.split('/').at(-1)}/open`)).status, 404);
  // Процесс приёма, если он есть, предлагается первым.
  const [hiring] = await t.sql`select p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and v.def::text like '%user.create%'`;
  if (hiring) assert.ok((await a.fails('write', { operation: 'people.create', input: { name: 'Новый Человек', roles: ['junior'] } }, /requests\.start/)).includes(hiring.name));
});
async function login(t: TestApp, id: string): Promise<Pick<Client, 'cookie'>> {
  const [u] = await t.sql<{ login: string }[]>`select login from users where id = ${id}`;
  const r = await t.app.inject({ method: 'POST', url: '/api/login', payload: { login: u.login, password: 'проверка-2026' } });
  return { cookie: String(r.headers['set-cookie']).split(';')[0] };
}

test('деньги: остатки, операция, отмена, бюджет, курс; с вопросом о деньгах только кнопка', async () => {
  const cash = async () => (await read('money.balances')).items.find((x: any) => x.name === 'Касса проверки').balance;
  const income = await run('money.add', { kind: 'income', account: 'Касса проверки', amount: 100_000.5, category: 'Продажи проверки', comment: 'Первая продажа' });
  await run('money.add', { kind: 'transfer', account: 'Касса проверки', to: 'Банк проверки', amount: 40_000.5 });
  assert.equal(await cash(), 60_000);
  const spent = await a.call('run', { operation: 'money.add', input: { kind: 'expense', account: 'Касса проверки', amount: 1500, category: 'Аренда проверки' } });
  assert.match(spent.text, new RegExp(`money\\.cancel с operation: ${spent.data.no}`));
  await run('money.cancel', { operation: spent.data.no, reason: 'Записали дважды' });
  assert.equal(await cash(), 60_000);
  const found = await read('money.find', { search: 'Первая продажа' });
  assert.deepEqual([found.total, found.items[0].no, found.items[0].amount], [1, income.no, 100_000.5]);
  await a.fails('run', { operation: 'money.add', input: { kind: 'expense', account: 'Нет такой', amount: 1, category: 'Аренда проверки' } }, /Касса проверки/);

  await write('money.plan', { month: '2030-03', items: [{ category: 'Аренда проверки', amount: 300_000 }] });
  assert.equal((await read('money.budget', { month: '2030-03' })).items.find((x: any) => x.name === 'Аренда проверки').plan, 300_000);
  assert.equal((await run('rates.set', { currency: 'USD', rate: 500 })).rate, 500);
  assert.equal((await run('rates.set', { currency: 'USD', rate: 505 })).before, 500);
  await t.settle();
  assert.equal(Number((await read('rates.get', { from: 'USD', to: 'KZT', amount: 2 })).amount), 1010);
  await run('money.month', { month: '2020-01', closed: true });
  await run('money.month', { month: '2020-01', closed: false });

  await careful.ok('read', { operation: 'money.balances' });
  // Просьба о действии, которое нельзя попробовать вхолостую, ничего не выполняет.
  const updated = async () => JSON.stringify(await t.sql`select updated_at, next_at from rate_sets order by id`);
  const still = await updated();
  await careful.fails('run', { operation: 'rates.update', input: {} }, /ask_human/);
  await careful.fails('run', { operation: 'rates.update', input: { set: 5 }, ask_human: true }, /set/);
  assert.ok((await careful.ok('run', { operation: 'rates.update', input: {}, ask_human: true })).ask);
  assert.equal(await updated(), still);
  const [before] = await t.sql`select count(*)::int as n from operations`;
  await careful.fails('run', { operation: 'money.add', input: { kind: 'expense', account: 'Касса проверки', amount: 10, category: 'Аренда проверки' } }, /ask_human/);
  const { ask } = await careful.ok('run', { operation: 'money.add', input: { kind: 'expense', account: 'Касса проверки', amount: 10, category: 'Аренда проверки' }, ask_human: true });
  assert.equal((await t.sql`select count(*)::int as n from operations`)[0].n, before.n);
  assert.equal((await t.admin.post(`/agents/asks/${ask}/accept`, {})).status, 200);
  assert.equal((await t.sql`select count(*)::int as n from operations`)[0].n, before.n + 1);
});

test('зарплата: начисление, ведомость, проверка; утвердить собранное собой нельзя', async () => {
  const month = ourToday().slice(0, 7);
  const bonus = await run('payroll.accrue', { person: 'Анна Первая', kind: 'bonus', amount: 5000, comment: 'За скорость' });
  const extra = await run('payroll.accrue', { person: 'Анна Первая', kind: 'bonus', amount: 700, comment: 'Лишнее' });
  await run('payroll.drop', { accrual: extra.id });
  const other = await t.user({ roles: ['admin'] });
  assert.equal((await other.post('/finance/payrolls', { month, kind: 'salary' })).status, 200);
  const { sheets: [sheet] } = await read('payroll.get', { month });
  const row = sheet.people.find((p: any) => p.person.name === 'Анна Первая');
  assert.deepEqual([sheet.status, row.lines.find((l: any) => l.kind === 'bonus').amount], ['draft', 5000]);
  const slip = await read('payroll.slip', { month, person: 'Анна Первая' });
  assert.ok(slip.items.some((x: any) => x.id === bonus.id && x.comment === 'За скорость'));
  await write('payroll.move', { month, to: 'review' });
  await write('payroll.move', { month, to: 'back', comment: 'Пересчитать' });
  assert.equal((await other.post(`/finance/payrolls/${sheet.id}/review`)).status, 200);
  const status = async () => (await read('payroll.get', { month })).sheets[0].status;
  await careful.fails('write', { operation: 'payroll.move', input: { month, to: 'approve' } }, /ask_human/);
  assert.equal(await status(), 'review');
  await write('payroll.move', { month, to: 'approve' });
  await careful.fails('write', { operation: 'payroll.move', input: { month, to: 'pay', account: 'Касса проверки' } }, /ask_human/);
  await write('payroll.move', { month, to: 'pay', account: 'Касса проверки' });
  assert.equal(await status(), 'paid');

  // Собирал владелец через агента, значит, и утвердить должен кто-то другой.
  await run('payroll.accrue', { person: 'Анна Первая', kind: 'bonus', amount: 100, month: '2026-01', comment: 'За январь' });
  await write('payroll.build', { month: '2026-01' });
  await write('payroll.move', { month: '2026-01', to: 'review' });
  await a.fails('write', { operation: 'payroll.move', input: { month: '2026-01', to: 'approve' } }, /не тот, кто её собирал/);
});

const ANY: Filter = { match: 'all', items: [] };
test('выданные строки: руководитель видит, добавляет, передаёт и забирает', async () => {
  const base = await makeBase(t, 'Лиды проверки', []);
  anna = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна Третья' });
  ivan = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Иван Третий' });
  const { items: rows } = await write('rows.create', { base: 'Лиды проверки', items: ['Первый', 'Второй', 'Третий'].map((n) => ({ fields: { Название: n } })) });
  const process = await publishDef(t, [
    { id: 'give', kind: 'issue', baseId: base.id, filter: ANY, who: { kind: 'starter' }, perTake: 1, perDay: 1, repeat: 'scoped', scope: ['user'], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [] } as never,
    { id: 'work', kind: 'task', who: { kind: 'starter' }, action: 'обзванивает', form: [], due: null, watchers: [], late: 'remind' } as never,
  ]);
  const no = async (i: number) => Number((await t.sql`select no from rows where id = ${rows[i].id}`)[0].no);
  await a.fails('write', { operation: 'issued.give', input: { person: 'Анна Третья', base: 'Лиды проверки', rows: [await no(1)] } }, /requests\.start/);
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'process', ${process}, '{"start":true,"watch":"own"}' from roles where key = 'junior'`;
  const started = await anna.post(`/processes/${process}/start`, { data: {} });
  assert.equal(started.status, 200, JSON.stringify(started.body));

  const given = await write('issued.give', { person: 'Анна Третья', base: 'Лиды проверки', rows: [await no(1), await no(2)] });
  assert.equal(given.issued.length, 2);
  await a.fails('write', { operation: 'issued.give', input: { person: 'Анна Третья', base: 'Лиды проверки', rows: [await no(1)] } }, /Уже выданы/);
  assert.equal((await read('issued.list', { person: 'Анна Третья' })).total, 3);
  await write('issued.move', { issued: [given.issued[0]], to: 'Иван Третий' });
  await write('issued.return', { issued: [given.issued[1]] });
  const now = (await read('issued.list', { base: 'Лиды проверки' })).items.map((x: any) => `${x.person.name} ${x.no}`).sort();
  assert.deepEqual(now, [`Анна Третья ${await no(0)}`, `Иван Третий ${await no(1)}`].sort());

  // Руководитель распоряжается только своей командой, а сотрудник только видит своё.
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'agents', 'true' from roles where key in ('lead', 'junior') on conflict do nothing`;
  const boss = await agent(t, lead, { scopes: { processes: { '*': 'write' }, bases: { '*': 'read' } } });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  assert.equal((await boss.ok('read', { operation: 'issued.list' })).total, 2);
  const worker = await agent(t, ivan, { scopes: { processes: { '*': 'write' }, bases: { '*': 'read' } } });
  assert.equal((await worker.ok('read', { operation: 'issued.list' })).total, 1);
  const [annas] = await t.sql`select id from issued_rows where user_id = ${anna.id} and status = 'active'`;
  await worker.fails('write', { operation: 'issued.return', input: { issued: [Number(annas.id)] } }, /нет/);
  await boss.ok('write', { operation: 'issued.return', input: { issued: [Number(annas.id)] } });
});

test('журнал: кто что менял, без значений; история строки', async () => {
  const pay = await read('journal.find', { about: 'pay' });
  assert.ok(pay.items.length > 0);
  assert.ok(pay.items.every((x: any) => x.who?.name));
  const people = await read('journal.find', { about: 'people', search: 'Анна' });
  assert.ok(people.items.length > 0);
  // Временный пароль и сумма премии в журнал агенту не попадают.
  assert.doesNotMatch(JSON.stringify([pay, people]), /5000|500000|password_hash/);
  await write('rows.update', { base: 'Лиды проверки', items: [{ row: (await read('rows.find', { base: 'Лиды проверки', search: 'Третий' })).items[0].id, fields: { Название: 'Третий, уточнённый' } }] });
  const { items: [found] } = await read('rows.find', { base: 'Лиды проверки', search: 'уточнённый' });
  const history = await read('rows.history', { row: found.id });
  assert.deepEqual(history.items.find((x: any) => x.changes.some((c: any) => c.from === 'Третий')).changes.map((c: any) => [c.field, c.to]), [['Название', 'Третий, уточнённый']]);
  await read('journal.views', {});
  await read('guard.list', {});
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
test('обслуживание: логотип, корзина, шаблоны, секреты, версии и ссылка процесса', async () => {
  const logo = await write('brand.logo', { content: PNG });
  assert.equal((await t.admin.get('/brand')).body.logo !== null, true);
  await write('brand.logo', { file: null });
  assert.ok(logo.logo);

  await run('rows.remove', { rows: [(await read('rows.find', { base: 'Лиды проверки', search: 'Второй' })).items[0].id] });
  const trash = await read('trash.list', { base: 'Лиды проверки' });
  assert.equal(trash.items[0].kind, 'rows');
  assert.ok((await read('trash.list')).items.every((x: any) => x.kind !== 'rows'));

  const template = await write('templates.save', { name: 'Наш набор', pick: ['bases'] });
  assert.ok((await read('templates.list')).items.some((x: any) => x.id === template.id && !x.ready));
  await a.ok('plan_config', { template: 'Наш набор' });
  const gone = await run('templates.remove', { template: 'Наш набор' });
  const copy = await t.admin.get(`/files/${gone.copy}`);
  assert.equal(copy.status, 200);
  assert.match(JSON.stringify(copy.body), /Лиды проверки/);

  // Секреты только с отдельной галочкой, и значение не возвращается никогда.
  await a.fails('write', { operation: 'secrets.save', input: { name: 'Ключ', value: 'тайна-123' } }, /./);
  const keeper = await agent(t, t.admin, { full: { ...fullAccess(), ask: [] }, extras: ['secrets'] });
  await keeper.ok('write', { operation: 'secrets.save', input: { name: 'Ключ', value: 'тайна-123' } });
  assert.deepEqual((await read('secrets.list')).items.map((x: any) => x.name).includes('Ключ'), true);
  await keeper.ok('run', { operation: 'secrets.remove', input: { name: 'Ключ' } });
  assert.ok(!keeper.seen.join('').includes('тайна-123'));

  const form = await a.ok('create_process', { name: 'Анкета проверки', kind: 'Анкеты', new_kind: true, def: { start: { kind: 'link' }, form: [{ name: 'Имя', type: 'text', required: true }], steps: [{ id: 'a', kind: 'task', who: 'Руководитель команды', action: 'смотрит анкету' }] } });
  const link = await write('processes.link', { process: 'Анкета проверки' });
  assert.match(link.url, /\/start\//);
  assert.notEqual((await write('processes.link', { process: 'Анкета проверки', renew: true })).url, link.url);
  await a.ok('publish_process', { process: 'Анкета проверки', rev: form.rev ?? 1 });
  assert.equal((await write('processes.versions', { process: 'Анкета проверки' })).items[0].live, true);
  assert.equal((await write('processes.versions', { process: 'Анкета проверки', restore: 1 })).restored, 1);

  assert.ok((await read('calculators.run')).calculators);
  await read('hooks.log');
  await read('services.permits');
  assert.equal((await t.sql`select count(*)::int as n from api_keys where rights -> 'full' is not null`)[0].n >= 3, true);
  assert.equal(ASK_KINDS.length, 6);
});

test('переписка: клиент из диалога, соединить и разделить, заявка, написать первым', async () => {
  registerChannel({ id: 'chat', name: 'Чат', icon: 'message-circle', address: 'phone', first: true, limits: { text: 4000, files: 5, fileBytes: 1e6 } as never, send: async () => ({ externalId: 'x' }) as never });
  const base = await makeBase(t, 'Клиенты проверки', [{ name: 'Телефон', type: 'phone' }]);
  assert.equal((await t.admin.put('/inbox/settings', { ...(await t.admin.get('/inbox/settings')).body, baseId: base.id, phoneField: base.f['Телефон'] })).status, 200);
  const say = (address: string, text: string) => t.sql.begin((tx) => receive(tx, { channel: 'chat', account: '', address, name: 'Клиент', externalId: `m-${address}-${text}`, text }));
  await say('+12010000001', 'Здравствуйте');
  await say('+12010000002', 'Это тоже я');
  const { items } = await read('dialogs.find');
  const linked = await write('dialogs.link', { dialog: items[0].id, fields: { Название: 'Алия' } });
  assert.ok(linked.row);
  await write('dialogs.merge', { dialog: items[0].id, from: items[1].id });
  const one = await read('dialogs.get', { dialog: items[0].id });
  assert.equal(one.contacts.length, 2);
  const apart = await write('dialogs.split', { dialog: items[0].id, contact: one.contacts[0].id });
  assert.notEqual(apart.id, items[0].id);
  await write('dialogs.link', { dialog: items[0].id, row: null });
  const [{ name }] = await t.sql<{ name: string }[]>`select name from processes where published is not null and archived_at is null and name like 'Проверка %' limit 1`;
  assert.ok((await run('dialogs.request', { dialog: items[0].id, process: name })).no > 0);

  const { items: [row] } = await write('rows.create', { base: 'Клиенты проверки', items: [{ fields: { Название: 'Марат', Телефон: '+12010000003' } }] });
  await a.fails('run', { operation: 'messages.start', input: { row: row.id, text: 'Заказ готов' } }, /channel/);
  const { dialog } = await run('messages.start', { row: row.id, channel: 'chat', text: 'Заказ готов' });
  await a.fails('run', { operation: 'messages.start', input: { row: row.id, channel: 'chat', text: 'Ещё раз' } }, new RegExp(dialog));
  const [m] = await t.sql`select id from client_messages where dialog_id = ${dialog}`;
  await t.sql`update client_messages set status = 'failed' where id = ${m.id}`;
  await run('messages.retry', { message: m.id });
  // Вопрос «Сообщения клиентам» владелец может оставить включённым.
  const shy = await agent(t, t.admin, { full: { ...fullAccess(), ask: ['clients'] } });
  await shy.fails('run', { operation: 'messages.send', input: { dialog, text: 'Скидка' } }, /ask_human/);

  const comment = await write('comments.add', { row: row.id, text: 'Перезвонить' });
  await write('comments.change', { comment: comment.id, text: 'Перезвонить завтра' });
  await write('comments.change', { comment: comment.id, state: 'removed' });
  await write('comments.change', { comment: comment.id, state: 'shown' });
  assert.match(JSON.stringify(await read('comments.list', { row: row.id })), /завтра/);
});

test('остальное: калькулятор, веб-хук, мотивация, оплата сотрудника, файл инструкции', async () => {
  // После переписки агент снова обо всём спрашивает, поэтому здесь подключение, которое её не читало.
  await t.sql`update api_keys set foreign_at = null`;
  await a.ok('apply_config', { doc: { parts: {
    webhooks: { sayt: { name: 'Сайт проверки', url: 'https://example.com/hook', events: ['row.created'], active: true } },
    gradeLines: { prodazhi_l: { name: 'Продажи проверки' } }, paySchemes: { pochas: { name: 'Почасовая проверки', kind: 'hourly' } },
  } } }).catch((e: Error) => { throw new Error(`Раздел: ${e.message}`); });
  await a.ok('apply_config', { doc: { parts: { grades: { mladshiy: { name: 'Младший проверки', line: 'gradeLines.prodazhi_l' }, starshiy_g: { name: 'Старший проверки', line: 'gradeLines.prodazhi_l' } } } } });
  const up = await run('motivation.grade', { person: 'Анна Третья', grade: 'Старший проверки', reason: 'Полгода без ошибок' });
  assert.deepEqual([up.grade.name, up.before], ['Старший проверки', null]);
  assert.equal((await run('motivation.grade', { person: 'Анна Третья', grade: null, line: 'Продажи проверки', reason: 'Ошиблись' })).before.name, 'Старший проверки');
  await read('motivation.commissions');
  const paid = await a.call('run', { operation: 'payroll.person', input: { person: 'Анна Третья', scheme: 'Почасовая проверки', hour_rate: 2500, currency: 'KZT', from: '2031-01-01' } });
  assert.ok(!paid.failed, paid.text);
  await run('rates.update', { fill: true });
  const sent = await run('hooks.retry', { hook: 'Сайт проверки' });
  assert.ok((await read('hooks.log', { hook: 'Сайт проверки' })).items.some((x: any) => x.id === sent.id));
  const file = await write('processes.file', { process: 'Анкета проверки', name: 'shag.png', mime: 'image/png', content: PNG });
  assert.equal((await t.sql`select 1 from guide_files where file_id = ${file.id}`).length, 1);
});
