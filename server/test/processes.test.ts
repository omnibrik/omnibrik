import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
// Приложение загружается первым: модули ссылаются на него по кругу.
import { testApp, type Client, type TestApp } from './helpers.ts';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { FULL_BASE, NO_BASE } from '@crm/shared/rights';
import { getAction, registerAction } from '../src/core/actions.ts';
import { sealSecret } from '../src/core/security.ts';
import { network } from '../src/modules/engine/http.ts';
import { readDef } from '../src/modules/processes/schema.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { publishSeeds, SEED_PROCESSES } from '../src/seed/processes.ts';

let t: TestApp;
let author: Client;
let kindId: string;
before(async () => {
  t = await testApp();
  await t.sql`insert into roles (key, name) values ('author', 'Автор процессов'), ('money', 'Казначей')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'processes', 'true' from roles where key = 'author'`;
  author = await t.user({ roles: ['author'] });
  kindId = await t.id('process_kinds', 'sales');
});
after(() => t.close());

const all = { match: 'all' as const, items: [] };
const note: Step = { id: 'n1', kind: 'notify', who: { kind: 'starter' }, text: 'Готово' };
const withSteps = (...steps: Step[]): ProcessDef => ({ ...emptyDef(), steps });
const create = async (who: Client, name: string, def?: ProcessDef) => {
  const r = await who.post('/processes', { kindId, name, ...(def ? { def } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id as string;
};
const publish = async (who: Client, id: string) => who.post(`/processes/${id}/publish`, { rev: (await who.get(`/processes/${id}`)).body.rev });

test('устаревший черновик не затирает чужую правку, даже если правят одновременно', async () => {
  const id = await create(author, 'Правки');
  const { rev } = (await author.get(`/processes/${id}`)).body;
  const save = (who: Client, title: string) => who.put(`/processes/${id}/draft`, { rev, def: { ...withSteps(note), title } });
  const results = await Promise.all([save(author, 'первый'), save(t.admin, 'второй'), save(author, 'третий')]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  const now = (await author.get(`/processes/${id}`)).body;
  assert.equal(now.rev, rev + 1);
  assert.equal(now.def.title, ['первый', 'второй', 'третий'][results.findIndex((r) => r.status === 200)]);
  assert.equal((await author.post(`/processes/${id}/publish`, { rev })).status, 409, 'нельзя опубликовать то, чего не видел');
});

test('публикация с ошибками отклонена, без ошибок создаёт версию и событие', async () => {
  const id = await create(author, 'Публикация', withSteps({ ...note, who: null, text: '' } as Step));
  const refused = await publish(author, id);
  assert.equal(refused.status, 422);
  assert.match(refused.body.error.fields.n1, /кому сообщить[\s\S]*Пустой текст/);
  assert.equal((await author.get(`/processes/${id}`)).body.published, null);

  await author.put(`/processes/${id}/draft`, { rev: 1, def: withSteps(note) });
  assert.equal((await publish(author, id)).body.version, 1);
  assert.equal((await publish(author, id)).body.version, 1, 'без изменений новая версия не нужна');
  await author.put(`/processes/${id}/draft`, { rev: 2, def: withSteps({ ...note, text: 'Новый текст' } as Step) });
  assert.equal((await author.get(`/processes/${id}`)).body.changed, true);
  assert.equal((await publish(author, id)).body.version, 2);
  const [{ n }] = await t.sql`select count(*) as n from outbox where kind = 'process_published' and payload ->> 'processId' = ${id}`;
  assert.equal(n, 2);

  const back = await author.post(`/processes/${id}/versions/1/restore`, { rev: 3 });
  assert.equal(back.body.def.steps[0].text, 'Готово');
  const list = (await author.get(`/processes/${id}/versions`)).body;
  assert.deepEqual(list.map((v: any) => [v.version, v.current]), [[2, true], [1, false]], 'возврат в черновик не меняет работающую версию');

  await author.post(`/processes/${id}/archive`);
  assert.equal((await t.sql`select 1 from outbox where kind = 'process_archived' and payload ->> 'processId' = ${id}`).length, 1);
  assert.equal((await author.put(`/processes/${id}/draft`, { rev: 4, def: withSteps(note) })).status, 409);
  await author.post(`/processes/${id}/restore`);
  assert.equal((await author.get(`/processes/${id}`)).body.archived, false);
});

test('автор без права на базу, деньги, действие или сервис не может опубликовать такой шаг', async () => {
  registerAction({ id: 'test.secret', name: 'Тайное действие', about: '', inputs: [], outputs: [], cap: 'users', run: async () => ({}) });
  const [orders, staff] = [await t.id('bases', 'orders'), await t.id('bases', 'staff')];
  const money = { id: 'money', kind: 'money', op: 'income', categoryId: await t.id('categories', 'sales'), accountId: await t.id('accounts', 'Основной'), amount: { value: 100 }, who: null, comment: '' } as Step;
  const steps: Step[] = [
    { id: 'add', kind: 'record', op: 'create', baseId: orders, target: 'source', filter: all, set: [{ fieldId: 'ord_buyer', value: { value: 'Анна' } }] },
    { id: 'edit', kind: 'record', op: 'update', baseId: orders, target: 'step:add', filter: all, set: [{ fieldId: 'ord_contact', value: { value: '1' } }] },
    { id: 'give', kind: 'issue', baseId: orders, filter: all, who: { kind: 'starter' }, perTake: 1, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'new', returnHours: null, short: 'partial', exclusive: true, editable: [] },
    money, { ...money, id: 'salary', op: 'accrual', who: { kind: 'starter' } } as Step,
    { id: 'act', kind: 'action', action: 'test.secret', inputs: {} },
    { id: 'web', kind: 'http', method: 'GET', url: 'https://example.com', headers: [], body: '', secret: null, save: [], onError: 'stop' },
  ];
  const id = await create(author, 'Чужие права', withSteps(...steps));
  const refused = await publish(author, id);
  assert.deepEqual(Object.keys(refused.body.error.fields).sort(), ['act', 'add', 'edit', 'give', 'money', 'salary', 'web']);

  // Право только добавлять строки не даёт их менять и раздавать.
  const grant = (object: string, objectId: string, rights: unknown) => t.sql`insert into grants (role_id, object, object_id, rights)
    select id, ${object}, ${objectId}, ${t.sql.json(rights as never)} from roles where key = 'author' on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
  await grant('base', orders, { ...NO_BASE, create: true });
  for (const cap of ['finance_operate', 'payroll_prepare', 'users', 'settings']) await grant('cap', cap, true);
  assert.deepEqual(Object.keys((await publish(author, id)).body.error.fields).sort(), ['edit', 'give']);
  await grant('base', orders, { ...FULL_BASE, hidden: ['ord_contact'] });
  assert.match((await publish(author, id)).body.error.fields.give, /не все поля/, 'скрытое поле нельзя раздать другим');
  await grant('base', orders, FULL_BASE);
  assert.equal((await publish(author, id)).status, 200);

  // Личные поля не достать через связь: ни в уведомлении, ни в условии.
  await grant('base', staff, FULL_BASE);
  const leak = { ...withSteps({ ...note, text: 'Ставка: {{data.who.st_rate}}' } as Step), form: [{ id: 'who', name: 'Кто', type: 'link', linkBaseId: staff }] } as ProcessDef;
  assert.match((await publish(author, await create(author, 'Утечка', leak))).body.error.fields.n1, /Ставка в месяц/);

  // Человек без входа в CRM не увидит внутренний список, а про личные данные в тексте автор предупреждён.
  const outside = (form: ProcessDef['form'], action: string): ProcessDef => ({ ...leak, steps: [{ id: 'ext', kind: 'task', who: { kind: 'external', label: 'Кандидат' }, action, form, due: null, late: 'remind', watchers: [] }] });
  const world = await loadWorld(t.sql, (await t.admin.get('/me')).body.access);
  assert.match(checkDef(outside([{ id: 'r', name: 'Роль', type: 'text', pick: 'role' }], 'выбирает'), world).issues[0].text, /без входа/);
  const [warning] = checkDef(outside([], 'видит {{data.who.st_rate}}'), world).issues;
  assert.deepEqual([warning.warn, /личные данные/.test(warning.text)], [true, true]);
  assert.match(checkDef(outside([], 'видит {{data.gone}}'), world).issues[0].text, /которого уже нет/);

  // Чужой процесс с деньгами нельзя запустить из своего.
  const target = await t.id('processes', 'payment');
  const nested = await create(author, 'Через подпроцесс', withSteps({ id: 'sub', kind: 'subprocess', processId: target, wait: false, inputs: [] }));
  assert.match((await publish(author, nested)).body.error.fields.sub, /запускать процесс/);
});

test('чужой черновик не читается и не меняется', async () => {
  const id = await create(author, 'Личный черновик', withSteps(note));
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  for (const url of ['', '/versions', '/access', '/link']) assert.equal((await lead.get(`/processes/${id}${url}`)).status, 403, url);
  assert.equal((await lead.put(`/processes/${id}/draft`, { rev: 1, def: withSteps() })).status, 403);
  for (const [url, body] of [['/publish', { rev: 1 }], ['/archive', {}], ['/link', {}], ['/versions/1/restore', { rev: 1 }]] as const) assert.equal((await lead.post(`/processes/${id}${url}`, body)).status, 403, url);
  assert.equal((await lead.patch(`/processes/${id}`, { name: 'Моё' })).status, 403);
  assert.equal((await lead.post('/processes', { kindId, name: 'Копия', copyOf: id })).status, 403);
  assert.equal((await lead.get('/processes')).body.some((p: any) => p.id === id), false);

  // Тот, кто следит, видит работающую версию, а не черновик, и без настроек запросов в сервисы.
  const web: Step = { id: 'web', kind: 'http', method: 'GET', url: 'https://example.com/?key=тайна', headers: [], body: '', secret: null, save: [], onError: 'stop' };
  const mine = await create(t.admin, 'С запросом', withSteps(web));
  await publish(t.admin, mine);
  await t.admin.put(`/processes/${mine}/draft`, { rev: 1, def: { ...withSteps(web), title: 'черновик' } });
  const seen = await lead.get(`/processes/${mine}`);
  assert.equal(seen.status, 200);
  assert.equal(seen.body.def.title, '');
  assert.equal(JSON.stringify(seen.body).includes('тайна'), false);
  assert.equal(seen.body.grant.edit, false);
});

test('ссылку запуска перевыпускает только тот, кто меняет процесс', async () => {
  const id = await create(author, 'Анкета', { ...withSteps(note), start: { kind: 'link' } });
  assert.equal((await author.get(`/processes/${id}/link`)).body.link, null);
  await publish(author, id);
  const first = (await author.get(`/processes/${id}/link`)).body.link.url;
  assert.match(first, /\/start\/[\w-]{40,}$/);
  const sales = await t.user({ roles: ['sales'] });
  assert.equal((await sales.get(`/processes/${id}/link`)).body.link.url, first, 'менеджер может отправить ссылку покупателю');
  assert.equal((await sales.post(`/processes/${id}/link`)).status, 403);
  const next = (await author.post(`/processes/${id}/link`)).body.link.url;
  assert.notEqual(next, first);
});

test('проверка запроса: только с правом настроек, без внутренней сети и без показа секрета', async () => {
  const seen: { path: string; body: string; key: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ path: req.url!, body, key: String(req.headers['x-key']) });
      res.end(JSON.stringify({ data: { rate: 92.5 }, echo: req.headers['x-key'] }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await t.sql`insert into secrets (name, value) values ('Ключ', ${sealSecret('очень-тайно'.replace(/[^a-z]/g, 'k'))})`;
  const step: Step = {
    id: 'h', kind: 'http', method: 'POST', url: `http://127.0.0.1:${port}/r?q={{data.a}}`, headers: [{ name: 'X-Key', value: '{{secret}}' }], body: '{"text": "Привет, {{data.a}}", "n": {{data.n}}}',
    secret: 'Ключ', save: [{ path: 'data.rate', field: { id: 'r', name: 'Курс', type: 'number' } }], onError: 'stop',
  };
  const values = { 'data.a': 'а "б"&в', 'data.n': 5 };
  const lead = await t.user({ roles: ['lead'] });
  assert.equal((await lead.post('/processes/http-test', { step, values })).status, 403);
  assert.match((await t.admin.post('/processes/http-test', { step, values })).body.error.message, /внутреннюю сеть/);
  const guard = network.isInternal;
  network.isInternal = () => false;
  try {
    const r = (await t.admin.post('/processes/http-test', { step, values })).body;
    assert.deepEqual([r.status, r.saved], [200, [{ name: 'Курс', path: 'data.rate', value: 92.5 }]]);
    assert.deepEqual([seen[0].path, JSON.parse(seen[0].body)], [`/r?q=${encodeURIComponent('а "б"&в')}`, { text: 'Привет, а "б"&в', n: 5 }]);
    assert.equal(seen[0].key, 'k'.repeat(11));
    assert.equal(JSON.stringify(r).includes('kkkkkkkkkkk'), false, 'секрет в ответе скрыт');
  } finally {
    network.isInternal = guard;
    server.close();
  }
});

test('виды процессов: право, доступ и архив', async () => {
  const lead = await t.user({ roles: ['lead'] });
  const body = { name: 'Маркетинг', icon: 'megaphone', color: 'pink', about: '' };
  assert.equal((await lead.post('/kinds', body)).status, 403);
  const { id } = (await author.post('/kinds', body)).body;
  await author.post('/processes', { kindId: id, name: 'Реклама' });
  assert.equal((await author.patch(`/kinds/${id}`, { archived: true })).status, 409);
  const access = (await author.get(`/kinds/${id}/access`)).body;
  const findir = access.find((r: any) => r.roleId === access.find((x: any) => x.inherited.watch === 'all' && !x.admin).roleId);
  assert.deepEqual([findir.own, findir.inherited.start], [null, false], 'правило по умолчанию видно как унаследованное');
});

test('удалённые база, роль и поле не мешают открыть процесс, проверка их называет', async () => {
  const goods = await t.id('bases', 'goods');
  const [role] = await t.sql`select id from roles where key = 'money'`;
  const id = await create(t.admin, 'Старый', withSteps(
    { id: 's1', kind: 'task', who: { kind: 'role', roleId: role.id, team: 'any' }, action: 'смотрит', form: [], due: null, late: 'remind', watchers: [] },
    { id: 's2', kind: 'record', op: 'create', baseId: goods, target: 'source', filter: all, set: [{ fieldId: 'good_price', value: { value: 1 } }] },
  ));
  assert.equal((await publish(t.admin, id)).status, 200);
  await t.sql`update fields set archived_at = now() where id = 'good_price'`;
  await t.sql`delete from roles where key = 'money'`;
  assert.equal((await t.admin.get(`/processes/${id}`)).status, 200);
  const { fields } = (await publish(t.admin, id)).body.error;
  assert.match(fields.s1, /роли больше нет/);
  assert.match(fields.s2, /которого уже нет/);
  await t.sql`update fields set archived_at = null where id = 'good_price'`;
});

test('готовые процессы проходят проверку и публикуются, когда появляются нужные действия', async () => {
  const missing = ['payroll.create', 'payroll.approve', 'payroll.pay', 'user.block', 'user.create'].filter((id) => !getAction(id));
  const input = (id: string, type = 'text') => ({ id, name: id, type }) as never;
  const contract: Record<string, [string, string][][]> = {
    'payroll.create': [[['month', 'date']], [['payrollId', 'text'], ['total', 'money']]], 'payroll.approve': [[['payrollId', 'text']], []], 'payroll.pay': [[['payrollId', 'text'], ['accountId', 'text']], []],
    'user.block': [[['userId', 'user']], []], 'user.create': [[['name', 'text'], ['roleId', 'text'], ['teamId', 'team']], [['userId', 'user'], ['login', 'text']]],
  };
  for (const id of missing) registerAction({ id, name: id, about: '', cap: 'users', inputs: contract[id][0].map(([a, b]) => input(a, b)), outputs: contract[id][1].map(([a, b]) => input(a, b)), run: async () => ({}) });
  await publishSeeds(t.sql);
  const list = await t.sql`select id, key, name, draft, published from processes where key = any(${SEED_PROCESSES.map((s) => s.key)})`;
  assert.equal(list.length, SEED_PROCESSES.length);
  const access = (await t.admin.get('/me')).body.access;
  for (const p of list) {
    // Основную валюту ещё не выбрали: о ней зарплатным процессам напоминают один раз, и публикации это не мешает.
    const issues = checkDef(p.draft, await loadWorld(t.sql, access, p.id)).issues;
    assert.deepEqual(issues.filter((i) => !/основную валюту/.test(i.text)), [], p.name);
    assert.equal(issues.length, ['payroll', 'advance', 'dismissal'].includes(p.key) ? 1 : 0, p.name);
    assert.equal(p.published, 1, p.name);
    assert.deepEqual(readDef(p.draft), p.draft, `${p.name}: разбор ничего не теряет`);
  }
  // Правка человека не публикуется сама.
  await t.sql`update processes set published = null, draft_rev = 2 where key = 'hiring'`;
  await publishSeeds(t.sql);
  assert.equal((await t.sql`select published from processes where key = 'hiring'`)[0].published, null);
});

test('ответственного назначает тот, кто может менять процесс, и менять процесс это не разрешает', async () => {
  const id = await create(author, 'С ответственным', withSteps(note));
  await publish(author, id);
  const [boss, gone] = [await t.user({ roles: ['money'] }), await t.user({ roles: ['money'] })];
  await t.sql`update users set status = 'dismissed' where id = ${gone.id}`;
  const card = (await author.get(`/processes/${id}`)).body;
  assert.deepEqual([card.ownerIds, card.authorId], [null, author.id], 'по умолчанию отвечает автор');
  assert.equal((await boss.get(`/processes/${id}`)).status, 403);

  assert.equal((await author.patch(`/processes/${id}`, { ownerIds: [gone.id] })).status, 400, 'уволенного не выбрать');
  assert.equal((await author.patch(`/processes/${id}`, { ownerIds: [] })).status, 400, 'совсем без ответственного нельзя');
  assert.equal((await author.patch(`/processes/${id}`, { ownerIds: [boss.id] })).status, 200);
  assert.deepEqual((await author.get(`/processes/${id}`)).body.ownerIds, [boss.id]);
  const seen = await boss.get(`/processes/${id}`);
  assert.deepEqual([seen.status, seen.body.grant.watch, seen.body.grant.edit, seen.body.ownerIds], [200, 'all', false, null]);
  assert.equal((await boss.patch(`/processes/${id}`, { ownerIds: [author.id] })).status, 403);

  // Ответственного уволили позже: остальные настройки процесса по-прежнему сохраняются.
  await t.sql`update users set status = 'dismissed' where id = ${boss.id}`;
  assert.equal((await author.patch(`/processes/${id}`, { name: 'Новое имя', ownerIds: [boss.id] })).status, 200);
  assert.equal((await author.patch(`/processes/${id}`, { ownerIds: null })).status, 200);
});

test('«Поручение»: запускают все, кроме джуна, автор возвращает на доработку с комментарием и принимает', async () => {
  const processId = await t.id('processes', 'assignment');
  const [seller, junior, tester] = [await t.user({ roles: ['sales'] }), await t.user({ roles: ['junior'] }), await t.user({ roles: ['tester'] })];
  for (const role of ['tester', 'lead', 'sales', 'finance', 'findir', 'hr']) assert.equal((await (await t.user({ roles: [role] })).get('/processes')).body.find((p: any) => p.id === processId)?.grant.start, true, role);
  const data = { as_who: junior.id, as_what: 'Собрать отчёт', as_until: '2030-01-15' };
  assert.equal((await junior.post(`/processes/${processId}/start`, { data })).status, 404, 'джуну процесс не открыт');

  const started = await seller.post(`/processes/${processId}/start`, { data });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const task = async (who: Client) => (await who.get('/tasks')).body.find((x: any) => x.requestId === started.body.requestId);
  const first = (await junior.get(`/tasks/${(await task(junior)).id}`)).body;
  assert.match(first.action, /Собрать отчёт/);
  assert.ok(first.context.some((c: any) => c.value === '2030-01-15'), 'исполнитель видит срок');
  assert.equal((await tester.get(`/requests/${started.body.requestId}`)).status, 404, 'постороннему поручение не видно');

  assert.equal((await junior.post(`/tasks/${first.id}/complete`, { data: { as_result: 'Готово' } })).status, 200);
  assert.equal((await seller.post(`/tasks/${(await task(seller)).id}/decide`, { ok: false, comment: 'Нет итогов', data: {} })).status, 200);
  const again = (await junior.get(`/tasks/${(await task(junior)).id}`)).body;
  assert.match(JSON.stringify(again.returnedWith), /Нет итогов/);
  await junior.post(`/tasks/${again.id}/complete`, { data: { as_result: 'С итогами' } });
  await seller.post(`/tasks/${(await task(seller)).id}/decide`, { ok: true, comment: '', data: {} });
  assert.equal((await seller.get(`/requests/${started.body.requestId}`)).body.status, 'done');
});
