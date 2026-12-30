import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { BLOCKS, type BlockId, type CabinetSetup } from '@crm/shared/cabinet';
import { all, makeKey } from './api-kit.ts';
import { testApp, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';
import { registerHours } from '../src/core/ledger.ts';
import { getPart } from '../src/modules/config/registry.ts';
import { saveMarks } from '../src/modules/cabinet/time.ts';

let [a, b]: TestApp[] = [];
const read = async (t: TestApp) => { const { parts } = ok<any>(await t.admin.post('/config/export')); return { cabinet: parts.cabinet, worktime: parts.worktime }; };
const plan = async (t: TestApp, body: object) => ok<any>(await t.admin.post('/config/plan', body));

before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
});
after(async () => {
  registerHours(null);
  await a?.close();
  await b?.close();
});

test('настройка кабинета и учёта времени переносится на пустую систему, повтор ничего не меняет', async () => {
  const c = a.admin;
  const junior = await a.id('roles', 'junior');
  const base = await a.id('bases', 'staff');
  const hobby = ok<any>(await c.post(`/bases/${base}/fields`, { name: 'Город', type: 'text' })).id;
  const { settings: s } = ok(await c.get<CabinetSetup>('/settings/cabinet'));
  const fields = s.fields.map((f) => (f.id === hobby ? { ...f, mode: 'edit' as const } : f)).sort((x) => (x.id === hobby ? -1 : 0));
  ok(await c.put('/settings/cabinet', { blocks: [...s.blocks].reverse(), fields, roles: { [junior]: { blocks: { away: 'view' }, fields: { [hobby]: 'ask', '@photo': 'view' } } } }));
  ok(await c.put('/settings/time', { activity: true, shifts: true, off: [junior], maxShift: 10 }));

  const from = await read(a);
  assert.ok(![hobby, junior].some((id) => JSON.stringify(from).includes(id)));
  assert.deepEqual([Object.keys(from.cabinet.fields)[0], from.cabinet.roles['roles.junior'], Object.keys(from.cabinet.blocks)[0]], ['gorod', { blocks: { away: 'view' }, fields: { gorod: 'ask', '@photo': 'view' } }, 'look']);
  assert.deepEqual(from.worktime, { activity: true, shifts: true, off: ['roles.junior'], maxShift: 10 });

  const doc = ok<any>(await c.post('/config/export'));
  const body = { doc, publish: Object.keys(doc.parts.processes).map((k) => `processes.${k}`) };
  const p = await plan(b, body);
  assert.deepEqual(p.problems, []);
  ok(await b.admin.post('/config/apply', { ...body, stamp: p.stamp }));
  await b.settle();
  assert.deepEqual(await read(b), from);
  assert.deepEqual((await plan(b, body)).changes, []);

  // Правка документом меняет только названное, а в плане стоят названия, а не ключи.
  const edit = { doc: { version: 1, parts: { cabinet: { fields: { gorod: 'hidden' } }, worktime: { maxShift: 12 } } } };
  const e = await plan(b, edit);
  assert.match(JSON.stringify(e.changes), /«Город»: сотрудник может менять → скрыто/);
  assert.match(JSON.stringify(e.changes), /10 → 12/);
  ok(await b.admin.post('/config/apply', { ...edit, stamp: e.stamp }));
  const now = await read(b);
  assert.deepEqual([now.cabinet.fields.gorod, now.cabinet.fields.st_phone, now.cabinet.roles, now.worktime.maxShift], ['hidden', from.cabinet.fields.st_phone, from.cabinet.roles, 12]);
  const wrong = await plan(b, { doc: { version: 1, parts: { cabinet: { fields: { '@login': 'edit' } } } } });
  assert.ok(wrong.problems.length || (await b.admin.post('/config/apply', { doc: { version: 1, parts: { cabinet: { fields: { '@login': 'edit' } } } }, stamp: wrong.stamp })).status >= 400);
});

test('пока настройку не трогали, в документе её нет, а откат возвращает значения по умолчанию', async () => {
  const t = await testApp();
  try {
    const setup = async () => ok(await t.admin.get<CabinetSetup>('/settings/cabinet')).settings;
    const cabinet = async () => (await read(t)).cabinet;
    const first = await setup();
    assert.deepEqual(await cabinet(), { blocks: {}, fields: {}, roles: {} });
    // Одно поле из документа не переставляет остальные.
    const doc = { version: 1, parts: { cabinet: { fields: { st_job: 'edit' } } } };
    const p = await plan(t, { doc });
    assert.deepEqual(p.changes.flatMap((c: any) => c.lines), ['«Должность»: видно → сотрудник может менять']);
    ok(await t.admin.post('/config/apply', { doc, stamp: p.stamp }));
    assert.deepEqual((await setup()).fields, first.fields.map((f) => (f.id === 'st_job' ? { ...f, mode: 'edit' } : f)));
    assert.deepEqual((await plan(t, { doc })).changes, []);
    const undo = ok<any>(await t.admin.get('/config/history')).items[0].id;
    const back = await plan(t, { undo });
    assert.deepEqual([back.problems, back.changes.flatMap((c: any) => c.lines)], [[], ['«Должность»: сотрудник может менять → видно']]);
    ok(await t.admin.post('/config/apply', { undo, stamp: back.stamp }));
    assert.deepEqual([await cabinet(), await setup()], [{ blocks: {}, fields: {}, roles: {} }, first]);
    // Правила удалённой роли не мешают сохранить настройку заново.
    const { id } = ok<any>(await t.admin.post('/roles', { name: 'Временная', color: 'brown' }));
    ok(await t.admin.put('/settings/cabinet', { ...first, roles: { [id]: { blocks: { away: 'view' }, fields: {} } } }));
    ok(await t.admin.put('/settings/time', { activity: false, shifts: false, off: [id], maxShift: 14 }));
    ok(await t.admin.post(`/roles/${id}/delete`, {}));
    ok(await t.admin.put('/settings/cabinet', await setup()));
    ok(await t.admin.put('/settings/time', ok<any>(await t.admin.get('/settings/time')).settings));
  } finally {
    await t.close();
  }
});

test('порядок вкладок из файла прежней версии сохраняется, хотя о новых блоках она не знала', async () => {
  const c = b.admin;
  const order = async () => ok(await c.get<CabinetSetup>('/settings/cabinet')).settings.blocks.map((x) => x.id);
  const load = async (cabinet: object) => {
    await b.sql`delete from settings where key = 'cabinet'`;
    const doc = { version: 1, parts: { cabinet } };
    ok(await c.post('/config/apply', { doc, stamp: (await plan(b, { doc })).stamp }));
    return order();
  };
  await b.sql`delete from settings where key = 'cabinet'`;
  const usual = await order();
  const old: BlockId[] = ['work', 'notices', 'profile', 'security', 'away', 'growth', 'pay', 'learning', 'lang'];
  assert.deepEqual(await load({ blocks: Object.fromEntries(old.map((x) => [x, BLOCKS[x].modes[0]])) }), [...old, 'look']);
  assert.deepEqual(await load({ blocks: Object.fromEntries((['away', 'work'] as const).map((x) => [x, BLOCKS[x].modes[0]])) }), usual, 'названы только два блока: порядок прежний');
  await b.sql`delete from settings where key = 'cabinet'`;
});

test('включить слежение за временем может только человек, а табель по ключу открывает своё разрешение', async () => {
  const human = (before: object | undefined, after: object) => !!getPart('worktime')!.human?.(before, after);
  const base = { activity: false, shifts: false, off: [], maxShift: 14 };
  assert.deepEqual([human(base, { ...base, activity: true }), human({ ...base, off: ['roles.junior'] }, base), human({ ...base, activity: true }, base), human(base, { ...base, maxShift: 8 })], [true, true, false, false]);

  const who = await a.user({ roles: ['sales'], name: 'Анна' });
  const at = new Date(Date.now() - 86_400_000);
  await saveMarks(a.sql, who.id, [Math.floor(at.getTime() / 60_000)], false, at);
  const [{ day }] = await a.sql`select day from work_days`;
  const key = await makeKey(a, a.admin, { scopes: all('read', 'worktime') });
  const r = await key.ok('worktime.sheet', { from: day, to: day });
  assert.ok(JSON.stringify(r).includes('Анна'));
  assert.equal((await (await makeKey(a, a.admin, { scopes: all('read', 'people') })).call('worktime.sheet', { from: day, to: day })).status, 403);

  // Стереть отметки можно, только когда учёт выключен.
  assert.equal((await a.admin.post('/settings/time/erase')).status, 409);
  ok(await a.admin.put('/settings/time', base));
  ok(await a.admin.post('/settings/time/erase'));
  assert.equal((await a.sql`select 1 from work_days`).length, 0);
});
