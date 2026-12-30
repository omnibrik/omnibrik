// Настройки «Присмотра»: всё спорное выбирает администратор, и выбор действует сразу.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import { WATCH_SETTINGS, type StuckPage, type WatchDraft, type WatchPeople, type WatchProcesses, type WatchSettings } from '@crm/shared/watch';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { checkCases, sweepStays } from '../src/modules/watch/check.ts';
import { tellCases } from '../src/modules/watch/tell.ts';

let [t, b]: TestApp[] = [];
let [owner, lead, junior, viewer]: Client[] = [];
before(async () => {
  t = await testApp();
  b = await testApp({ empty: true });
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  owner = await t.user({ roles: ['junior'], team: 'Команда 3', name: 'Олег' });
  junior = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Юля' });
  viewer = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Вика' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
});
after(async () => {
  await t?.close();
  await b?.close();
});

const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
type Patch = Partial<Omit<WatchSettings, 'rules' | 'shows' | 'acts'>> & { rules?: Partial<WatchSettings['rules']>; shows?: Partial<WatchSettings['shows']>; acts?: Partial<WatchSettings['acts']> };
const choose = ({ rules, shows, acts, ...rest }: Patch = {}) => {
  const D = WATCH_SETTINGS;
  return ok(t.admin.put('/settings/watch', { ...D, ...rest, rules: { ...D.rules, ...rules }, shows: { ...D.shows, ...shows }, acts: { ...D.acts, ...acts } }));
};
let n = 0;
const publish = async (steps?: Step[]): Promise<string> => {
  const def: ProcessDef = { ...emptyDef(), steps: steps ?? [{ kind: 'task', id: 'do', who: { kind: 'user', userId: junior.id }, action: 'проверяет', form: [{ id: 'note', name: 'Заметка', type: 'text' }], due: null, late: 'remind', watchers: [] }] };
  const name = `Процесс ${++n}`;
  const [p] = await t.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published, created_by) values (${await t.id('process_kinds', 'sales')}, ${name}, ${t.sql.json(def as never)}, 1, ${owner.id}) returning id`;
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, ${name}, ${t.sql.json(def as never)})`;
  return p.id;
};
const start = async (p: string): Promise<string> => (await ok(t.admin.post(`/processes/${p}/start`, { data: {}, teamId: await t.id('teams', 'Команда 1') }))).requestId;
const taskOf = async (r: string) => (await t.sql<{ id: string }[]>`select id from tasks where request_id = ${r} and status = 'open'`)[0].id;
const age = (r: string, ago = '20 days') => t.sql`update request_stays set came_at = came_at - ${ago}::interval, from_at = from_at - ${ago}::interval where request_id = ${r} and left_at is null`;
const check = async (now?: Date) => { await checkCases(t.sql); await tellCases(t.sql, now); };
const told = async (c: Client, like: string) => Number((await t.sql`select count(*) as n from notifications where user_id = ${c.id} and kind = 'stuck' and link like ${`%${like}%`}`)[0].n);
const total = async (c: Client, p: string) => (await ok<StuckPage>(c.get(`/watch/requests?process=${p}`))).total;

test('менять может только администратор, неверное не проходит, значения по умолчанию безопасны', async () => {
  for (const c of [lead, owner, junior]) for (const r of [c.get('/settings/watch'), c.put('/settings/watch', WATCH_SETTINGS)]) assert.equal((await r).status, 403);
  assert.equal((await t.admin.put('/settings/watch', { ...WATCH_SETTINGS, remind: 0 })).status, 400);
  assert.equal((await t.admin.put('/settings/watch', { ...WATCH_SETTINGS, digestAt: '25:00' })).status, 400);
  assert.deepEqual((await ok(t.admin.get('/settings/watch'))).settings, WATCH_SETTINGS);
  assert.equal(WATCH_SETTINGS.drafts, 'time');
});

test('общий порог действует на все процессы, своё правило процесса его перебивает', async () => {
  const [a, c] = [await publish(), await publish()];
  for (const p of [a, c]) await age(await start(p));
  await check();
  assert.deepEqual([await total(owner, a), await total(owner, c)], [1, 1]);
  await choose({ rules: { hours: 1000 } });
  assert.deepEqual([await total(owner, a), await total(owner, c)], [0, 0], 'порог подняли: лишние случаи закрылись сразу');
  await ok(owner.put(`/watch/rules/${a}`, { rules: { hours: 5 } }));
  await check();
  assert.deepEqual([await total(owner, a), await total(owner, c)], [1, 0]);
  const { items, common } = await ok<WatchProcesses>(owner.get('/watch/processes'));
  assert.deepEqual([items.find((x) => x.id === a)!.own, items.find((x) => x.id === c)!.own, common.hours], [{ hours: 5 }, null, 1000]);
  await choose();
});

test('кому писать, о чём и писать ли вообще', async () => {
  const run = async (rules: Patch['rules']) => {
    await choose({ rules });
    const p = await publish();
    const r = await start(p);
    await age(r);
    await check();
    return { p, r, got: [await told(owner, r), await told(lead, r)] };
  };
  assert.deepEqual((await run({})).got, [1, 1]);
  assert.deepEqual((await run({ to: ['lead'] })).got, [0, 1]);
  assert.deepEqual((await run({ to: ['owners'] })).got, [1, 0]);
  const quiet = await run({ tell: 'never' });
  assert.deepEqual(quiet.got, [0, 0]);
  assert.equal(await total(owner, quiet.p), 1, 'на экране случай всё равно виден');
  const other = await run({ about: ['error'] });
  assert.deepEqual(other.got, [0, 0]);
  // Писать снова разрешили: о том, что уже промолчали, вдруг не приходит.
  await choose();
  await check();
  assert.deepEqual([await told(owner, quiet.r), await told(owner, other.r)], [0, 0]);

  // «Не получается» пишет движок, но слушается тех же правил.
  const stuck = async (rules: Patch['rules']) => {
    await choose({ rules });
    const r = await start(await publish());
    const { told: people } = await ok(junior.post(`/tasks/${await taskOf(r)}/stuck`, { note: 'Нет доступа' }));
    return people as number;
  };
  assert.deepEqual([await stuck({}), await stuck({ to: ['owners'] }), await stuck({ about: ['slow'] }), await stuck({ tell: 'never' })], [2, 1, 0, 0]);
  await choose();
});

test('просрочка: по умолчанию о ней пишет сам шаг, но можно попросить и «Присмотр»; сводка приходит в выбранное время', async () => {
  const late = async () => {
    const r = await start(await publish());
    await t.sql`update tasks set due_at = now() - interval '2 hours' where request_id = ${r}`;
    await check();
    return told(owner, r);
  };
  assert.equal(await late(), 0);
  await choose({ rules: { about: ['late'] } });
  assert.equal(await late(), 1);

  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })}) on conflict (key) do update set value = excluded.value`;
  await choose({ rules: { tell: 'daily' }, digestAt: '15:30' });
  const p = await publish();
  await age(await start(p));
  await checkCases(t.sql);
  // 2027-01-04 понедельник.
  await tellCases(t.sql, new Date('2027-01-04T12:00:00Z'));
  assert.equal(await told(owner, p), 0);
  await tellCases(t.sql, new Date('2027-01-04T15:31:00Z'));
  assert.equal(await told(owner, p), 1);
  await t.sql`delete from settings where key = 'workdays'`;
  await choose();
});

test('что можно с чужой заявкой, решают по ролям: экран, кнопки и сервер говорят одно', async () => {
  const p = await publish();
  const r = await start(p);
  await age(r);
  await check();
  const task = await taskOf(r);
  const can = async (c: Client) => (await ok<StuckPage>(c.get(`/watch/requests?process=${p}`))).items[0].can;
  assert.deepEqual([await can(lead), await can(owner)], [{ remind: true, pass: true, retry: false }, { remind: true, pass: true, retry: false }]);
  await choose({ acts: { lead: ['remind'], own: [] } });
  assert.deepEqual([await can(lead), await can(owner)], [{ remind: true, pass: false, retry: false }, { remind: false, pass: false, retry: false }]);
  const detail = async (c: Client) => (await ok(c.get(`/requests/${r}`))).can;
  assert.deepEqual([(await detail(lead)).cancel, (await detail(lead)).reassign, (await detail(owner)).cancel], [false, false, false]);
  assert.equal((await lead.post(`/tasks/${task}/reassign`, { userId: viewer.id })).status, 403);
  assert.equal((await owner.post(`/requests/${r}/cancel`, { comment: '' })).status, 403);
  assert.match((await ok(owner.post('/watch/remind', { tasks: [task] }))).failed[0].message, /нельзя/);
  assert.ok((await can(t.admin)).pass, 'администратор может всегда');

  // Повторять после ошибки руководителю по умолчанию нельзя, но можно разрешить.
  const broken = await start(await publish([{ id: 'bad', kind: 'http', method: 'GET', url: 'http://127.0.0.1/', headers: [], body: '', secret: null, save: [], onError: 'stop' }]));
  for (let i = 0; i < 20 && !(await t.sql`select 1 from requests where id = ${broken} and status = 'error'`).length; i++) await t.settle();
  await choose();
  assert.equal((await lead.post(`/requests/${broken}/retry`)).status, 403);
  await choose({ acts: { lead: ['retry'] } });
  await ok(lead.post(`/requests/${broken}/retry`));

  // Наблюдатель по праву роли: по умолчанию только напоминает.
  await t.sql`insert into roles (key, name) values ('viewer', 'Наблюдатель')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'process', ${p}, ${t.sql.json({ start: false, watch: 'all', edit: false })} from roles where key = 'viewer'`;
  await t.sql`insert into user_roles (user_id, role_id) select ${viewer.id}, id from roles where key = 'viewer'`;
  await choose();
  assert.deepEqual(await can(viewer), { remind: true, pass: false, retry: false });
  await choose({ acts: { watch: ['pass'] } });
  assert.deepEqual(await can(viewer), { remind: false, pass: true, retry: false });
  await choose({ remind: 1 });
  await ok(owner.post('/watch/remind', { tasks: [task] }));
  await t.sql`update tasks set reminded_at = now() - interval '2 minutes' where id = ${task}`;
  assert.deepEqual((await ok(owner.post('/watch/remind', { tasks: [task] }))).done, [task], 'раз в минуту так раз в минуту');
  await choose();
});

test('что видно о людях: вкладка, последнее дело, сколько закрыл', async () => {
  const p = await publish();
  await ok(junior.post(`/tasks/${await taskOf(await start(p))}/complete`));
  await start(p);
  const people = (c: Client) => c.get<WatchPeople>('/watch/people');
  const julia = async (c: Client) => (await ok(people(c))).people.find((x) => x.id === junior.id);
  const open = async (c: Client) => [(await people(c)).status, (await ok<WatchProcesses>(c.get('/watch/processes'))).people];
  assert.ok((await julia(lead))!.lastAt && (await julia(owner))!.week! > 0);
  await choose({ shows: { last: false, done: false } });
  for (const c of [lead, owner, t.admin]) assert.deepEqual([(await julia(c))!.lastAt, (await julia(c))!.today, (await julia(c))!.week], [null, null, null]);
  await choose({ people: 'lead' });
  assert.deepEqual([await open(lead), await open(owner)], [[200, true], [403, false]]);
  await choose({ people: 'own' });
  assert.deepEqual(await open(owner), [200, true]);
  await choose({ people: 'none' });
  assert.deepEqual([(await open(lead))[0], (await open(owner))[0], (await open(t.admin))[0]], [403, 403, 200]);
  await choose();
});

test('чужой черновик: не виден, виден временем или открыт; набранное раньше остаётся закрытым, автор об этом знает, чтение в журнале', async () => {
  const p = await publish();
  const [r, s] = [await start(p), await start(p)];
  const [task, second] = [await taskOf(r), await taskOf(s)];
  const write = (id: string, note: string) => ok(junior.put('/drafts', { taskId: id, data: { note }, comment: '' }));
  await write(task, 'набрано раньше');
  const seen = async (c: Client, id: string) => (await ok<WatchPeople>(c.get('/watch/people'))).people.find((x) => x.id === junior.id)!.tasks.find((x) => x.id === id)!;
  const draft = (c: Client, id: string) => c.get<WatchDraft>(`/watch/drafts/${id}`);
  assert.ok((await seen(lead, task)).draftAt);
  assert.equal((await draft(lead, task)).status, 403);
  await choose({ drafts: 'none' });
  assert.equal((await seen(lead, task)).draftAt, null);

  // Опасный выбор требует свежего входа.
  await t.sql`update sessions set proved_at = now() - interval '1 day' where user_id = ${t.admin.id}`;
  const stale = await t.admin.put('/settings/watch', { ...WATCH_SETTINGS, drafts: 'text' });
  assert.deepEqual([stale.status, stale.body.error.code], [403, 'prove']);
  await t.sql`update sessions set proved_at = now() where user_id = ${t.admin.id}`;
  await choose({ drafts: 'text' });
  assert.deepEqual([(await seen(lead, task)).draftOpen, (await draft(lead, task)).status], [false, 404], 'когда это набирали, черновики были закрыты');
  await write(second, 'набрано после');
  assert.equal((await ok(junior.get(`/drafts/one?taskId=${second}`))).open, true);
  assert.equal((await seen(lead, second)).draftOpen, true);
  const text = await ok(draft(lead, second));
  assert.deepEqual([text.data, text.fields.map((f) => f.name)], [{ note: 'набрано после' }, ['Заметка']]);
  assert.equal((await draft(viewer, second)).status === 200, (await ok<WatchProcesses>(viewer.get('/watch/processes'))).items.some((x) => x.id === p));
  assert.equal((await t.sql`select 1 from audit_log where user_id = ${lead.id} and entity = 'draft' and entity_id::text = ${second}`).length, 1);
  await choose();
  assert.equal((await draft(lead, second)).status, 403);
  assert.equal((await ok(junior.get(`/drafts/one?taskId=${second}`))).open, false);
});

test('закрытые случаи хранятся столько, сколько выбрали', async () => {
  const p = await publish();
  const r = await start(p);
  await age(r);
  await check();
  await ok(junior.post(`/tasks/${await taskOf(r)}/complete`));
  const left = async () => (await t.sql`select 1 from watch_cases where request_id = ${r}`).length;
  await t.sql`update watch_cases set closed_at = now() - interval '2 months' where request_id = ${r}`;
  await sweepStays(t.sql);
  assert.equal(await left(), 1, 'по умолчанию история остаётся');
  await choose({ keep: 1 });
  await sweepStays(t.sql);
  assert.equal(await left(), 0);
  await choose();
});

test('всё это есть в документе настройки: перенос на пустую систему, правка одного свойства и откат', async () => {
  await choose({ rules: { times: 5, to: ['lead'] }, digestAt: '10:00', acts: { lead: ['remind', 'retry'] }, shows: { done: false }, keep: 12 });
  const read = async (x: TestApp) => (await ok<any>(x.admin.post('/config/export'))).parts.oversight;
  const from = await read(t);
  assert.deepEqual([from.rules.times, from.rules.to, from.digestAt, from.acts.lead, from.shows, from.keep], [5, ['lead'], '10:00', ['remind', 'retry'], { last: true, done: false }, 12]);
  const apply = async (body: object) => {
    const plan = await ok<any>(b.admin.post('/config/plan', body));
    assert.deepEqual(plan.problems, []);
    await ok(b.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
    return plan;
  };
  const doc = { version: 1, parts: { oversight: from } };
  const plan = await apply({ doc });
  const lines = plan.changes[0].lines.join('\n');
  assert.match(lines, /дольше обычного: 3 → 5/);
  assert.match(lines, /Кому писать: «Ответственным за процесс», «Руководителю команды» → «Руководителю команды»/);
  assert.match(lines, /«Напоминать исполнителю», «Повторять шаг после ошибки»/);
  assert.deepEqual(await read(b), from);
  await apply({ doc: { version: 1, parts: { oversight: { rules: { returns: 9 } } } } });
  assert.deepEqual(await read(b), { ...from, rules: { ...from.rules, returns: 9 } });
  await apply({ undo: (await ok<any>(b.admin.get('/config/history'))).items[0].id });
  assert.deepEqual(await read(b), from);
  await choose();
});
