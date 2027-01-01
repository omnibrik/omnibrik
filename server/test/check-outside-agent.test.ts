// Владельцу важнее всего, чтобы агент мог всё, что главный администратор. Здесь агент с полным доступом проживает день компании: каждое действие делает настоящий клиент MCP, а итог сверяется с тем, что видит человек.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { getOperation } from '../src/core/operations.ts';
import { agent, all, testApp, type AgentClient, type TestApp } from './agent-kit.ts';
import { buildCompany } from './check-outside-world.ts';

let t: TestApp;
let a: AgentClient;
before(async () => {
  t = await testApp();
  a = await agent(t, t.admin, { extras: ['personal', 'secrets'], full: { ask: [], trust: true, until: null } });
  await buildCompany(t, a);
});
after(() => t.close());

/** Операция тем инструментом, который назовёт find_operations. */
const op = async (id: string, input: object = {}): Promise<any> => {
  const o = getOperation(id);
  assert.ok(o, `операции ${id} нет`);
  const r = await a.call(o.kind === 'read' ? 'read' : o.effect || o.kind === 'remove' ? 'run' : 'write', { operation: id, input });
  assert.ok(!r.failed, `${id} ${JSON.stringify(input).slice(0, 300)}: ${r.text}`);
  return r.data ?? r.text;
};
const today = ourToday();
const plus = (days: number) => addDays(ourToday(), days);
const month = today.slice(0, 7);

test('люди и команды: принять, перевести, повысить, отпустить, закрыть вход, уволить, вернуть', async () => {
  await op('people.create', { name: 'Глеб', roles: ['Менеджер'], team: 'Продажи', login: 'gleb', skip_process: true });
  await op('people.update', { person: 'Глеб', name: 'Глеб Новый' });
  await op('people.away', { person: 'Глеб Новый', from: today, until: plus(5), substitute: 'Анна' });
  await op('people.away', { person: 'Глеб Новый', from: null });
  await op('teams.lead', { team: 'Продажи', lead: 'Анна' });
  await op('people.reset', { person: 'Глеб Новый', what: ['password'] });
  for (const action of ['close', 'open', 'dismiss']) await op('people.access', { person: 'Глеб Новый', action, skip_process: true });
  const [{ status }] = await t.sql`select status from users where name = 'Глеб Новый'`;
  assert.equal(status, 'dismissed');
  assert.equal((await t.sql`select u.name from teams t join users u on u.id = t.lead_id where t.name = 'Продажи'`)[0].name, 'Анна');
});

test('деньги: операция, отмена, бюджет, курс, месяц; зарплата от премии до выплаты', async () => {
  await a.ok('apply_config', { doc: { parts: { categories: { vyruchka: { name: 'Выручка', kind: 'income' } } } } });
  const kassa = { account: 'Касса', currency: 'EUR' };
  await op('money.add', { kind: 'income', category: 'Выручка', amount: 5000, date: today, ...kassa });
  const spent = await op('money.add', { kind: 'expense', amount: 100, category: 'Аренда', date: today, ...kassa });
  await op('money.cancel', { operation: spent.id, reason: 'Ошибка' });
  await op('money.plan', { month, items: [{ category: 'Аренда', amount: 900 }] });
  assert.equal((await op('money.balances')).items.find((x: any) => x.name === 'Касса').balance, 5000);
  await op('rates.set', { currency: 'USD', rate: 0.9, date: today });
  await op('payroll.person', { person: 'Анна', scheme: 'Почасовая', from: `${month}-01`, hour_rate: 12 });
  await op('payroll.accrue', { person: 'Анна', kind: 'bonus', amount: 300, currency: 'EUR', month, comment: 'За старание' });
  await op('payroll.build', { month, kind: 'salary' });
  await op('payroll.move', { month, to: 'review' });
  await op('payroll.move', { month, to: 'back', comment: 'Проверить премию' });
  await op('payroll.move', { month, to: 'review' });
  const seen = await op('payroll.get', { month });
  assert.match(JSON.stringify(seen), /300/);
  await op('payroll.slip', { month, person: 'Анна' });
  await op('motivation.grade', { person: 'Анна', grade: 'Мидл', reason: 'Выросла' });
  await op('motivation.commissions', { month });
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 1)).toISOString().slice(0, 7);
  await op('money.month', { month: last, closed: true });
  await op('money.month', { month: last, closed: false });
});

test('смены: расписание, публикация, обмен, учёт часов', async () => {
  const from = plus(1);
  const to = plus(7);
  await op('schedule.plan', { from, to, shifts: [{ people: ['Анна'], dates: [from], kind: 'День' }, { people: ['Иван'], dates: [plus(2)], kind: 'День' }] });
  const plan = await op('schedule.get', { from, to });
  const shifts = JSON.stringify(plan).match(/"id":"[0-9a-f-]{36}"/g)!.map((x) => x.slice(6, -1));
  assert.ok(shifts.length >= 2, JSON.stringify(plan).slice(0, 600));
  await op('schedule.publish', { from, to });
  await op('schedule.copy', { from, weeks: 1 });
  await op('schedule.discard', { from: plus(8), to: plus(14) });
  const [mine] = await t.sql<{ id: string }[]>`select s.id from shifts s join users u on u.id = s.user_id where u.name = 'Анна' order by s.day limit 1`;
  await op('schedule.change', { shift: mine.id, from: '10:00', to: '19:00' });
  await op('schedule.publish', { from, to });
  await op('schedule.wish', { day: plus(20), on: true, note: 'Личные дела' });
  await op('schedule.duty');
  await op('worktime.fix', { person: 'Иван', day: plus(-1), from: '10:00', to: '16:00', reason: 'Работал из дома' });
  const sheet = await op('worktime.sheet', { from: plus(-3), to: today });
  assert.deepEqual(sheet.people.find((x: any) => x.name === 'Иван').days, [{ day: plus(-1), hours: 6, state: 'approved' }], 'исправил администратор: одобрено сразу');
  await op('schedule.remove', { shifts: [mine.id] });
  assert.equal((await t.sql`select 1 from shifts s join users u on u.id = s.user_id where u.name = 'Иван'`).length, 1);
});

test('заявки и задачи: запустить, взять, передать, решить, отменить; выданные строки', async () => {
  const started = await op('requests.start', { process: 'Оплата счёта', fields: { Сумма: 100 } });
  const id = started.id ?? started.request?.id ?? started.requests?.[0]?.id;
  assert.ok(id, JSON.stringify(started));
  await t.settle();
  const got = await op('requests.get', { request: id });
  const task = { id: got.now[0].task };
  await op('tasks.remind', { tasks: [task.id] });
  await op('tasks.pass', { task: task.id, to: 'Анна' });
  await op('requests.cancel', { request: id, comment: 'Не нужно' });
  await op('requests.start', { process: 'Обзвон' });
  await t.settle();
  await op('issued.list', {});
  for (const id of ['requests.stuck', 'processes.health', 'people.busy']) await op(id);
  const link = await op('processes.link', { process: 'Заявка с сайта' });
  assert.match(JSON.stringify(link), /http/);
  await op('processes.versions', { process: 'Оплата счёта' });
});

test('строки, комментарии, файлы, документы, корзина, дубли, история', async () => {
  const { items: [row] } = await op('rows.create', { base: 'Клиенты', items: [{ fields: { Название: 'Дубль', Имя: 'Человек 1' } }, { fields: { Название: 'Дубль', Имя: 'Человек 1' } }] });
  const { items } = await op('rows.find', { base: 'Клиенты', search: 'Дубль' });
  assert.equal(items.length, 2);
  assert.ok((await op('rows.doubles', { base: 'Клиенты', by: ['Название'] })).total >= 1);
  await op('rows.merge', { row: items[0].id, other: items[1].id });
  await op('comments.add', { row: row.id, text: 'Проверено' }).catch(async () => op('comments.add', { row: items[0].id, text: 'Проверено' }));
  const file = await op('files.add', { name: 'письмо.txt', mime: 'text/plain', content: Buffer.from('Привет').toString('base64') });
  await op('comments.add', { row: items[0].id, text: 'С файлом', files: [file.id] });
  const paper = await op('documents.create', { template: 'Счёт', row: items[0].id });
  assert.ok(JSON.stringify(paper).includes('Счёт'), JSON.stringify(paper));
  await op('rows.remove', { rows: [items[0].id] });
  await op('rows.restore', { rows: [items[0].id] });
  await op('rows.history', { row: items[0].id });
  await op('journal.find', { about: 'rows' });
  await op('trash.list', {});
});

test('жизнь компании: объявление, статья, чат, предложения', async () => {
  const news = await op('news.create', { title: 'Новый график', text: 'Работаем с девяти.', roles: ['Менеджер'], important: true });
  await op('news.change', { news: news.id, pinned: true });
  await op('news.comment', { news: news.id, text: 'Вопросы сюда' });
  await op('news.readers', { news: news.id });
  await op('news.remove', { news: news.id });
  await op('news.restore', { news: news.id });
  const article = await op('knowledge.save', { section: 'Правила', title: 'Обед', text: 'С часу до двух.', publish: true });
  await op('knowledge.save', { article: article.id, text: 'С двух до трёх.', publish: true });
  await op('knowledge.versions', { article: article.id });
  await op('knowledge.require', { article: article.id, who: [{ role: 'Менеджер' }] }).catch(() => op('knowledge.require', { article: article.id, who: [{ kind: 'role', role: 'Менеджер' }] }));
  await op('knowledge.readers', { article: article.id });
  await op('knowledge.change', { article: article.id, owner: 'Анна', review: 6 });
  const chat = await op('chats.create', { name: 'Общий', people: ['Анна', 'Иван'] });
  await op('chats.send', { chat: chat.id, text: 'Всем привет' });
  await op('chats.change', { chat: chat.id, add: ['Борис'], remove: ['Иван'] });
  assert.equal((await op('chats.people', { chat: chat.id })).items?.length ?? (await op('chats.people', { chat: chat.id })).people.length, 3);
  const wish = await op('wishes.create', { kind: 'idea', text: 'Хочу тёмную тему' });
  await op('wishes.change', { id: wish.id, state: 'done', note: 'Уже есть' });
});

test('кабинет клиента, присмотр, правила, видимость, меню, порядок: настройкой целиком', async () => {
  const { items: [client] } = await op('rows.create', { base: 'Клиенты', items: [{ fields: { Название: 'Клиент кабинета', Почта: 'client@example.com' } }] });
  await op('portal.invite', { row: client.id });
  assert.ok((await op('portal.clients')).items.length >= 1);
  await op('portal.close', { row: client.id });

  // Меню, право на поле, права клиента на заявку, правило компании, присмотр: одним документом.
  await a.ok('apply_config', { doc: { parts: {
    menu: { standard: false, items: [{ kind: 'page', id: 'tasks', page: 'tasks', name: 'Дела' }, { kind: 'base', id: 'k', baseId: 'bases.klienty' }] },
    rights: { menedzher: { bases: { klienty: { hidden: ['pochta'], readonly: ['telefon'] } }, lead: { bonus: false } } },
    choices: { bonusSelf: 'nobody' }, oversight: { rules: { returns: 5 } }, watch: { processes: { 'processes.oplata_scheta': { hours: 6 } } },
    signin: { rules: { 'roles.menedzher': { hours: { days: [1, 2, 3, 4, 5, 6, 7], from: '00:00', to: '23:59' } } } },
  } } });
  const person = await t.user({ roles: ['menedzher'], name: 'Новичок' });
  const menu = JSON.stringify((await person.get('/me')).body.menu);
  assert.ok(menu.includes('Дела') && menu.includes('Клиенты') && !menu.includes('Лиды'), menu.slice(0, 500));
  const base = await t.id('bases', 'Клиенты');
  const seen = (await person.get(`/bases/${base}`)).body;
  assert.ok(!JSON.stringify(seen).includes('"Почта"'), 'скрытого поля сотрудник не видит');
  const phone = seen.fields?.find((f: any) => f.name === 'Телефон') ?? seen.base?.fields?.find((f: any) => f.name === 'Телефон');
  assert.ok(phone, JSON.stringify(seen).slice(0, 400));

  // Кто что видит в процессе: закрыть поле от исполнителя и проверить это инструментом.
  const p = await a.ok('get_process', { process: 'Новая заявка' });
  const def = p.def ?? p.draft;
  const form = def.form.map((f: any) => (f.name === 'Телефон' ? { ...f, see: { who: [{ who: 'starter', show: 'full' }], rest: 'dots' } } : f));
  await a.ok('update_process', { process: 'Новая заявка', rev: p.rev, def: { ...def, form } });
  const { fields: [sight] } = await a.ok('who_sees', { process: 'Новая заявка', field: 'Телефон' });
  assert.equal(sight.rule, 'Целиком: Кто запустил. Остальным: точками');
});

test('права роли и то, что удалить, агент называет именами', async () => {
  const rights = await a.ok('get_config', { pick: ['rights.Менеджер'] });
  assert.equal(rights.rights.menedzher.bases.lidy.view, 'all');
  const plan = async (remove: string) => a.call('plan_config', { doc: { remove: [remove] } });
  assert.match((await plan('rights.Менеджер.bases.Лиды')).text, /Больше не сможет видеть строки базы «Лиды»/);
  assert.match((await plan('bases.Клиенты.fields.Почта')).text, /Почта/);
  assert.match((await plan('Базы.Клиенты.fields.Почта')).text, /"path":"bases\.klienty/);
  // Опечатка это ошибка с подсказкой, а не «удалять нечего».
  await a.fails('plan_config', { doc: { remove: ['bases.Клиенты.fields.Почтта'] } }, /Поля «Почтта» в базе bases\.klienty нет/);
  await a.fails('plan_config', { doc: { remove: ['rights.Менеджер.bases.Лида'] } }, /нет «Лида»/);
});

test('порядок объектов агент меняет так же, как человек перетаскиванием', async () => {
  const two = { parts: { calculators: { vtoroy: { name: 'Второй', fields: [], lines: [{ id: 'x', name: 'Итог', type: 'number', expr: '1' }] } }, replies: { odin: { name: 'Один', text: 'Раз' }, dva: { name: 'Два', text: 'Два' } }, grades: { vedushchiy: { name: 'Ведущий', line: 'gradeLines.prodazhi' } }, deductions: { a: { name: 'Первое', percent: 1 }, b: { name: 'Второе', percent: 2 } }, roles: { stazher: { name: 'Стажёр' } } } };
  await a.ok('apply_config', { doc: two });
  const order = async (part: string) => Object.keys((await a.ok('get_config', { pick: [part] })).parts?.[part] ?? (await a.ok('get_config', { pick: [part] }))[part]);
  for (const part of ['calculators', 'replies', 'grades', 'deductions', 'roles']) {
    const was = await order(part);
    assert.ok(was.length > 1, part);
    const want = [...was].reverse();
    await a.ok('apply_config', { doc: { parts: { [part]: Object.fromEntries(want.map((k) => [k, {}])) } } });
    assert.deepEqual(await order(part), want, `${part}: порядок не поменялся`);
  }
});

test('дата в строке, по которой процесс сам заплатит, это тоже выплата: обычный агент её не ставит', async () => {
  await a.ok('apply_config', { doc: { parts: { bases: { platezhi: { name: 'Платежи', fields: { Кому: { type: 'text' }, Оплатить: { type: 'date' }, Согласован: { type: 'bool' } } } } } } });
  const made = await a.ok('create_process', {
    name: 'Плановый платёж', kind: 'Продажи',
    def: {
      start: { kind: 'date', baseId: 'Платежи', field: 'Оплатить', shift: { n: 0, unit: 'day', dir: 'before' }, time: '09:00', filter: { match: 'all', items: [{ id: 'c', field: 'Согласован', op: 'eq', value: true }] } },
      steps: [{ id: 'pay', kind: 'money', op: 'expense', accountId: 'Касса', categoryId: 'Аренда', amount: { value: 100 } }],
    },
  });
  assert.deepEqual(made.issues.filter((i: any) => !i.warning), []);
  await a.ok('publish_process', { process: made.key, rev: made.rev });
  const clerk = await agent(t, t.admin, { scopes: all('write', 'bases') });
  const write = (operation: string, input: object) => ({ operation, input: { base: 'Платежи', ...input } });
  // Без даты платить нечему, а с датой и согласием процесс заплатит сам.
  const { items: [row] } = await clerk.ok('write', write('rows.create', { items: [{ fields: { Кому: 'Арендодатель' } }] }));
  await clerk.fails('write', write('rows.update', { items: [{ row: row.id, fields: { Оплатить: plus(1) } }] }), /платит только человек/);
  await clerk.fails('write', write('rows.create', { items: [{ fields: { Кому: 'Другой', Оплатить: today, Согласован: true } }] }), /платит только человек/);
  // Дату поставил человек: имя в той же строке агент правит свободно, а согласие уже нет.
  await t.admin.patch(`/rows/${row.id}`, { version: 1, data: { [(await t.sql`select id from fields where name = 'Оплатить'`)[0].id]: plus(1) } });
  await clerk.ok('write', write('rows.update', { items: [{ row: row.id, fields: { Кому: 'Арендодатель офиса' } }] }));
  await clerk.fails('write', write('rows.update', { items: [{ row: row.id, fields: { Согласован: true } }] }), /платит только человек/);
});

test('похожие названия не затирают друг друга, а прежние варианты списка сохраняют записанное', async () => {
  await a.ok('apply_config', { doc: { parts: {
    projects: { 'Счёт +': {}, 'Счёт -': {} },
    bases: { otsenki: { name: 'Оценки', fields: { Название: { type: 'text' }, 'Цена, €': { type: 'number' }, 'Цена, $': { type: 'number' }, Знак: { type: 'list', options: ['+', '-', '+/-'] } } } },
  } } });
  const { bases } = await a.ok('get_config', { pick: ['bases.otsenki'] });
  assert.equal((await t.sql`select 1 from projects where name in ('Счёт +', 'Счёт -')`).length, 2, 'оба проекта на месте');
  const fields = Object.values(bases.otsenki.fields) as any[];
  assert.deepEqual(fields.map((f) => f.name), ['Название', 'Цена, €', 'Цена, $', 'Знак']);
  const ids = fields[3].options.map((o: any) => o.id);
  assert.equal(new Set(ids).size, 3, ids.join());
  for (const sign of ['+', '-', '+/-']) await op('rows.create', { base: 'Оценки', items: [{ fields: { Название: sign, 'Цена, €': 1, 'Цена, $': 2, Знак: sign } }] });
  const read = async () => (await op('rows.find', { base: 'Оценки', sort: [{ field: '@no' }] })).items.map((r: any) => [r.fields.Название, r.fields.Знак]);
  assert.deepEqual(await read(), [['+', '+'], ['-', '-'], ['+/-', '+/-']]);

  // Список завёл человек на экране: у его вариантов свои id. Агент дописывает вариант, называя прежние словами.
  const base = await t.id('bases', 'Оценки');
  const [{ id: field }] = await t.sql<{ id: string }[]>`select id from fields where base_id = ${base} and name = 'Знак'`;
  assert.equal((await t.admin.patch(`/fields/${field}`, { options: [{ id: 'x7k2', label: 'Хорошо', color: 'green' }, { id: 'p9q1', label: 'Плохо' }, ...fields[3].options] })).status, 200);
  await op('rows.create', { base: 'Оценки', items: [{ fields: { Название: 'новая', Знак: 'Хорошо' } }] });
  const list = async () => (await a.ok('get_config', { pick: ['bases.otsenki'] })).bases.otsenki.fields.znak.options as { id: string; label: string }[];
  const was = (await list()).find((o) => o.label === 'Хорошо');
  await a.ok('apply_config', { doc: { parts: { bases: { Оценки: { fields: { Знак: { options: ['Плохо', 'Хорошо', '+', '-', '+/-', 'Средне'] } } } } } } });
  assert.deepEqual((await read()).at(-1), ['новая', 'Хорошо']);
  assert.deepEqual((await list())[1], was, 'тот же вариант с тем же id и цветом, только на новом месте');
});
