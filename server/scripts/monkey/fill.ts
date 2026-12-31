// Наполнение для обхода: на каждом экране должно быть что нажать. «Полное наполнение», готовые шаблоны и поверх них один документ настройки,
// в котором заполнен каждый раздел, а дальше люди делают свою работу обычными запросами. Имена латиницей: в английской системе любая русская буква это ошибка перевода.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PASSWORD, root, type Person } from '../guide/stand.ts';
import type { Farm } from './farm.ts';

type Json = any;
export const ROLES = ['admin', 'junior', 'tester', 'lead', 'sales', 'finance', 'findir', 'hr'] as const;
export type Who = (typeof ROLES)[number];
const NAMES: Record<Exclude<Who, 'admin'>, string> = { junior: 'June Park', tester: 'Tess Grant', lead: 'Leo Marsh', sales: 'Sally Reed', finance: 'Finn Cole', findir: 'Diana Frost', hr: 'Holly Reyes' };

export interface Made {
  /** Адреса, которых нет в меню: заявка, карточка, отчёт. */
  pages: string[];
  /** Страницы без входа. */
  outside: string[];
  /** Кабинет клиента. */
  client: string[];
  /** Чего не удалось наполнить. */
  gaps: string[];
}

const DOC = {
  version: 1,
  parts: {
    currencies: { USD: {}, EUR: {} },
    money: { currency: 'USD' },
    companyFields: { fields: [{ id: 'tax_id', name: 'Tax number', type: 'text' }, { id: 'address', name: 'Address', type: 'long' }] },
    companies: { second: { name: 'Second Company', primary: false } },
    teams: { monkey: { name: 'Monkey team' } },
    kinds: { monkey: { name: 'Monkey work' } },
    roles: { monkey: { name: 'Monkey role', color: 'blue' } },
    accounts: { till: { name: 'Till', kind: 'cash', currency: 'USD' }, bank_two: { name: 'Bank two', kind: 'bank', currency: 'EUR', company: 'companies.second' } },
    categories: { rent: { name: 'Rent', kind: 'expense' } },
    projects: { office: { name: 'Office repair' } },
    rateSources: { exchange: { name: 'Exchange', base: 'USD', quote: 'EUR', url: 'https://rates.example.com/v1', path: 'data.price', everyMinutes: 30, header: 'X-Api-Key', headerValue: '{{secret}}', secret: 'rateskey' } },
    rateSets: { wholesale: { name: 'Wholesale', parent: 'rateSets.main', markup: 2.5 } },
    paySchemes: { plain: { name: 'Plain', monthly: true, hourly: false } },
    deductions: { fee: { name: 'Fee', kind: 'withhold', percent: 3, base: 'accrued', monthLimit: 500, role: 'roles.monkey', from: '2026-01', to: null } },
    gradeLines: { sales_line: { name: 'Sales line', role: 'roles.sales' } },
    grades: { middle: { name: 'Middle', line: 'gradeLines.sales_line' }, senior: { name: 'Senior', line: 'gradeLines.sales_line', color: 'green', about: 'Handles hard deals', hourRate: 15, hourCurrency: 'EUR' } },
    bases: {
      m_clients: { name: 'Monkey clients', title: 'title', fields: { title: { name: 'Title', type: 'text' }, first: { name: 'First name', type: 'text' }, phone: { name: 'Phone', type: 'phone', mask: 4 }, mail: { name: 'Mail', type: 'email' }, files: { name: 'Files', type: 'file' }, site: { name: 'Site', type: 'url' }, vip: { name: 'Vip', type: 'bool' }, born: { name: 'Born', type: 'date' }, notes: { name: 'Notes', type: 'long' }, secret_key: { name: 'Key', type: 'secret' } } },
      m_deals: { name: 'Monkey deals', title: 'deal', fields: { deal: { name: 'Deal', type: 'text', required: true }, client: { name: 'Client', type: 'link', base: 'bases.m_clients' }, stage: { name: 'Stage', type: 'list', options: [{ id: 'new', label: 'New' }, { id: 'talks', label: 'Talks' }, { id: 'won', label: 'Won', color: 'green' }, { id: 'lost', label: 'Lost', color: 'red' }] }, sum: { name: 'Sum', type: 'money', currency: 'USD' }, count: { name: 'Count', type: 'number' }, at: { name: 'When', type: 'datetime' }, day: { name: 'Day', type: 'date' }, owner: { name: 'Owner', type: 'user' }, team: { name: 'Team', type: 'team' } } },
      m_visits: { name: 'Monkey visits', title: 'visitor', fields: { visitor: { name: 'Visitor', type: 'text' }, time: { name: 'Time', type: 'datetime', slot: { minutes: 60, ahead: 30, notice: 0 } } } },
    },
    calculators: { delivery: { name: 'Delivery price', fields: [{ id: 'sum', name: 'Sum', type: 'number' }], lines: [{ id: 'total', name: 'Total', type: 'number', expr: '{sum} * 2', show: 'big' }] } },
    papers: { m_bill: { name: 'Monkey bill', source: { kind: 'base', baseId: 'bases.m_clients' }, title: 'Bill {{doc.no}}', formats: ['pdf'], number: { mask: '{no}', digits: 3, yearly: false }, blocks: [{ id: 'h', kind: 'heading', text: 'Bill {{doc.no}}', size: 'big', align: 'left' }] } },
    reports: {
      m_count: { name: 'Clients this month', config: { source: 'base', of: 'bases.m_clients', period: { field: null, kind: 'month' }, measures: [{ id: 'n', name: 'Clients', fn: 'count' }], view: 'number' } },
      m_stages: { name: 'Deals by stage', config: { source: 'base', of: 'bases.m_deals', period: { field: null, kind: 'all' }, groups: [{ field: 'stage' }], measures: [{ id: 'n', name: 'Deals', fn: 'count' }], view: 'bars' } },
    },
    webhooks: { site: { name: 'Site hook', url: 'https://example.com/hooks', events: ['row.created'], bases: ['bases.m_visits'] } },
    knowledge: { rules: { name: 'House rules', writers: { everyone: true } } },
    articles: { vacation: { name: 'Vacation', section: 'knowledge.rules', text: '## How to ask\n\nPick the dates, then press the button.\n\n- one\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |' } },
    shiftKinds: { day: { name: 'Day', from: '09:00', to: '18:00', rest: 60, color: 'teal' }, night: { name: 'Night', from: '20:00', to: '08:00', rest: 60, color: 'indigo' } },
    shiftRules: { minRest: 12, keep: 45, swaps: 'free', see: 'all' },
    worktime: { shifts: true },
    inbox: { base: 'bases.m_clients', phone: 'phone', email: 'mail' },
    portal: { on: true, base: 'bases.m_clients', email: 'mail' },
    replies: { hello: { name: 'Hello', text: 'Hello! My name is {{me}}.' } },
    connections: { stock_api: { name: 'Stock service', about: 'Leftovers', url: 'https://mcp.example.com/mcp', auth: 'none', tools: [{ name: 'find', changes: false }] } },
    mailboxes: { info: { name: 'Sales mail', address: 'info@example.com', sender: 'Sales', smtp: { host: 'smtp.example.com', port: 465, tls: 'ssl' }, imap: { host: 'imap.example.com', port: 993, tls: 'ssl' }, hourly: 40 } },
    telegramBots: { work_bot: { name: 'Work bot', kind: 'staff', menu: [{ kind: 'tasks', name: 'My tasks', command: 'tasks' }] }, client_bot: { name: 'Client bot', kind: 'client', greeting: 'Hello!' } },
    telegramGroups: { duty: { name: 'On duty', bot: 'telegramBots.work_bot', rules: [{ process: null, events: ['late', 'stuck'] }] } },
    mail: { system: 'mailboxes.info', details: true },
    updates: { source: 'https://releases.example.com/versions.json' },
    sections: { m_room: { name: 'Monkey room', icon: 'users', blocks: [{ id: 'a', kind: 'base', baseId: 'bases.m_deals' }, { id: 'b', kind: 'text', text: 'Hello **there**' }] } },
  } as Record<string, Json>,
};
const SHARED = ['Report the leftovers', 'Call the supplier', 'Check the office', 'Order paper', 'Clean the desk'];
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export async function fill(x: Farm, given: string, o: { small?: boolean } = {}): Promise<Made> {
  const admin = await x.person('admin').enter(given);
  const gaps: string[] = [];
  const pages: string[] = [];
  const outside: string[] = [];
  const client = ['/portal', '/portal/documents', '/portal/messages', '/portal/profile'];
  const attempt = async <T>(what: string, run: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await run();
    } catch (e) {
      gaps.push(`${what}: ${String((e as Error).message).split('\n')[0].slice(0, 400)}`);
    }
  };
  const apply = async (body: object) => {
    const plan = await admin.post('/config/plan', { ...body, publish: true });
    const wrong = (plan.problems ?? plan.errors ?? []) as Json[];
    if (wrong.length) throw new Error(JSON.stringify(wrong).slice(0, 900));
    return admin.post('/config/apply', { ...body, publish: true, stamp: plan.stamp });
  };

  // Люди: по одному на каждую роль и ещё двое, чтобы было кого выбирать.
  let names = await admin.get('/directory');
  const roles = Object.fromEntries((await x.sql<{ id: string; key: string }[]>`select id, key from roles where key is not null`).map((r) => [r.key, r.id]));
  const [team1, team2] = names.teams as Json[];
  const people = { admin } as Record<Who, Person>;
  for (const who of ROLES.filter((r) => r !== 'admin')) {
    const made = await admin.post('/users', { name: NAMES[who as keyof typeof NAMES], login: who, roleIds: [roles[who]], teamId: who === 'hr' || who === 'findir' ? team2.id : team1.id });
    people[who] = await x.person(who).enter(made.password);
  }
  for (const [login, name] of [['junior2', 'Jack Doyle'], ['sales2', 'Sam Boyd']]) await admin.post('/users', { name, login, roleIds: [roles[login.slice(0, -1)]], teamId: team1.id });
  await admin.patch(`/teams/${team1.id}`, { leadId: people.lead.id });
  await admin.patch(`/teams/${team2.id}`, { leadId: people.findir.id });

  for (const id of o.small ? ['stock', 'documents'] : ['agency', 'stock', 'subscriptions', 'newsletter', 'documents', 'payouts']) await attempt(`шаблон ${id}`, () => apply({ templateId: id }));
  // Каждый раздел отдельно: если один не подошёл, остальные всё равно будут. Сначала то, на что ссылаются.
  const parts = Object.entries(DOC.parts);
  if (!(await attempt('весь документ', () => apply({ doc: DOC })))) for (const [key, part] of parts) await attempt(`раздел ${key}`, () => apply({ doc: { version: 1, parts: { [key]: part } } }));

  names = await admin.get('/directory');
  const idOf = (kind: string, name: string): string => (names[kind] as Json[])?.find((r) => r.name === name)?.id;
  const keyed = async (table: string) => Object.fromEntries((await x.sql.unsafe<{ id: string; key: string }[]>(`select id, key from ${table} where key is not null`)).map((r) => [r.key, r.id]));
  const [bases, processes] = [await keyed('bases'), await keyed('processes')];
  const fields = async (baseId: string): Promise<Record<string, string>> => Object.fromEntries((await admin.get(`/bases/${baseId}`)).fields.map((f: Json) => [f.name, f.id]));

  // Строки
  const [clients, deals, visits] = ['Monkey clients', 'Monkey deals', 'Monkey visits'].map((n) => idOf('bases', n));
  const rows: Record<string, string[]> = { clients: [], deals: [], services: [], accounts: [], orders: [], goods: [] };
  const add = async (key: string, baseId: string, data: object) => void (await attempt(`строка ${key}`, async () => rows[key].push((await admin.post(`/bases/${baseId}/rows`, { data })).row.id)));
  if (clients) {
    const f = await fields(clients);
    for (let i = 1; i <= 24; i++) await add('clients', clients, { [f.Title]: `Client ${i}`, [f['First name']]: `Alex ${i}`, [f.Phone]: `+1 202 555 0${100 + i}`, [f.Mail]: `client${i}@example.com`, [f.Site]: 'https://example.com', [f.Vip]: i % 3 === 0, [f.Born]: `199${i % 10}-0${1 + (i % 9)}-11`, [f.Notes]: `Note ${i}\nsecond line`, [f.Key]: `key-${i}-value` });
    // Похожие строки: для поиска повторов.
    await add('clients', clients, { [f.Title]: 'Client 1', [f['First name']]: 'Alex 1', [f.Phone]: '+1 202 555 0101' });
  }
  if (deals) {
    const got = await admin.get(`/bases/${deals}`);
    const f = Object.fromEntries(got.fields.map((q: Json) => [q.name, q.id]));
    const stage = got.fields.find((q: Json) => q.name === 'Stage')?.options ?? [];
    for (let i = 1; i <= 18; i++) await add('deals', deals, { [f.Deal]: `Deal ${i}`, [f.Client]: rows.clients[i] ? [rows.clients[i]] : undefined, [f.Stage]: stage[i % 4]?.id, [f.Sum]: 10_000 + i * 750, [f.Count]: i, [f.When]: `${day(i % 9)}T1${i % 9}:00:00Z`, [f.Day]: day(i % 12), [f.Owner]: people.sales.id, [f.Team]: team1.id });
    await attempt('вид доски', () => admin.post(`/bases/${deals}/views`, { name: 'Board', type: 'board', shared: true, config: { groupBy: f.Stage } }));
  }
  for (let i = 1; i <= 14; i++) {
    await add('services', bases.services, { srv_name: `Service ${i}`, srv_status: i % 4 ? 'ready' : 'testing', srv_country: ['de', 'gb', 'pl', 'tr'][i % 4], srv_url: `https://service${i}.example`, srv_reward: 500 + i * 100, srv_currency: 'USD', srv_note: 'Check the login' });
    await add('accounts', bases.accounts, { acc_name: `Account ${i}`, acc_status: 'active', acc_country: ['de', 'gb', 'pl', 'tr'][i % 4], acc_quality: 'high', acc_login: `user${i}@example.com`, acc_password: `pass-${i}`, acc_note: `Note ${i}` });
    await add('orders', bases.orders, { ord_buyer: `Buyer ${i}`, ord_type: 'key', ord_amount: 1000 * i, ord_currency: 'USD', ord_payment: i % 3 ? 'paid' : 'waiting', ord_contact: `buyer${i}@example.com` });
    await add('goods', bases.goods, { good_name: `Key ${i}`, good_type: 'key', good_status: 'stock', good_price: 900 * i, good_currency: 'USD', good_content: `CODE-${i}-${i * 77}` });
  }
  // В остальных базах готовых решений хотя бы по три строки: иначе в формах, где строку выбирают, выбирать не из чего.
  const first = async (id: string): Promise<string | undefined> => (await x.sql`select id from rows where base_id = ${id} limit 1`)[0]?.id;
  const value = async (q: Json, i: number): Promise<unknown> => {
    if (q.type === 'link') { const id = q.linkBaseId && (await first(q.linkBaseId)); return id ? [id] : undefined; }
    const plain: Record<string, unknown> = { number: i, money: 1000 * i, date: day(i), datetime: `${day(i)}T10:00:00.000Z`, email: `person${i}@example.com`, phone: `+1 202 555 02${10 + i}`, url: 'https://example.com', bool: true, user: people.lead.id, team: team1.id, currency: 'USD' };
    return q.options?.length ? (q.type === 'multi' ? [q.options[0].id] : q.options[0].id) : plain[q.type] ?? `${q.name} ${i}`;
  };
  // Сначала то, на что ссылаются другие: их обязательная ссылка заполнится со второго раза.
  const fillEmpty = async () => {
    for (const again of [false, true]) for (const [key, id] of Object.entries((await keyed('bases')) as Record<string, string>)) {
      if (await first(id)) continue;
      const got = await admin.get(`/bases/${id}`);
      const need = got.fields.filter((q: Json) => q.required);
      for (let i = 1; i <= 3; i++) {
        const data = Object.fromEntries(await Promise.all(need.map(async (q: Json) => [q.id, await value(q, i)])));
        if (!again && Object.values(data).includes(undefined)) break;
        await attempt(`строка ${key}`, () => admin.post(`/bases/${id}/rows`, { data }));
      }
    }
  };
  await fillEmpty();

  // Заявки: на каждый процесс по одной, чтобы у каждой роли были задачи.
  const starts: [who: Who, process: string, data: Json][] = [
    ...SHARED.map((what, i): [Who, string, Json] => [i % 2 ? 'lead' : 'admin', 'assignment', { as_who: [people.junior.id, people.lead.id, people.admin.id, people.sales.id, people.junior.id][i], as_what: what }]),
    ['tester', 'service_testing', { sv_title: 'New service', sv_url: 'https://new.example', sv_country: 'de', sv_reward: 1500, sv_note: 'Look closely' }],
    ['tester', 'service_tasks', { jt_service: [rows.services[0]] }],
    ['lead', 'payment', {}],
  ];
  for (const [who, key, data] of starts) {
    const made = processes[key] && (await attempt(`запуск ${key}`, () => people[who].post(`/processes/${processes[key]}/start`, { data })));
    if (made && pages.filter((p) => p.startsWith('/requests/')).length < 3) pages.push(`/requests/${made.requestId}`);
  }
  // Процесс со ссылкой для человека без входа.
  const linked = await attempt('процесс со ссылкой', async () => {
    const kindId = (await admin.get('/directory')).kinds[0].id;
    const { id } = await admin.post('/processes', { kindId, name: 'Monkey link' });
    const now = await admin.get(`/processes/${id}`);
    const def = { ...now.def, start: { kind: 'link' }, title: 'Letter from {{data.lk_name}}', form: [{ id: 'lk_name', name: 'Your name', type: 'text', required: true }, { id: 'lk_file', name: 'Photo', type: 'file' }, { id: 'lk_sum', name: 'Amount', type: 'money' }, { id: 'lk_day', name: 'Date', type: 'date' }, { id: 'lk_ok', name: 'I agree', type: 'bool' }], steps: [{ id: 'lk_ask', kind: 'task', who: { kind: 'external', label: 'Client' }, action: 'confirms', form: [{ id: 'lk_yes', name: 'Agree?', type: 'text', required: true }], due: null, late: 'remind', watchers: [] }] };
    const { rev } = await admin.put(`/processes/${id}/draft`, { rev: now.rev, def });
    await admin.post(`/processes/${id}/publish`, { rev });
    const { link } = await admin.post(`/processes/${id}/link`, {});
    const token = String(link.url ?? link.token).split('/').at(-1)!;
    outside.push(`/start/${token}`);
    const r = await admin.post(`/processes/${id}/start`, { data: { lk_name: 'Mary' } }).catch(() => null);
    const task = r && (await admin.get(`/requests/${r.requestId}`)).now[0];
    if (task?.link) outside.push(`/x/${String(task.link).split('/').at(-1)}`);
    return id;
  });
  if (linked) pages.push(`/processes/${linked}`);
  outside.push('/portal', '/x/no-such-link', '/start/no-such-link', '/agree/no-such-link', '/unsubscribe/no-such-link');

  await attempt('кабинет клиента', async () => {
    const { newPortalProcess } = await import('@crm/shared/portal');
    const { settings } = await admin.get('/settings/portal');
    const f = await fields(clients);
    const profile = ['Title', 'First name', 'Phone', 'Mail', 'Born'].map((name) => ({ id: f[name], name: '', show: 'same', edit: !['Mail', 'Phone'].includes(name) }));
    await admin.put('/settings/portal', { ...settings, on: true, ways: ['email'], title: 'Client room', profile, processes: linked ? [{ ...newPortalProcess(linked), name: 'Write to us', cancel: true, fields: [{ id: 'lk_name', name: 'Name', show: 'same' }, { id: 'lk_day', name: 'Day', show: 'same' }] }] : [] });
    for (const row of rows.clients.slice(0, 2)) await admin.post(`/portal-clients/${row}/invite`, {});
    if (linked) client.push(`/portal/new/${linked}`);
    // Клиент пишет сам: у сотрудников появляется переписка во «Входящих».
    const cookie = `crm_client=${await x.enterClient()}`;
    const ask = async (path: string, body: object) => {
      const r = await fetch(`http://127.0.0.1:${x.port}/api${path}`, { method: 'POST', headers: { 'x-crm': '1', cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`${path} → ${r.status} ${await r.text()}`);
      return r.json() as Promise<Json>;
    };
    await ask('/portal/messages', { text: 'Hello! When will it be ready?' });
    const mine = linked && (await ask(`/portal/processes/${linked}`, { data: { lk_name: 'Mary', lk_ok: true } }));
    if (mine?.id) client.push(`/portal/requests/${mine.id}`);
  });
  await attempt('переписка', async () => {
    const [c] = await x.sql<{ id: string }[]>`select id from dialogs order by created_at desc limit 1`;
    if (c) pages.push(`/inbox/${c.id}`);
    else gaps.push('переписка: пусто');
  });
  await attempt('согласие', async () => {
    const [p] = await x.sql<{ id: string }[]>`select id from papers where key = 'm_bill'`;
    const { id } = await admin.post('/documents', { paperId: p.id, rowId: rows.clients[0] });
    for (let i = 0; i < 60 && (await admin.get(`/documents/${id}`)).status !== 'ready'; i++) await new Promise((done) => setTimeout(done, 250));
    // Согласие просят только у настроенной почты. Пароля у ящика нет, поэтому на время ставим заглушку: ссылка появится, а письмо никуда не уйдёт.
    await x.sql`update mailboxes set secret = '\\x00'`;
    const { consent } = await admin.post(`/documents/${id}/consent`, { address: 'client1@example.com' });
    await x.sql`update mailboxes set secret = null`;
    if (consent.link) outside.push(`/agree/${String(consent.link).split('/').at(-1)}`);
  });

  // Компания: чаты, новости, база знаний, смены
  await attempt('чат', async () => {
    const { id } = await admin.post('/chats', { name: 'Lunch', userIds: [people.lead.id, people.junior.id, people.sales.id] });
    for (const [who, text] of [['admin', 'Where do we go today?'], ['lead', 'Pizza'], ['junior', 'https://example.com is fine']] as const) await people[who].post(`/talk/chats/${id}`, { text, files: [] });
    await people.lead.post('/chats/direct', { userId: people.admin.id });
    pages.push(`/company/chats/${id}`);
  });
  await attempt('новость', async () => {
    const { id } = await admin.post('/news', { title: 'We are moving', text: 'Pack your things on **Friday**.', audience: { everyone: true, roles: [], teams: [] }, must: true, when: 'now' });
    await admin.post('/news', { title: 'Tomorrow', text: 'A quiet day', audience: { everyone: true, roles: [], teams: [] }, when: new Date(Date.now() + 86_400_000).toISOString() });
    pages.push(`/company/news/${id}`);
  });
  await attempt('статья', async () => {
    const [a] = await x.sql<{ id: string }[]>`select id from kb_articles order by created_at desc limit 1`;
    if (a) pages.push(`/knowledge/a/${a.id}`, `/knowledge/a/${a.id}/edit`);
  });
  await attempt('смены', async () => {
    const from = day(0);
    const body = (userId: string | null, d: string) => ({ userId, teamId: userId ? null : team1.id, roleId: null, kindId: null, day: d, from: '09:00', to: '18:00', rest: 60, note: '' });
    await admin.post('/shifts/edit', { add: [body(people.junior.id, day(1)), body(people.sales.id, day(1)), body(people.junior.id, day(2)), body(null, day(3)), body(people.lead.id, day(8))] });
    await admin.post('/shifts/publish', { from, to: day(10) });
    await admin.post('/shifts/edit', { add: [body(people.sales.id, day(4))] });
    await admin.post('/shifts/needs', { teamId: team1.id, roleId: roles.sales, days: [1, 3], from: '09:00', to: '18:00', people: 2 });
  });

  // Деньги
  await attempt('операции', async () => {
    const [acc] = await x.sql<{ id: string }[]>`select id from accounts where currency = 'USD' and archived_at is null limit 1`;
    const [inc] = await x.sql<{ id: string }[]>`select id from categories where kind = 'income' limit 1`;
    const [exp] = await x.sql<{ id: string }[]>`select id from categories where kind = 'expense' and key is null limit 1`;
    for (let i = 0; i < 8; i++) await people.finance.post('/finance/operations', { kind: i % 3 ? 'income' : 'expense', date: day(-i * 4), accountId: acc.id, categoryId: i % 3 ? inc.id : exp.id, amount: String(100 + i * 33), comment: `Payment ${i}` });
    await admin.put('/finance/budget', { month: day(0).slice(0, 7), categoryId: exp.id, amount: '900', company: (await x.sql<{ id: string }[]>`select id from companies where key = 'main'`)[0].id });
  });
  await attempt('начисление', () => people.lead.post('/finance/accruals', { userId: people.junior.id, kind: 'bonus', amount: '50', month: day(0).slice(0, 7), comment: 'Fast work' }));
  await attempt('ведомость', async () => {
    await people.finance.post('/finance/payrolls', { month: day(0).slice(0, 7) });
    pages.push(`/finance/payroll/${day(0).slice(0, 7)}`);
  });
  await attempt('повышение', async () => {
    const [g] = await x.sql<{ id: string; line_id: string }[]>`select id, line_id from grades limit 1`;
    await admin.post(`/motivation/users/${people.sales.id}/grade`, { lineId: g.line_id, gradeId: g.id, reason: 'Agreed at the meeting' });
  });

  // Личное и настройки
  await attempt('отпуск', () => admin.put(`/users/${people.tester.id}/away`, { from: day(5), until: day(12), substituteId: people.lead.id }));
  await attempt('ключ API', () => admin.post('/keys', { name: 'Site key', rights: { scopes: { bases: { '*': 'write' } } } }));
  await attempt('секрет', () => admin.post('/secrets', { name: 'sms', value: 'secret-value-1' }));
  await attempt('пожелание', () => people.junior.post('/wishes', { kind: 'idea', text: 'A bigger button would help me' }));
  await attempt('правило комиссии', async () => {
    const { id } = await admin.post('/motivation/rules', { name: 'Monkey rule', def: { ...(await import('@crm/shared/motivation')).emptyCommission(), processes: [processes.payment], of: ['data.pay_sum'], rate: 3 } });
    pages.push(`/motivation/commissions/${id}`);
  });
  await attempt('модуль', async () => {
    // Модуль написан по-русски, и переводить его некому: в английской системе его слова заменяем, иначе они выглядели бы ошибкой перевода.
    const text = readFileSync(resolve(root, 'examples/modules/rooms/module.json'), 'utf8');
    let n = 0;
    const file = JSON.parse(x.lang === 'en' ? text.replace(/"[^"\\]*[А-Яа-яЁё][^"\\]*"/g, () => `"Room text ${++n}"`) : text);
    const p = await admin.post('/modules/preview', { file });
    await admin.post('/modules', { file, stamp: p.stamp, consent: true });
    await fillEmpty();
    pages.push(`/settings/modules/${file.id}`);
  });

  // Адреса с номером: по одному на каждый вид страниц.
  const one = async (sql: string, path: (id: string) => string) => attempt(path(':id'), async () => {
    const [r] = await x.sql.unsafe<{ id: string }[]>(sql);
    if (r) pages.push(path(r.id));
    else gaps.push(`${path(':id')}: пусто`);
  });
  if (deals) pages.push(`/bases/${deals}`, `/bases/${deals}?row=${rows.deals[0]}`, `/bases/${deals}/settings`);
  if (clients) pages.push(`/bases/${clients}`, `/bases/${clients}?row=${rows.clients[0]}`, `/bases/${clients}/doubles`);
  if (visits) pages.push(`/bases/${visits}`);
  pages.push(`/bases/${bases.staff}`, `/bases/${bases.services}`);
  for (const key of ['service_testing', 'service_tasks', 'payment'].filter((k) => processes[k])) pages.push(`/processes/${processes[key]}`);
  await one(`select id from sections where archived_at is null order by created_at desc limit 1`, (id) => `/s/${id}`);
  await one(`select id from sections where archived_at is null order by created_at desc limit 1`, (id) => `/settings/sections/${id}`);
  await one(`select id from reports where archived_at is null order by created_at desc limit 1`, (id) => `/reports/${id}`);
  await one(`select id from reports where archived_at is null order by created_at desc limit 1`, (id) => `/reports/${id}/edit`);
  await one(`select id from roles where not is_admin order by position limit 1`, (id) => `/people/roles/${id}`);
  await one(`select id from calculators limit 1`, (id) => `/calculators/${id}`);
  await one(`select id from calculators limit 1`, (id) => `/calculators/${id}/edit`);
  await one(`select id from papers limit 1`, (id) => `/papers/${id}`);
  await one(`select id from tasks where status in ('open', 'active', 'new', 'free', 'taken') order by created_at limit 1`, (id) => `/tasks/${id}`);
  pages.push(`/company/people/${people.lead.id}`, `/me/team/${people.junior.id}`);
  // Подсказки первого дня закрывали бы половину экрана: их показывает и отдельный обход.
  for (const who of ROLES) await attempt(`пароль ${who}`, () => x.sql`update users set must_change_password = false where login = ${who}`);
  void PASSWORD;
  return { pages: [...new Set(pages)], outside, client, gaps };
}
