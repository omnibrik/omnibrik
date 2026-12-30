import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyDef, type ApprovalStep, type Executor, type ProcessDef, type Step, type TaskStep } from '@crm/shared/process';
import { everything } from '@crm/shared/fields';
import type { TaskCard } from '@crm/shared/runtime';
import type { StuckPage, WatchPeople, WatchProcesses, WatchRules } from '@crm/shared/watch';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { drain } from '../src/core/events.ts';
import { checkCases, countSteps, unusual } from '../src/modules/watch/check.ts';
import { tellCases } from '../src/modules/watch/tell.ts';

let t: TestApp;
let [owner, lead, junior, other, seller]: Client[] = [];
const kind = {} as Record<'services' | 'sales', string>;
before(async () => {
  t = await testApp();
  kind.services = await t.id('process_kinds', 'services');
  kind.sales = await t.id('process_kinds', 'sales');
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  owner = await t.user({ roles: ['junior'], team: 'Команда 3', name: 'Олег' });
  junior = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Юля' });
  other = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Оля' });
  seller = await t.user({ roles: ['sales'], team: 'Команда 2', name: 'Сеня' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
});
after(() => t.close());

let n = 0;
/** Процесс, за который отвечает Олег. Роль у него обычная: видеть чужие заявки ему даёт только ответственность. */
async function publish(steps: Step[], o: { kindId?: string; by?: string } = {}): Promise<string> {
  const def: ProcessDef = { ...emptyDef(), steps };
  const name = `Процесс ${++n}`;
  const [p] = await t.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published, created_by) values (${o.kindId ?? kind.sales}, ${name}, ${t.sql.json(def as never)}, 1, ${o.by ?? owner.id}) returning id`;
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, ${name}, ${t.sql.json(def as never)})`;
  return p.id;
}
const user = (c: Client): Executor => ({ kind: 'user', userId: c.id });
const task = (o: Partial<TaskStep> & { id: string }): TaskStep => ({ kind: 'task', who: user(junior), action: 'проверяет результат', form: [], due: null, late: 'remind', watchers: [], ...o });
const approval = (o: Partial<ApprovalStep> & { id: string }): ApprovalStep => ({ kind: 'approval', who: user(junior), action: 'подтверждает', form: [], mode: 'one', due: null, reject: null, watchers: [], ...o });
const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
const team = (name: string) => t.id('teams', name);
/** Заявка от имени администратора: он может запустить её от любой команды. */
const start = async (processId: string, teamName = 'Команда 1'): Promise<string> => (await ok(t.admin.post(`/processes/${processId}/start`, { data: {}, teamId: await team(teamName) }))).requestId;
const taskOf = async (requestId: string): Promise<string> => (await t.sql<{ id: string }[]>`select id from tasks where request_id = ${requestId} and status = 'open' order by created_at limit 1`)[0].id;
/** Переводит начало стоянки в прошлое: десять дней назад это больше любого порога по умолчанию. */
const age = (requestId: string, ago = '10 days') => t.sql`update request_stays set came_at = came_at - ${ago}::interval, from_at = case when isfinite(from_at) and from_at <= now() then from_at - ${ago}::interval else from_at end where request_id = ${requestId} and left_at is null`;
const cases = async (requestId: string) => [...(await t.sql<{ kind: string; open: boolean }[]>`select kind, closed_at is null as open from watch_cases where request_id = ${requestId} order by opened_at, id`)];
const told = async (c: Client, like: string) => (await t.sql<{ text: string; link: string }[]>`select text, link from notifications where user_id = ${c.id} and kind = 'stuck' and (text like ${`%${like}%`} or link like ${`%${like}%`})`).map((x) => x.text);
const stuck = (c: Client, query = '') => ok<StuckPage>(c.get(`/watch/requests${query}`));
const check = async () => { await checkCases(t.sql); await tellCases(t.sql); };
const rules = (c: Client, processId: string, r: Partial<WatchRules>) => c.put(`/watch/rules/${processId}`, { rules: { hours: null, returns: 2, tell: 'now', ...r } });

test('застряла: один случай и одно уведомление при повторных и одновременных проверках, случай закрывается с переходом', async () => {
  const p = await publish([task({ id: 'one' }), task({ id: 'two', action: 'отправляет' })]);
  const id = await start(p);
  await check();
  assert.deepEqual(await cases(id), [], 'только что пришедшая заявка не застряла');
  await age(id);
  await Promise.all([check(), check()]);
  await check();
  assert.deepEqual(await cases(id), [{ kind: 'slow', open: true }]);
  assert.equal((await told(owner, id)).length, 1);
  assert.equal((await told(lead, id)).length, 1);
  assert.match((await told(owner, id))[0], /дн(я|ей) на шаге «Проверяет результат»/);
  const page = await stuck(owner, `?process=${p}`);
  assert.deepEqual([page.total, page.items[0].requestId, page.items[0].why, page.items[0].tasks[0].userId], [1, id, 'slow', junior.id]);

  await ok(junior.post(`/tasks/${await taskOf(id)}/complete`));
  assert.deepEqual(await cases(id), [{ kind: 'slow', open: false }]);
  assert.equal((await stuck(owner, `?process=${p}`)).total, 0);
  await check();
  assert.equal((await told(owner, id)).length, 1);
});

test('«Ожидание» не тревожит ни до срока, ни без него, а вложенная заявка застревает сама', async () => {
  const child = await publish([task({ id: 'c' })]);
  const p = await publish([{ id: 'par', kind: 'parallel', join: 'all', branches: [
    { id: 'a', label: 'А', rule: null, steps: [{ id: 'w', kind: 'wait', mode: 'time', due: { n: 30, unit: 'day' }, until: null, filter: everything }] },
    { id: 'b', label: 'Б', rule: null, steps: [{ id: 's', kind: 'subprocess', processId: child, wait: true, inputs: [] }] },
  ] }]);
  const id = await start(p);
  await t.settle();
  const [{ id: inner }] = await t.sql`select id from requests where parent_id = ${id}`;
  await age(id);
  await age(inner);
  await check();
  assert.deepEqual(await cases(id), []);
  assert.deepEqual(await cases(inner), [{ kind: 'slow', open: true }]);
});

test('ошибка, «Не получается» и возвраты: случай сразу, закрывается сам, о том же после повтора не пишем', async () => {
  const p = await publish([task({ id: 'do' }), approval({ id: 'ok', reject: 'do' }), { id: 'bad', kind: 'http', method: 'GET', url: 'http://127.0.0.1/', headers: [], body: '', secret: null, save: [], onError: 'stop' }]);
  const id = await start(p);
  await ok(junior.post(`/tasks/${await taskOf(id)}/stuck`, { note: 'Нет доступа' }));
  assert.deepEqual(await cases(id), [{ kind: 'blocked', open: true }]);
  assert.match((await stuck(owner, `?process=${p}`)).items[0].text, /Не получается .*Нет доступа/);
  await tellCases(t.sql);
  assert.equal((await told(owner, id)).length, 1, 'о помощи пишет сам движок, второй раз не повторяем');
  await ok(junior.post(`/tasks/${await taskOf(id)}/resume`));
  assert.deepEqual(await cases(id), [{ kind: 'blocked', open: false }]);

  for (let i = 0; i < 3; i++) {
    await ok(junior.post(`/tasks/${await taskOf(id)}/complete`));
    assert.equal((await cases(id)).filter((c) => c.kind === 'returns').length, 0, `после ${i} возвратов ещё рано`);
    await ok(junior.post(`/tasks/${await taskOf(id)}/decide`, { ok: false, comment: 'Ещё раз' }));
  }
  assert.deepEqual((await cases(id)).filter((c) => c.kind === 'returns').map((c) => c.open), [true]);
  assert.match((await stuck(owner, `?process=${p}&why=returns`)).items[0].text, /3 раза/);
  // Работа идёт по кругу: случай едет вместе с заявкой и закрывается, когда её приняли.
  await ok(junior.post(`/tasks/${await taskOf(id)}/complete`));
  assert.equal((await stuck(owner, `?process=${p}&why=returns`)).items[0].stepId, 'ok');
  await ok(junior.post(`/tasks/${await taskOf(id)}/decide`, { ok: true }));
  assert.deepEqual((await cases(id)).filter((c) => c.kind === 'returns').map((c) => c.open), [false]);

  const errors = async () => (await cases(id)).filter((c) => c.kind === 'error').map((c) => c.open);
  for (let i = 0; i < 20 && !(await errors()).length; i++) await t.settle();
  assert.deepEqual(await errors(), [true]);
  await t.sql`update watch_told set told_at = null`;
  await tellCases(t.sql);
  const letters = (await told(owner, id)).length;
  assert.equal(letters, 2);
  const [failed] = (await stuck(owner, `?process=${p}`)).items;
  assert.deepEqual([failed.why, failed.can.retry], ['error', true]);
  assert.equal((await junior.post(`/requests/${id}/retry`)).status, 403);
  // Ответственный повторяет шаг, но причина та же: случай снова открыт, а письма второго нет.
  await ok(owner.post(`/requests/${id}/retry`));
  for (let i = 0; i < 20 && (await errors()).at(-1) !== true; i++) await t.settle();
  assert.equal((await errors()).at(-1), true);
  await t.sql`update watch_told set told_at = null`;
  await tellCases(t.sql);
  assert.equal((await told(owner, id)).length, letters);
  await ok(owner.post(`/requests/${id}/cancel`));
  assert.ok((await cases(id)).every((c) => !c.open));
});

test('правила процесса: свой порог, сводка раз в день, менять может только ответственный', async () => {
  const p = await publish([task({ id: 'one' })]);
  const ids = await Promise.all([1, 2, 3].map(() => start(p)));
  assert.equal((await rules(junior, p, { hours: 1 })).status, 403);
  assert.equal((await rules(lead, p, { hours: 1 })).status, 403);
  assert.equal((await rules(owner, p, { hours: 0 })).status, 400);
  await ok(rules(owner, p, { hours: 200, tell: 'daily' }));
  for (const id of ids) await age(id);
  await checkCases(t.sql);
  assert.equal((await stuck(owner, `?process=${p}`)).total, 0, 'десять дней это меньше 200 рабочих часов');
  await ok(rules(owner, p, { hours: 1, tell: 'daily' }));
  await checkCases(t.sql);
  assert.equal((await stuck(owner, `?process=${p}`)).total, 3);
  // 2026-12-28 понедельник: ночью сводки нет, утром одна, до завтра больше ни одной.
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'UTC' })}) on conflict (key) do update set value = excluded.value`;
  await tellCases(t.sql, new Date('2026-12-28T06:00:00Z'));
  assert.equal((await told(owner, p)).length, 0);
  await Promise.all([tellCases(t.sql, new Date('2026-12-28T09:30:00Z')), tellCases(t.sql, new Date('2026-12-28T09:30:00Z'))]);
  assert.deepEqual((await told(owner, p)).map((x) => /3 заявки требуют внимания/.test(x)), [true]);
  const more = await start(p);
  await age(more);
  await checkCases(t.sql);
  await tellCases(t.sql, new Date('2026-12-28T15:00:00Z'));
  assert.equal((await told(owner, p)).length, 1);
  await tellCases(t.sql, new Date('2026-12-29T09:30:00Z'));
  assert.equal((await told(owner, p)).length + (await told(owner, more)).length, 2);
  // Порог подняли: случаи закрылись, заявки больше не застрявшие.
  await ok(rules(owner, p, { hours: 500 }));
  assert.equal((await stuck(owner, `?process=${p}`)).total, 0);
});

test('о самом шаге судим по доле: 5 заявок ничего не говорят, 20 говорят', async () => {
  assert.deepEqual([unusual(5, 5, null), unusual(10, 20, null), unusual(2, 20, null), unusual(8, 20, 0.4), unusual(30, 100, 0.1)], [false, true, false, false, true]);
  const p = await publish([task({ id: 'do' }), approval({ id: 'ok', reject: 'do', action: 'принимает' })]);
  const pass = async (count: number, bad: number) => {
    for (let i = 0; i < count; i++) {
      const id = await start(p);
      await ok(junior.post(`/tasks/${await taskOf(id)}/complete`));
      if (i < bad) await ok(junior.post(`/tasks/${await taskOf(id)}/decide`, { ok: false, comment: 'Нет' }));
      else await ok(junior.post(`/tasks/${await taskOf(id)}/decide`, { ok: true }));
    }
  };
  const worst = async (c: Client) => (await ok<WatchProcesses>(c.get('/watch/processes'))).items.find((x) => x.id === p)?.worst?.text ?? null;
  await pass(5, 5);
  await countSteps(t.sql);
  assert.equal(await worst(owner), null);
  await pass(15, 5);
  await Promise.all([countSteps(t.sql), countSteps(t.sql)]);
  assert.match((await worst(owner))!, /«Принимает» за 7 дней вернули 10 из 20 заявок/);
  assert.equal((await t.sql`select 1 from watch_cases where process_id = ${p} and request_id is null`).length, 1);
  assert.equal(await worst(lead), null, 'тимлид видит только свои заявки, а доля рассказала бы о чужих');
  await tellCases(t.sql);
  assert.equal((await told(owner, 'Принимает')).length, 1);
  assert.equal((await told(lead, 'Принимает')).length, 0);
});

test('кто что видит: свой процесс, своя команда и ничего чужого, черновик только временем', async () => {
  const mine = await publish([task({ id: 'one', form: [{ id: 'note', name: 'Заметка', type: 'text' }] })]);
  const foreign = await publish([task({ id: 'one', who: user(other) })], { by: t.admin.id });
  const [a, b, c] = [await start(mine), await start(foreign, 'Команда 2'), await start(foreign, 'Команда 1')];
  for (const id of [a, b, c]) await age(id);
  await check();
  const seen = async (who: Client) => (await stuck(who, '?limit=200')).items.map((x) => x.requestId).filter((x) => [a, b, c].includes(x)).sort();
  assert.deepEqual(await seen(owner), [a]);
  assert.deepEqual(await seen(lead), [a, c].sort());
  assert.deepEqual([await seen(junior), await seen(seller)], [[], []]);
  assert.deepEqual(await seen(t.admin), [a, b, c].sort());
  const processes = async (who: Client) => (await ok<WatchProcesses>(who.get('/watch/processes'))).items.map((x) => x.id);
  assert.ok((await processes(owner)).includes(mine) && !(await processes(owner)).includes(foreign));
  assert.deepEqual(await processes(junior), []);

  await ok(junior.put('/drafts', { taskId: await taskOf(a), data: { note: 'тайная мысль' }, comment: 'пока не знаю' }));
  const people = await ok<WatchPeople>(lead.get('/watch/people'));
  assert.ok(people.people.some((x) => x.id === junior.id));
  assert.ok(!people.people.some((x) => x.id === other.id || x.id === seller.id), 'чужая команда не видна');
  const work = people.people.find((x) => x.id === junior.id)!.tasks.find((x) => x.requestId === a)!;
  assert.ok(work.draftAt && !work.draftOpen && work.can.pass);
  // Ответственный видит человека только в своём процессе.
  const his = (await ok<WatchPeople>(owner.get('/watch/people'))).people;
  assert.ok(his.find((x) => x.id === junior.id)!.tasks.some((x) => x.requestId === a));
  assert.ok(!his.some((x) => x.tasks.some((y) => y.requestId === c)));
  for (const url of ['/watch/people', '/watch/requests?limit=200', '/watch/processes']) for (const who of [lead, owner, t.admin]) assert.ok(!/тайная мысль|пока не знаю/.test(JSON.stringify((await who.get(url)).body)), url);
  assert.ok([403, 404].includes((await lead.get(`/drafts/one?taskId=${await taskOf(a)}`)).status));
});

test('последнее дело: пришедшая задача делом не считается, своё действие считается', async () => {
  const fresh = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Новичок' });
  const id = await start(await publish([task({ id: 'one', who: user(fresh) })]));
  const person = async () => (await ok<WatchPeople>(owner.get('/watch/people'))).people.find((x) => x.id === fresh.id)!;
  assert.deepEqual([(await person()).open, (await person()).lastAt], [1, null]);
  await ok(fresh.post(`/tasks/${await taskOf(id)}/stuck`, { note: 'Нет доступа' }));
  assert.ok((await person()).lastAt);
});

test('вмешаться: напомнить раз в час, передать другому, повторить; чужому нельзя', async () => {
  const p = await publish([task({ id: 'one' })]);
  const id = await start(p);
  const taskId = await taskOf(id);
  const remind = (who: Client) => who.post('/watch/remind', { tasks: [taskId], note: 'Клиент ждёт' });
  assert.deepEqual((await ok(remind(seller))).done, []);
  assert.deepEqual((await ok(remind(other))).done, []);
  const both = await Promise.all([ok(remind(owner)), ok(remind(lead))]);
  assert.equal(both.flatMap((x) => x.done).length, 1);
  assert.match(both.flatMap((x) => x.failed)[0].message, /уже напоминали/);
  await drain(t.sql);
  const notes = await t.sql`select text from notifications where user_id = ${junior.id} and link = ${`/tasks/${taskId}`} and text like '%напоминает%'`;
  assert.deepEqual([notes.length, /Клиент ждёт/.test(notes[0].text)], [1, true]);
  assert.ok((await ok(owner.get(`/requests/${id}`))).log.some((l: { kind: string; comment: string }) => l.kind === 'remind' && l.comment === 'Клиент ждёт'));

  assert.equal((await other.post(`/tasks/${taskId}/reassign`, { userId: other.id })).status, 404);
  await ok(owner.post(`/tasks/${taskId}/reassign`, { userId: other.id }));
  assert.ok((await ok<TaskCard[]>(other.get('/tasks'))).some((x) => x.id === taskId));
});

test('уволенному не пишем, об архивном процессе узнаёт только руководитель, конец заявки закрывает всё', async () => {
  const p = await publish([task({ id: 'one' })], { by: seller.id });
  const id = await start(p, 'Команда 2');
  await t.sql`update users set status = 'dismissed' where id = ${seller.id}`;
  await age(id);
  await check();
  assert.equal((await told(seller, id)).length, 0);
  assert.equal((await told(t.admin, id)).length, 1, 'у команды нет тимлида: узнаёт администратор');
  await t.sql`update users set status = 'active' where id = ${seller.id}`;
  const old = await start(p, 'Команда 1');
  await age(old);
  await t.sql`update processes set archived_at = now() where id = ${p}`;
  await t.sql`update watch_told set told_at = null`;
  await check();
  assert.deepEqual([(await told(seller, old)).length, (await told(lead, old)).length], [0, 1]);
  await ok(t.admin.post(`/requests/${id}/cancel`));
  assert.ok((await cases(id)).every((c) => !c.open));
  assert.equal((await t.sql`select 1 from request_stays where request_id = ${id} and left_at is null`).length, 0);
});
