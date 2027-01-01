// Документ настройки и ИИ-агент: виды смен, потребности и правила переносятся, а просьба «составь график на неделю» проходит от поиска до публикации.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fullAccess } from '@crm/shared/operations';
import { addDays } from '@crm/shared/report';
import { agent, all, type AgentClient } from './agent-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { body, edit, monday, ok, own, put, rules, told, wipe, workdays } from './shifts-kit.ts';

let [a, b]: TestApp[] = [];
let [lead, ann, bob]: Client[] = [];
let ai: AgentClient;
const MON = monday();
const SUN = addDays(MON, 6);
before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
  lead = await a.user({ roles: ['lead'], team: 'Команда 1', name: 'Лидия Главная' });
  ann = await a.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна Первая' });
  bob = await a.user({ roles: ['sales'], team: 'Команда 1', name: 'Борис Второй' });
  await a.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  await workdays(a);
  ai = await agent(a, a.admin, { full: { ...fullAccess(), ask: [] } });
});
after(async () => {
  await a?.close();
  await b?.close();
});

const PARTS = ['shiftKinds', 'shiftNeeds', 'shiftRules'];
const read = async (t: TestApp) => { const { parts } = ok<any>(await t.admin.post('/config/export')); return Object.fromEntries(PARTS.map((k) => [k, parts[k]])); };
const plan = async (t: TestApp, x: object) => ok<any>(await t.admin.post('/config/plan', x));

test('виды смен, потребности и правила переносятся на пустую систему, повтор ничего не меняет', async () => {
  const [sales, team] = [await a.id('roles', 'sales'), await a.id('teams', 'Команда 1')];
  const day = ok<any>(await a.admin.post('/shifts/kinds', { name: 'День', color: 'teal', from: '09:00', to: '18:00', rest: 60 }));
  const night = ok<any>(await a.admin.post('/shifts/kinds', { name: 'Ночь', color: 'indigo', from: '20:00', to: '08:00' }));
  ok(await a.admin.put('/shifts/kinds/order', { ids: [night.id, day.id] }));
  const need = ok<any>(await a.admin.post('/shifts/needs', { teamId: team, roleId: sales, days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', people: 2 }));
  await rules(a, { minRest: 9, see: 'own', swaps: 'free', checks: { overlap: 'deny', rest: 'warn', away: 'deny', cant: 'off' } });
  const from = await read(a);
  assert.deepEqual(Object.keys(from.shiftKinds), ['noch', 'den']);
  assert.ok(![day.id, need.id, sales, team].some((id) => JSON.stringify(from).includes(id)));

  const doc = ok<any>(await a.admin.post('/config/export'));
  const x = { doc, publish: Object.keys(doc.parts.processes).map((k) => `processes.${k}`) };
  const p = await plan(b, x);
  assert.deepEqual(p.problems, []);
  ok(await b.admin.post('/config/apply', { ...x, stamp: p.stamp }));
  await b.settle();
  assert.deepEqual(await read(b), from);
  assert.deepEqual((await plan(b, x)).changes, []);

  // Частичная правка меняет только названное, и её можно откатить.
  const e = { doc: { version: 1, parts: { shiftRules: { minRest: 12, checks: { cant: 'warn' } } }, remove: ['shiftKinds.noch'] } };
  const q = await plan(b, e);
  assert.match(JSON.stringify(q.changes), /9 → 12/);
  ok(await b.admin.post('/config/apply', { ...e, stamp: q.stamp }));
  const after = await read(b);
  assert.deepEqual([after.shiftRules.minRest, after.shiftRules.checks, after.shiftRules.see, Object.keys(after.shiftKinds)], [12, { ...from.shiftRules.checks, cant: 'warn' }, 'own', ['den']]);
  const [last] = ok<any>(await b.admin.get('/config/history')).items ?? ok<any>(await b.admin.get('/config/history'));
  const back = await plan(b, { undo: last.id });
  ok(await b.admin.post('/config/apply', { undo: last.id, stamp: back.stamp }));
  assert.deepEqual(await read(b), from);
  await rules(a);
});

test('«составь график на неделю»: агент находит действие, составляет, исправляет и публикует', async () => {
  await wipe(a);
  const found = await ai.call('find_operations', { query: 'составь график на неделю' });
  assert.match(found.text, /schedule\.plan/);
  assert.ok(found.text.indexOf('schedule.plan') < (found.text.indexOf('worktime.') + 1 || Infinity), 'график раньше табеля');

  await a.sql`update users set away_from = ${addDays(MON, 4)}, away_until = ${addDays(MON, 4)} where id = ${bob.id}`;
  const before = await ai.ok('read', { operation: 'schedule.get', input: { from: MON, to: SUN, team: 'Команда 1' } });
  assert.deepEqual([before.shifts.length, before.needs.length, before.gaps.length, before.people.find((p: any) => p.name === 'Борис Второй').away.from], [0, 1, 5, addDays(MON, 4)]);

  const made = await ai.ok('write', { operation: 'schedule.plan', input: { from: MON, to: SUN, shifts: [{ people: ['Анна Первая', 'Борис Второй'], kind: 'День' }, { people: [], kind: 'Ночь', role: 'sales', team: 'Команда 1', dates: [SUN] }] } });
  assert.deepEqual([made.added, made.skipped.map((x: any) => [x.person.name, x.day]), made.gaps.map((x: any) => [x.day, x.have, x.people])], [10, [['Борис Второй', addDays(MON, 4)]], [[addDays(MON, 4), 1, 2]]]);
  assert.equal((await own(ann, MON, SUN)).shifts.length, 0, 'это черновик');
  // Повтор той же просьбы график не удваивает.
  await ai.ok('write', { operation: 'schedule.plan', input: { from: MON, to: SUN, shifts: [{ people: ['Анна Первая', 'Борис Второй'], kind: 'День' }] } });
  assert.equal((await ai.ok('read', { operation: 'schedule.get', input: { from: MON, to: SUN } })).shifts.length, 10);

  const fix = await ai.ok('write', { operation: 'schedule.plan', input: { from: MON, to: SUN, replace: false, shifts: [{ people: ['Анна Первая'], from: '17:00', to: '20:00', dates: [MON] }] } });
  assert.match(fix.warnings.map((w: any) => w.text).join(), /Две смены сразу/);
  await ai.ok('write', { operation: 'schedule.undo', input: { edit: fix.edit } });

  const sent = await ai.ok('run', { operation: 'schedule.publish', input: { from: MON, to: SUN } });
  assert.deepEqual(sent, { people: 2, shifts: 10 });
  assert.equal((await own(ann, MON, SUN)).shifts.length, 5);
  assert.equal((await told(a, ann)).length, 1);
  await ai.fails('run', { operation: 'schedule.publish', input: { from: MON, to: SUN } }, /публиковать нечего/);
  await a.sql`update users set away_from = null, away_until = null`;
});

test('агент переносит, копирует неделю, ставит 2/2 и решает обмен; чужие рамки не обходит', async () => {
  await wipe(a);
  const crews = await ai.ok('write', { operation: 'schedule.plan', input: { from: MON, to: addDays(MON, 7), shifts: [{ people: ['Анна Первая'], kind: 'День', cycle: { on: 2, off: 2 } }, { people: ['Борис Второй'], kind: 'День', cycle: { on: 2, off: 2, start: addDays(MON, 2) } }] } });
  assert.equal(crews.added, 8);
  const days = async (name: string) => (await ai.ok('read', { operation: 'schedule.get', input: { from: MON, to: addDays(MON, 7) } })).shifts.filter((s: any) => s.person?.name === name && s.draft !== 'gone').map((s: any) => (Date.parse(s.day) - Date.parse(MON)) / 86_400_000);
  assert.deepEqual([await days('Анна Первая'), await days('Борис Второй')], [[0, 1, 4, 5], [2, 3, 6, 7]]);
  await ai.ok('run', { operation: 'schedule.publish', input: { from: MON, to: addDays(MON, 7) } });
  const copy = await ai.ok('write', { operation: 'schedule.copy', input: { from: addDays(MON, 3), weeks: 1 } });
  assert.ok(copy.edit && copy.changed >= 7);
  await ai.ok('write', { operation: 'schedule.discard', input: { from: MON, to: addDays(MON, 14) } });

  const [shift] = (await own(ann, MON)).shifts;
  await ai.ok('write', { operation: 'schedule.change', input: { shift: shift.id, day: addDays(MON, 2), from: '10:00' } });
  await ai.fails('write', { operation: 'schedule.change', input: { shift: shift.id, kind: '' } }, /Вида смены «» нет/);
  await ai.ok('run', { operation: 'schedule.publish', input: { from: MON, to: SUN } });
  assert.deepEqual((await own(ann, addDays(MON, 2))).shifts.map((s) => [s.from, s.to]), [['10:00', '18:00']]);

  const ask = ok<any>(await ann.post(`/shifts/${shift.id}/ask`, { toUserId: bob.id }));
  await ai.fails('run', { operation: 'schedule.decide', input: { ask: ask.id, act: 'approve' } }, /согласиться коллега/);

  // Ключ только на чтение график не меняет: инструмента записи у него нет, а если он есть ради других операций, эта откажет.
  const small = await agent(a, a.admin, { scopes: all('read', 'schedule') });
  assert.ok(!(await small.tools()).includes('write') || (await small.call('write', { operation: 'schedule.plan', input: { from: MON, to: SUN, shifts: [{ people: ['Анна Первая'], kind: 'День' }] } })).failed);
  assert.equal((await small.ok('read', { operation: 'schedule.duty', input: {} })).people.length, 0);
});

test('через документ агент меняет правила, а график в документ не попадает', async () => {
  await ai.ok('apply_config', { doc: { parts: { shiftRules: { take: 'lead' } } } });
  assert.equal(ok<any>(await a.admin.get('/settings/shifts')).take, 'lead');
  await put(a.admin, body(ann.id, addDays(MON, 21), '09:00', '18:00', { note: 'Секретная заметка' }));
  await edit(a.admin, { add: [body(bob.id, addDays(MON, 21), '09:00', '18:00')] });
  assert.ok(!JSON.stringify(ok(await a.admin.post('/config/export'))).includes('Секретная заметка'));
});
