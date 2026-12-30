// Внедрение: переносится ровно выбранное, чужая правка цела, всё можно вернуть.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { CopyCompare, CopyChange } from '@crm/shared/sandbox';
import type { ProcessDef } from '@crm/shared/process';
import { ok, publish } from './bricks-kit.ts';
import { copyApp, type CopyApp, type Tab } from './sandbox-kit.ts';

let t: CopyApp;
let a: Tab;
let deal: string;
let quiet: string;
let lead: string;
const task = (action: string, more: object = {}) => ({ id: 'do', kind: 'task', who: { kind: 'starter' }, action, form: [], due: null, late: 'remind', watchers: [], refuse: false, ...more });
const at = (c: CopyCompare, title: RegExp): CopyChange => {
  const found = c.changes.find((x) => title.test(x.title));
  assert.ok(found, `нет изменения ${title}: ${c.changes.map((x) => x.title).join('; ')}`);
  return found;
};
const compare = () => ok<CopyCompare>(a.get('/copy/changes'));
const deploy = async (take: object, publishList: string[] = []) => {
  const plan = await ok(a.post('/copy/plan', { take, publish: publishList }));
  assert.deepEqual(plan.problems, []);
  return { plan, ...(await ok(a.post('/copy/apply', { take, publish: publishList, stamp: plan.stamp }))) };
};
const save = async (x: Tab, id: string, change: (d: ProcessDef) => ProcessDef, live = true) => {
  const p = await ok(x.get(`/processes/${id}`));
  const { rev } = await ok(x.put(`/processes/${id}/draft`, { rev: p.rev, def: change(p.def) }));
  if (live) await ok(x.post(`/processes/${id}/publish`, { rev }));
};

before(async () => {
  t = await copyApp();
  a = t.tab(t.admin.cookie);
  lead = (await t.user({ roles: ['lead'], name: 'Аркадий Настоящий', team: 'Команда 1' })).id;
  deal = await publish(t, { steps: [task('готовит', { who: { kind: 'user', userId: lead } })] as never });
  quiet = await publish(t, { steps: [task('смотрит')] as never });
  const s = await t.make(a);
  assert.deepEqual([s.status, s.error, s.notes], ['ready', null, []]);
});
after(() => t.close());

test('новая копия ничем не отличается от рабочей системы, номера объектов те же', async () => {
  assert.deepEqual(await compare(), { changes: [], live: [] });
  await a.enter();
  const p = await ok(a.get(`/processes/${deal}`));
  assert.equal(p.def.steps[0].who.userId, lead, 'сотрудник в шаге остался своим');
  assert.equal(p.published, 1);
  await a.leave();
});

test('переносится ровно выбранное, чужие правки целы, откат возвращает прежнее', async () => {
  await a.enter();
  await save(a, deal, (d) => ({ ...d, steps: [task('готовит и проверяет', { who: { kind: 'user', userId: lead } })] as never }));
  await save(a, quiet, (d) => ({ ...d, steps: [task('смотрит внимательно')] as never }));
  const base = await ok(a.post('/bases', { name: 'Рекламации' }));
  const role = (await ok(a.get('/directory'))).roles.find((r: any) => r.key === 'junior');
  await ok(a.patch(`/roles/${role.id}`, { about: 'Описание из копии' }));
  await a.leave();
  // Тем временем в рабочей системе: ту же роль перекрасили, а второй процесс переписали.
  await ok(t.admin.patch(`/roles/${role.id}`, { color: 'red' }));
  const admin = t.tab(a.cookies.get('crm_session')!.replace(/^/, 'crm_session='));
  await save(admin, quiet, (d) => ({ ...d, steps: [task('решает сам')] as never }));

  const c = await compare();
  assert.deepEqual(c.changes.map((x) => x.path).sort(), [at(c, /Проверка 1/).path, at(c, /Проверка 2/).path, at(c, /Рекламации/).path, 'roles.junior'].sort());
  const [first, second, fresh, junior] = [at(c, /Проверка 1/), at(c, /Проверка 2/), at(c, /Рекламации/), at(c, /Роль/)];
  assert.deepEqual([first.clash, first.publish, fresh.kind, fresh.clash], [null, true, 'add', null]);
  // Цвет поменяли там, описание здесь: это разные места, спора нет.
  assert.equal(junior.clash, null);
  assert.ok(second.clash && !second.clash.partly);
  assert.equal(second.clash.by, 'Администратор');
  assert.deepEqual(c.live.map((x) => x.path).sort(), ['roles.junior', second.path].sort());

  const work = async () => (await ok(admin.get(`/processes/${deal}`))) as { def: ProcessDef; published: number };
  const text = async () => ((await work()).def.steps[0] as any).action;
  // Только процесс и роль: базы и спорного процесса в рабочей системе быть не должно.
  const { historyId, plan } = await deploy({ [first.path]: 'all', 'roles.junior': 'all' }, [first.path]);
  assert.deepEqual(plan.changes.map((x: any) => x.path).sort(), [first.path, 'roles.junior'].sort());
  assert.deepEqual([await text(), (await work()).published], ['готовит и проверяет', 2]);
  assert.equal(((await work()).def.steps[0] as any).who.userId, lead);
  const look = async () => (await t.sql<{ color: string; about: string }[]>`select color, about from roles where id = ${role.id}`)[0];
  assert.deepEqual(await look(), { color: 'red', about: 'Описание из копии' }, 'чужой цвет не затёрт');
  assert.equal((await t.sql`select 1 from bases where name = 'Рекламации'`).length, 0);
  assert.equal(((await ok(admin.get(`/processes/${quiet}`))).def.steps[0] as any).action, 'решает сам');
  assert.deepEqual((await compare()).changes.map((x) => x.path).sort(), [second.path, fresh.path].sort(), 'перенесённое больше не предлагается');

  const [h] = (await ok(admin.get('/config/history'))).items;
  assert.deepEqual([h.id, h.source], [historyId, 'copy']);
  const back = await ok(admin.post('/config/plan', { undo: historyId }));
  await ok(admin.post('/config/apply', { undo: historyId, stamp: back.stamp }));
  assert.equal(await text(), 'готовит');
  assert.equal(((await work()).def.steps[0] as any).who.userId, lead);
  assert.deepEqual([(await look()).color, (await look()).about === 'Описание из копии'], ['red', false], 'откат вернул только своё');
  assert.ok(base.id);
});

test('спорное переносится только по прямому решению, процесс без отметки остаётся черновиком', async () => {
  const c = await compare();
  const second = at(c, /Проверка 2/);
  assert.equal((await a.post('/copy/plan', { take: { [second.path]: 'safe' } })).status, 400);
  await deploy({ [second.path]: 'all' });
  const p = await ok(a.get(`/processes/${quiet}`));
  assert.deepEqual([(p.def.steps[0] as any).action, p.published], ['смотрит внимательно', 2], 'работает прежняя версия, новая ждёт публикации');
  // Процесс с сотрудником, который есть только в копии.
  await a.enter();
  const { people } = await ok(a.get('/copy/inside'));
  const demo = people.find((x: any) => x.name === 'Финдиректор 1');
  await save(a, deal, (d) => ({ ...d, steps: [task('готовит', { who: { kind: 'user', userId: demo.id } })] as never }), false);
  await a.leave();
  const wrong = await a.post('/copy/plan', { take: { [at(await compare(), /Проверка 1/).path]: 'all' } });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error.message, /учебный сотрудник/);
});

test('внедряет только тот, у кого есть права на сами изменения', async () => {
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'sandbox', '{}' from roles where key = 'hr' on conflict do nothing`;
  const clerk = t.tab((await t.user({ roles: ['hr'] })).cookie);
  const c = await ok<CopyCompare>(clerk.get('/copy/changes'));
  assert.deepEqual(c.changes.filter((x) => x.path.startsWith('bases.') || x.path.startsWith('processes.')), []);
  const plan = await clerk.post('/copy/plan', { take: { [at(await compare(), /Рекламации/).path]: 'all' } });
  assert.match(plan.body.problems[0].text, /нужно право/);
});
