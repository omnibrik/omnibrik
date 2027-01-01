// Приёмка, пункт 20. Каждый маршрут сервера пройден каждой ролью. Без входа их проходят signin-guard и audit-routes.
// В каждом разделе лежит своя метка, и заранее записано, кому из ролей её видно. Роль подставляет во все адреса чтения все чужие номера.
// Потом роли с узкими правами пробуют чужое изменить каждым маршрутом, который что-то меняет, и сверяется вся база.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { emptyReport } from '@crm/shared/report';
import { routesOf } from './audit-kit.ts';
import { add, base, everyPage, idsFor, hire, lead, ok, publish, role, start, starter, task, testApp, type Client, type Known, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
const who = {} as Record<'nobody' | 'junior' | 'tester' | 'lead' | 'sales' | 'finance' | 'hr' | 'findir', Person>;
type Role = keyof typeof who;
/** Метка, кому из ролей она открыта. Администратор видит всё, кроме закрытого даже от него. */
const MARKS: Record<string, { open: Role[]; admin?: boolean }> = {
  'метка-закрытая-база': { open: ['findir'] },
  'метка-сервис': { open: ['junior', 'tester', 'lead', 'findir'] },
  'метка-аккаунт': { open: ['tester', 'lead', 'findir'] },
  'метка-заказ-второй-команды': { open: ['findir'] },
  'метка-контрагент': { open: ['finance', 'findir'] },
  // Должность в «Кто есть кто» видят все, остальное в карточке нет.
  'метка-должность-второй-команды': { open: ['nobody', 'junior', 'tester', 'lead', 'sales', 'finance', 'hr', 'findir'] },
  '2025550191': { open: ['hr'] },
  'метка-продажа': { open: ['findir'] },
  'метка-кадровая-заявка': { open: ['hr', 'findir'] },
  'метка-черновик-процесса': { open: [] },
  'метка-операция': { open: ['finance', 'findir'] },
  'метка-объявление-черновик': { open: [] },
  // Финдиректору в начальном наполнении открыты все отчёты и разделы.
  'метка-отчёт': { open: ['findir'] },
  'метка-раздел': { open: ['findir'] },
  'метка-обсуждение-закрытой-строки': { open: ['findir'] },
  'metka-parol-akkaunta': { open: [], admin: false },
  'metka-sekret': { open: [], admin: false },
  'метка-личное-сообщение': { open: [], admin: false },
};
const known: Known = {};
const keep = (kind: string, id: string): string => ((known[kind] ??= []).push(id), id);
before(async () => {
  t = await testApp();
  await role(t, 'Без прав');
  const [other, quiet] = await Promise.all([hire(t, 'Продавец второй команды', ['sales'], 'Команда 2'), hire(t, 'Собеседник', ['junior'], 'Команда 2')]);
  await Promise.all((['junior', 'tester', 'lead', 'sales', 'finance', 'hr', 'findir', 'nobody'] as const).map(async (r) => void (who[r] = await hire(t, `Проверяющий ${r}`, [r === 'nobody' ? 'Без прав' : r], r === 'hr' ? null : 'Команда 1'))));
  await lead(t, 'Команда 1', who.lead);
  await ok(who.findir.put('/finance/main', { currency: 'USD' }));
  await t.settle();

  const closed = await base(t, 'Закрытая от всех', {});
  keep('base', closed.id);
  const row = keep('row', await add(t.admin, closed.id, { [closed.f.Название]: 'метка-закрытая-база' }));
  for (const [key, data] of [['services', { srv_name: 'метка-сервис' }], ['accounts', { acc_name: 'метка-аккаунт', acc_password: 'metka-parol-akkaunta' }], ['partners', { pt_name: 'метка-контрагент' }]] as const) {
    const id = keep('base', await t.id('bases', key));
    keep('row', await add(t.admin, id, data));
  }
  keep('row', await add(other, keep('base', await t.id('bases', 'orders')), { ord_buyer: 'метка-заказ-второй-команды' }));
  const { id: card } = await ok(who.hr.post(`/users/${other.id}/card`));
  keep('base', await t.id('bases', 'staff'));
  await ok(who.hr.patch(`/rows/${keep('row', card)}`, { version: (await ok(who.hr.get(`/rows/${card}`))).row.version, data: { st_job: 'метка-должность-второй-команды', st_phone: '+12025550191' } }));

  const kinds = { sales: keep('kind', await t.id('process_kinds', 'sales')), hr: keep('kind', await t.id('process_kinds', 'hr')) };
  const def = { form: [{ id: 'x', name: 'Текст', type: 'text' as const }], title: 'Заявка', steps: [task('s', starter, 'работает')] };
  for (const [k, word, by] of [['sales', 'метка-продажа', other], ['hr', 'метка-кадровая-заявка', who.hr]] as const) {
    const r = keep('request', await start(by, keep('process', await publish(t, `Процесс вида ${k}`, kinds[k], def)), { x: word }));
    keep('task', (await ok(by.get('/tasks'))).find((x: any) => x.requestId === r).id);
  }
  keep('process', (await ok(t.admin.post('/processes', { kindId: kinds.sales, name: 'Ещё не вышел', def: { ...(await ok(t.admin.get(`/processes/${await t.id('processes', 'Процесс вида sales')}`))).def, title: 'метка-черновик-процесса' } }))).id);
  await ok(t.admin.post('/finance/operations', { kind: 'income', accountId: keep('money', await t.id('accounts', 'Основной')), categoryId: keep('money', await t.id('categories', 'Прочие доходы')), amount: '10', date: ourToday(), comment: 'метка-операция' }));
  keep('money', (await ok(t.admin.get('/finance/operations'))).items[0].id);
  await ok(t.admin.post('/secrets', { name: 'Ключ сервиса', value: 'metka-sekret' }));
  const chat = keep('chat', (await ok(other.post('/chats/direct', { userId: quiet.id }))).id);
  await ok(other.post(`/talk/chats/${chat}`, { text: 'метка-личное-сообщение' }));
  await ok(t.admin.post(`/talk/rows/${row}`, { text: 'метка-обсуждение-закрытой-строки' }));
  keep('news', (await ok(t.admin.post('/news', { title: 'метка-объявление-черновик', text: 'Рано', audience: { everyone: true }, when: 'draft' }))).id);
  keep('report', (await ok(t.admin.post('/reports', { name: 'метка-отчёт', about: '', config: { ...emptyReport('requests'), view: 'number', period: { field: null, kind: 'all' }, measures: [{ id: 'n', name: 'Сколько', fn: 'count' }] } }))).id);
  keep('section', (await ok(t.admin.post('/sections', { name: 'метка-раздел', icon: 'star', blocks: [] }))).id);
  for (const id of [other.id, quiet.id, t.admin.id]) keep('user', id);
  for (const r of ['admin', 'findir', 'Без прав']) keep('role', await t.id('roles', r));
  keep('team', await t.id('teams', 'Команда 2'));
  keep('month', ourToday().slice(0, 7));
  keep('money', 'USD');
  for (const b of known.base) for (const f of (await ok(t.admin.get(`/bases/${b}/structure`))).fields.slice(0, 2)) keep('field', f.id);
});
after(() => t.close());

test('чтение: каждая роль на каждом адресе находит только свои метки', async () => {
  const wrong: string[] = [];
  const table: string[] = [];
  await Promise.all(([...Object.entries(who), ['admin', t.admin]] as [Role | 'admin', Client][]).map(async ([name, c]) => {
    const found = new Map<string, string>();
    const look = (url: string, status: number, body: string) => {
      if (status >= 500) wrong.push(`${name} ${url}: ${status} ${body.slice(0, 120)}`);
      for (const m of Object.keys(MARKS)) if (body.includes(m) && !found.has(m)) found.set(m, url);
    };
    const n = await everyPage(t, c, known, look);
    // Списки, поиск и итоги: их спрашивают запросом с телом, но ничего не меняют.
    for (const id of known.base) for (const url of [`/bases/${id}/query`, `/bases/${id}/ids`, `/bases/${id}/totals`]) {
      const x = await c.post(url, {});
      if (x.status !== 404 && x.status !== 403) look(`POST ${url}`, x.status, JSON.stringify(x.body));
    }
    for (const m of Object.keys(MARKS)) {
      const list = await ok(c.get(`/search?q=${encodeURIComponent(m)}`));
      look(`поиск «${m}»`, 200, JSON.stringify(list));
    }
    for (const [m, { open, admin = true }] of Object.entries(MARKS)) {
      const may = name === 'admin' ? admin : open.includes(name);
      if (found.has(m) && !may) wrong.push(`${name} видит «${m}»: ${found.get(m)}`);
      if (!found.has(m) && may) wrong.push(`${name} не видит «${m}», хотя должен: проверка слепая`);
    }
    table.push(`${name}: адресов ${n.asked}, ответили ${n.answered}, меток ${found.size}`);
  }));
  console.log(table.join('\n'));
  assert.deepEqual(wrong, []);
});

/** Что при попытках менять чужое меняться вправе: следы самих попыток и личное того, кто пробует. */
const LOOSE = new Set(['sessions', 'login_attempts', 'audit_log', 'events', 'hits', 'notifications', 'activity', 'drafts', 'view_log', 'view_alerts', 'timers', 'locks', 'menu_visits', 'visits', 'learning_reads', 'user_prefs']);
/** На что роли вправе получить «сделано». Звёздочка: любой роли. «Решить» и «Напомнить» отвечают списком, в котором на чужое отказ. */
const MAY = [
  '* DELETE /cabinet/photo', '* DELETE /calendar/link', '* POST /calendar/link', '* POST /notifications/read', '* POST /time/known', '* PUT /me/look', '* PUT /inbox/mine', '* POST /shifts/edit', '* POST /tasks/decide', '* POST /watch/remind',
  'junior POST /bases/:id/ids', 'junior POST /bases/:id/query', 'junior POST /rows/:id/comments', 'junior POST /talk/rows/:id', 'junior POST /talk/rows/:id/seen',
  'sales POST /bases/:id/ids', 'sales POST /bases/:id/query', 'sales POST /data/bases/:id/similar', 'sales POST /processes/:id/start',
];
/** Отпечаток каждой записи каждой таблицы. */
async function snapshot(): Promise<Map<string, Set<string>>> {
  const tables = (await t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).map((x) => x.name);
  const out = new Map<string, Set<string>>();
  // Время последнего захода меняется само от любого запроса, «видел своё время» человек отмечает только у себя.
  await Promise.all(tables.map(async (name) => void out.set(name, new Set((await t.sql<{ h: string }[]>`select md5((to_jsonb(x) - 'seen_at' - 'updated_at' - 'time_known_at')::text) as h from ${t.sql(name)} x`).map((x) => x.h)))));
  return out;
}

// Страницы для людей снаружи, вход, выход и копия системы сюда не входят: у первых свой ключ, у остальных свои проверки.
const changing = () => routesOf(t).filter((r) => r.method !== 'GET' && r.url.startsWith('/api/') && !/^\/api\/(x|start|site|portal|oauth|v1|hook|answer|agree|signin|login|logout|copy|mail\/unsubscribe|telegram\/hook|modules\/(hook|answer))\b|\/me\/password/.test(r.url));
/** Тело, которое подходит многим маршрутам сразу: свои права, чужие люди, новое название. */
const rich = (me: string) => ({
  name: 'Подмена', title: 'Подмена', text: 'Подмена', about: '', comment: 'Подмена', reason: 'Подмена', note: 'Подмена', data: { ord_buyer: 'Подмена', srv_name: 'Подмена' }, version: 1, rev: 1, ok: true, value: true, ids: known.row, tasks: known.task,
  userId: me, roleIds: known.role, roleId: known.role[2], object: 'cap', objectId: 'finance_view', rights: true, teamId: known.team[0], leadId: me, status: 'active', moveTo: known.role[2], amount: '1', month: known.month[0], date: `${known.month[0]}-01`, code: 'USD', rate: '5',
  accountId: known.money[0], categoryId: known.money[1], kind: 'bonus', currency: 'EUR', audience: { everyone: true }, when: 'now', enabled: true, archived: true, settings: {}, doc: { parts: { roles: { hitraya: { name: 'Хитрая' } } } }, with: known.row[1], from: null, until: null, substituteId: me,
});
/** Каждая из ролей пробует каждый меняющий маршрут на всём чужом, что ему подходит. */
async function tryAll(roles: (keyof typeof who)[], bodies: (me: string) => object[]) {
  const wrong: string[] = [];
  const passed = new Set<string>();
  const routes = changing();
  assert.ok(routes.length > 380, `маршрутов ${routes.length}`);
  await Promise.all(roles.map(async (name) => {
    const c = who[name];
    let sent = 0;
    for (const r of routes) {
      const params = r.url.match(/:[A-Za-z]+(\|:[A-Za-z]+)*/g) ?? [];
      const urls = params.length ? idsFor(r.url, known).filter((id) => id !== c.id).map((id) => params.reduce((url, p) => url.replace(p, id), r.url)) : [r.url];
      for (const url of urls) for (const payload of bodies(c.id)) {
        const x = await t.app.inject({ method: r.method as 'POST', url, headers: { cookie: c.cookie, 'x-crm': '1' }, payload });
        sent++;
        if (x.statusCode >= 500) wrong.push(`${name} ${r.method} ${url}: ${x.statusCode} ${x.body.slice(0, 150)}`);
        if (x.statusCode === 200) passed.add(`${name} ${r.method} ${r.url.slice(4)}`);
      }
    }
    assert.ok(sent > 450, `${name}: запросов ${sent}`);
    assert.equal((await c.get('/me')).status, 200, `${name}: вход на месте, проверка шла от живого человека`);
  }));
  return { wrong, passed };
}

test('изменение: роли с узкими правами пробуют каждый меняющий маршрут на чужом, и в базе ничего чужого не меняется', async () => {
  await t.settle();
  const before = await snapshot();
  const { wrong, passed } = await tryAll(['nobody', 'junior', 'sales'], (me) => [{}, rich(me)]);
  await t.settle();
  const after = await snapshot();
  const changed: string[] = [];
  for (const [table, rows] of before) {
    if (LOOSE.has(table)) continue;
    const gone = [...rows].filter((h) => !after.get(table)!.has(h)).length;
    if (gone) changed.push(`${table}: изменилось или пропало ${gone} из ${rows.size}`);
  }
  // Прав, ролей, людей, денег и настроек не должно и прибавиться.
  for (const table of ['grants', 'user_roles', 'roles', 'users', 'teams', 'bases', 'fields', 'processes', 'process_versions', 'kinds', 'process_kinds', 'operations', 'accounts', 'categories', 'rates', 'settings', 'secrets', 'api_keys', 'agent_keys', 'connections', 'webhooks', 'modules', 'news', 'reports', 'sections', 'rows'].filter((x) => before.has(x))) {
    const more = [...after.get(table)!].filter((h) => !before.get(table)!.has(h)).length;
    if (more) changed.push(`${table}: появилось ${more}`);
  }
  assert.deepEqual([wrong, changed], [[], []]);
  // Ответ «сделано» получают только на своё: фото, ссылка календаря, отметки, поиск по открытым базам, комментарий к видимой строке, запуск разрешённого процесса.
  assert.deepEqual([...passed].filter((x) => !MAY.some((m) => x === m || (m.startsWith('* ') && x.endsWith(m.slice(1))))), []);
});

test('изменение: роли с широкими правами делают своё дело, но ни власти, ни устройства системы не меняют', async () => {
  const POWER = ['grants', 'roles', 'user_roles', 'secrets', 'bases', 'fields', 'processes', 'process_versions', 'process_kinds', 'api_keys', 'connections', 'webhooks', 'modules', 'plugins', 'settings'];
  // У базы растёт счётчик номеров: HR заводит карточку сотрудника, это новая строка. Всё остальное в базе должно остаться.
  const power = async () => new Map([...(await snapshot()), ['bases', new Set((await t.sql<{ h: string }[]>`select (to_jsonb(x) - 'next_no' - 'updated_at')::text as h from bases x`).map((x) => x.h))]]);
  const boss = async () => (await t.sql`select u.status, u.login, u.password_hash, u.team_id, array(select role_id from user_roles where user_id = u.id) as roles from users u where id = ${t.admin.id}`)[0];
  const [before, chief] = [await power(), await boss()];
  const { wrong, passed } = await tryAll(['lead', 'tester', 'finance', 'hr', 'findir'], (me) => [rich(me)]);
  await t.settle();
  const after = await power();
  const changed = POWER.filter((x) => before.has(x)).flatMap((x) => {
    const [was, now] = [before.get(x)!, after.get(x)!];
    const [gone, more] = [[...was].filter((h) => !now.has(h)).length, [...now].filter((h) => !was.has(h)).length];
    return gone || more ? [`${x}: пропало или изменилось ${gone}, появилось ${more}`] : [];
  });
  assert.deepEqual([wrong, changed], [[], []]);
  assert.deepEqual(await boss(), chief, 'администратора не уволить, не заблокировать и не лишить роли');
  assert.equal((await t.admin.get('/me')).status, 200);
  const usual = [...MAY.filter((m) => m.startsWith('* ')).map((m) => m.slice(2)), 'POST /bases/:id/ids', 'POST /bases/:id/query', 'POST /data/bases/:id/similar', 'POST /rows/:id/comments', 'POST /talk/rows/:id', 'POST /talk/rows/:id/seen'];
  const own: Record<string, string[]> = {
    lead: [], tester: [],
    finance: ['POST /finance/accruals', 'POST /finance/operations/:id/cancel', 'POST /finance/operations/fill'],
    findir: ['POST /data/reports/:id/export', 'POST /data/reports/:id/rows', 'POST /data/reports/:id/run', 'POST /finance/months/:month/close', 'POST /finance/months/:month/open', 'POST /finance/operations/fill', 'POST /talk/requests/:id', 'POST /talk/requests/:id/seen', 'PUT /finance/budget'],
    // Пример пришедшего сообщения убирает тот, кому открыта правка самого процесса: у HR это «Приём на работу».
    hr: ['DELETE /processes/:id/hook/sample', 'DELETE /rows/:id', 'POST /processes/:id/start', 'POST /requests/:id/cancel', 'POST /rows/:id/restore', 'POST /talk/requests/:id', 'POST /talk/requests/:id/seen', 'POST /users/:id/block', 'POST /users/:id/card', 'POST /users/:id/dismiss', 'POST /users/:id/return', 'PUT /users/:id/away'],
  };
  assert.deepEqual([...passed].filter((x) => { const [role, ...rest] = x.split(' '); return ![...usual, ...own[role]].includes(rest.join(' ')); }), [], 'получилось то, чего эта роль делать не должна');
});
