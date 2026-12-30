import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { gapsOf, marksOf, problemsOf, repeatDays, RULES, type Placed, type ShiftEdited, type Worker } from '@crm/shared/shifts';
import { expireAsks } from '../src/modules/shifts/self.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { board, body, code, edit, monday, near, ok, own, put, rules, told, today, wipe, workdays } from './shifts-kit.ts';

let t: TestApp;
let [lead, other, ann, bob, eve]: Client[] = [];
let [sales, junior, team1, team2]: string[] = [];
const MON = monday();
const SUN = addDays(MON, 6);
before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  other = await t.user({ roles: ['lead'], team: 'Команда 2', name: 'Олег' });
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  bob = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Боб' });
  eve = await t.user({ roles: ['sales'], team: 'Команда 2', name: 'Ева' });
  [sales, junior, team1, team2] = [await t.id('roles', 'sales'), await t.id('roles', 'junior'), await t.id('teams', 'Команда 1'), await t.id('teams', 'Команда 2')];
  await t.sql`update teams set lead_id = case id when ${team1} then ${lead.id}::uuid else ${other.id}::uuid end where id in (${team1}, ${team2})`;
  await workdays(t);
});
after(() => t?.close());

// ——— Подсчёты ———

test('повторы, предупреждения и нехватка людей считаются без базы', () => {
  const range = { from: '2030-01-07', to: '2030-01-14' };
  assert.deepEqual(repeatDays({ by: 'week', days: [1, 7] }, range).map((x) => x.day), ['2030-01-07', '2030-01-13', '2030-01-14']);
  assert.deepEqual(repeatDays({ by: 'cycle', slots: [0, 1, null, null] }, range).map((x) => [x.day.slice(-2), x.slot]), [['07', 0], ['08', 1], ['11', 0], ['12', 1]]);
  const H = 3_600_000;
  const p = (id: string, day: string, a: number, b: number, userId = 'a'): Placed => ({ id, userId, roleId: null, day, start: a * H, end: b * H });
  const man = (more: Partial<Worker> = {}): Worker => ({ id: 'a', active: true, roleIds: ['r'], teams: ['t'], away: null, cant: {}, ...more });
  const kinds = (list: Placed[], w = man(), r = RULES) => problemsOf(list, new Map([['a', w]]), r).map((x) => `${x.kind}:${x.shiftId}`);
  assert.deepEqual(kinds([p('1', 'd1', 9, 18), p('2', 'd1', 17, 20)]), ['overlap:2']);
  assert.deepEqual(kinds([p('1', 'd1', 9, 18), p('2', 'd2', 24, 30)]), ['rest:2']);
  assert.deepEqual(kinds([p('1', 'd1', 9, 13), p('2', 'd1', 17, 20)]), [], 'разорванный день это не короткий отдых');
  assert.deepEqual(kinds([p('1', '2030-01-02', 9, 18)], man({ away: { from: '2030-01-01', until: null }, cant: { '2030-01-02': '' } })), ['away:1', 'cant:1']);
  // Каждую проверку можно выключить или сделать запретом.
  const checks = { ...RULES.checks, overlap: 'off' as const, rest: 'deny' as const };
  assert.deepEqual(problemsOf([p('1', 'd1', 9, 18), p('2', 'd1', 17, 20), p('3', 'd2', 24, 30)], new Map([['a', man()]]), { ...RULES, checks }).map((x) => [x.kind, x.deny]), [['rest', true]]);

  const need = { id: 'n', name: '', teamId: 't', roleId: 'r', days: [1], from: '', to: '', people: 2 };
  const both = new Map([['a', man()], ['b', man({ id: 'b' })], ['c', man({ id: 'c', roleIds: ['x'] })]]);
  assert.deepEqual(gapsOf([p('1', 'd', 9, 18), p('2', 'd', 12, 20, 'b'), p('3', 'd', 9, 20, 'c')], both, [{ need, day: 'd', start: 9 * H, end: 21 * H }]).map((g) => [g.start / H, g.end / H, g.have]), [[9, 12, 1], [18, 20, 1], [20, 21, 0]]);

  const plan = { start: 9 * H, end: 18 * H, minutes: 480 };
  const marks = (a: number, b: number | null, minutes: number, now = 30, byShift = true) => marksOf(plan, { start: a * H, end: b === null ? null : b * H, minutes, byShift }, now * H, RULES).map((m) => [m.kind, m.minutes]);
  assert.deepEqual(marks(9, 18, 480), []);
  assert.deepEqual(marks(9.5, 17, 390), [['late', 30], ['early', 60]]);
  assert.deepEqual(marks(9, 20, 600), [['over', 120]]);
  assert.deepEqual(marks(9, 12, 180, 13, false), [], 'по активности «ушёл раньше» известно только в конце смены');
  assert.deepEqual(marksOf(plan, null, 10 * H, RULES).map((m) => m.kind), ['waiting']);
  assert.deepEqual(marksOf(plan, null, 19 * H, RULES).map((m) => m.kind), ['absent']);
  assert.deepEqual(marksOf(null, { start: 0, end: H, minutes: 60, byShift: true }, 2 * H, RULES).map((m) => m.kind), ['extra']);
});

test('ночная смена, перевод часов и другой часовой пояс', async () => {
  await wipe(t);
  await workdays(t, 'Europe/Berlin');
  // Последнее воскресенье марта и октября: ночь перевода часов в Европе.
  const sunday = (month: number) => {
    for (let y = Number(today().slice(0, 4)); ; y++) {
      const last = new Date(Date.UTC(y, month, 0));
      const d = addDays(last.toISOString().slice(0, 10), -(last.getUTCDay() || 7) % 7);
      if (d > addDays(today(), 2)) return d;
    }
  };
  const [spring, autumn] = [sunday(3), sunday(10)];
  const night = async (day: string) => { await edit(t.admin, { add: [body(ann.id, day, '22:00', '06:00', { rest: 30 })] }); return (await board(t.admin, day)).shifts[0]; };
  assert.equal((await night(addDays(spring, -1))).minutes, 7 * 60 - 30, 'весной ночь на час короче');
  assert.equal((await night(addDays(autumn, -1))).minutes, 9 * 60 - 30, 'осенью на час длиннее');
  const plain = await night(addDays(spring, -4));
  assert.deepEqual([plain.minutes, plain.startsAt.slice(11, 16), plain.endsAt.slice(0, 10)], [450, '21:00', addDays(spring, -3)]);
  // Сменили пояс: «с 22 до 6» осталось «с 22 до 6», моменты сдвинулись.
  await workdays(t, 'Asia/Tokyo');
  const moved = (await board(t.admin, addDays(spring, -4))).shifts[0];
  assert.deepEqual([moved.from, moved.to, moved.minutes, moved.startsAt.slice(11, 16)], ['22:00', '06:00', 450, '13:00']);
  await workdays(t);
});

// ——— Черновик ———

test('черновик видит только руководитель, а публикация сообщает каждому о его сменах', async () => {
  await wipe(t);
  const { added, edit: first } = await edit(lead, { add: [body(ann.id, MON, '09:00', '18:00'), body(ann.id, addDays(MON, 1), '09:00', '18:00'), body(bob.id, MON, '20:00', '08:00')] });
  assert.equal(added.length, 3);
  let b = await board(lead, MON, SUN);
  assert.deepEqual([b.drafts, b.shifts.map((s) => s.draft)], [3, ['new', 'new', 'new']]);
  assert.deepEqual([(await board(ann, MON, SUN)).shifts.length, (await own(bob, MON, SUN)).shifts.length], [0, 0]);
  // Отмена и возврат отмены.
  const undone = ok(await lead.post<ShiftEdited>(`/shifts/edits/${first}/undo`));
  assert.equal((await board(lead, MON, SUN)).shifts.length, 0);
  assert.equal((await lead.post(`/shifts/edits/${first}/undo`)).status, 409);
  ok(await lead.post(`/shifts/edits/${undone.edit}/undo`));

  assert.deepEqual(ok(await lead.post('/shifts/publish', { from: MON, to: SUN })), { people: 2, shifts: 3 });
  assert.deepEqual([(await board(ann, MON, SUN)).shifts.length, (await own(bob, MON, SUN)).shifts.length], [3, 1]);
  assert.match((await told(t, ann)).join(), /Новых смен: 2/);
  assert.match((await told(t, bob)).join(), /Вам поставили смену: .*20:00–08:00/);
  assert.deepEqual([await told(t, lead), await told(t, eve)], [[], []]);
  assert.equal((await lead.post(`/shifts/edits/${undone.edit}/undo`)).status, 409, 'опубликованное не отменяют');

  // Меняется одна смена: второй человек ничего не получает.
  await t.sql`truncate notifications cascade`;
  await edit(lead, { change: [{ id: added[0], from: '10:00' }] });
  b = await board(lead, MON);
  assert.deepEqual([b.shifts.find((s) => s.id === added[0])!.draft, b.shifts.find((s) => s.id === added[0])!.was!.from], ['changed', '09:00']);
  assert.equal((await own(ann, MON)).shifts[0].from, '09:00');
  // Вернули прежнее время: черновика больше нет.
  await edit(lead, { change: [{ id: added[0], from: '09:00' }] });
  assert.equal((await board(lead, MON, SUN)).drafts, 0);
  await edit(lead, { change: [{ id: added[0], from: '10:00' }], remove: [added[1]] });
  ok(await lead.post('/shifts/publish', { from: MON, to: SUN }));
  assert.match((await told(t, ann)).join(), /перенесено или исправлено: 1, отменено: 1/);
  assert.deepEqual(await told(t, bob), []);
});

test('правка меняет только названное, а убранная смена возвращается целиком', async () => {
  await wipe(t);
  const kind = ok(await t.admin.post('/shifts/kinds', { name: 'Утро', from: '07:00', to: '15:00', rest: 30 }));
  const full = { kindId: kind.id, roleId: sales, rest: 45, note: 'Ключи у охраны' };
  const [id] = await put(lead, body(ann.id, MON, '07:00', '15:00', full));
  await edit(lead, { change: [{ id, userId: bob.id, day: addDays(MON, 1) }] });
  const moved = (await board(lead, addDays(MON, 1))).shifts[0];
  assert.deepEqual([moved.userId, moved.kindId, moved.roleId, moved.rest, moved.note, moved.from], [bob.id, kind.id, sales, 45, full.note, '07:00']);
  await edit(lead, { remove: [id] });
  assert.equal((await board(lead, MON)).shifts[0].draft, 'gone');
  await edit(lead, { change: [{ id }] });
  const back = (await board(lead, MON)).shifts[0];
  assert.deepEqual([back.draft, back.userId, back.kindId, back.rest, back.note], [null, ann.id, kind.id, 45, full.note]);
});

test('повтор на неделю вперёд, копия недели, отпуск, предупреждения и сколько людей нужно', async () => {
  await wipe(t);
  const kind = ok(await t.admin.post('/shifts/kinds', { name: 'День', color: 'teal', from: '09:00', to: '18:00', rest: 60 }));
  assert.equal((await lead.post('/shifts/kinds', { name: 'Ночь', from: '22:00', to: '06:00' })).status, 403);
  assert.equal((await t.admin.post('/shifts/kinds', { name: 'Кривая', from: '09:00', to: '10:00', rest: 60 })).status, 400);
  // Потребность своей команды ведёт тимлид, а всей компании только тот, кто ведёт график всех.
  const need = ok(await lead.post('/shifts/needs', { teamId: team1, roleId: sales, days: [1], from: '09:00', to: '21:00', people: 2 }));
  assert.equal((await lead.post('/shifts/needs', { roleId: sales, days: [1], from: '09:00', to: '21:00', people: 2 })).status, 403);
  assert.equal((await other.patch(`/shifts/needs/${need.id}`, { people: 1 })).status, 404);

  await t.sql`update users set away_from = ${addDays(MON, 7)}, away_until = ${addDays(MON, 8)} where id = ${bob.id}`;
  const add = [0, 1, 2].flatMap((i) => [ann.id, bob.id].map((id) => body(id, addDays(MON, i), '09:00', '18:00', { kindId: kind.id, rest: 60 })));
  await edit(lead, { add: [...add, body(null, MON, '18:00', '21:00', { teamId: team1, roleId: sales })] });
  const copied = ok(await lead.post('/shifts/copy', { from: MON, to: addDays(MON, 7), weeks: 1 }));
  assert.deepEqual([copied.added.length, copied.skipped], [5, 2]);
  // Второй раз копия ничего не удваивает.
  ok(await lead.post('/shifts/copy', { from: MON, to: addDays(MON, 7), weeks: 1 }));
  const next = await board(lead, addDays(MON, 7), addDays(MON, 13));
  assert.equal(next.shifts.length, 5);
  assert.deepEqual(next.gaps.map((g) => [g.from, g.to, g.have]), [['09:00', '18:00', 1], ['18:00', '21:00', 0]]);

  await edit(lead, { add: [body(bob.id, addDays(MON, 7), '09:00', '18:00'), body(ann.id, addDays(MON, 1), '22:00', '02:00')] });
  ok(await ann.post('/shifts/wishes', { day: addDays(MON, 1), on: true, note: 'Врач' }));
  const b = await board(lead, MON, addDays(MON, 7));
  const seen = b.problems.map((p) => `${p.userId === ann.id ? 'ann' : 'bob'}:${p.kind}:${p.day}`);
  assert.deepEqual(seen.sort(), [`ann:cant:${addDays(MON, 1)}`, `ann:cant:${addDays(MON, 1)}`, `ann:rest:${addDays(MON, 2)}`, `bob:away:${addDays(MON, 7)}`]);
  assert.equal(b.people.find((p) => p.id === ann.id)!.cant[addDays(MON, 1)], 'Врач');
  // Сотруднику предупреждения, нужды и чужие пожелания не показываются.
  const mine = await board(bob, MON, SUN);
  assert.deepEqual([mine.problems, mine.gaps, mine.needs, mine.drafts, mine.people.find((p) => p.id === ann.id)!.cant], [[], [], [], 0, {}]);
  await t.sql`update users set away_from = null, away_until = null`;
  ok(await lead.post(`/shifts/needs/${need.id}/archive`));
});

test('запрещённое правилами не публикуется, а остальное остаётся предупреждением', async () => {
  await wipe(t);
  await rules(t, { checks: { ...RULES.checks, overlap: 'deny' } });
  await edit(lead, { add: [body(ann.id, MON, '09:00', '18:00'), body(ann.id, MON, '17:00', '20:00')] });
  const r = await lead.post('/shifts/publish', { from: MON, to: SUN });
  assert.equal(r.status, 409);
  assert.match(r.body.error.message, /Анна.*Две смены сразу/);
  assert.equal((await own(ann, MON)).shifts.length, 0);
  await rules(t);
  ok(await lead.post('/shifts/publish', { from: MON, to: SUN }));
  assert.equal((await own(ann, MON)).shifts.length, 2);
});

test('тимлид не трогает чужую команду, а что видят сотрудники, решает настройка', async () => {
  await wipe(t);
  const [theirs] = await put(other, body(eve.id, MON, '09:00', '18:00', { note: 'Подмена' }));
  assert.equal((await lead.post('/shifts/edit', { add: [body(eve.id, MON, '09:00', '18:00')] })).status, 403);
  assert.equal((await lead.post('/shifts/edit', { change: [{ id: theirs, from: '10:00' }] })).status, 403);
  assert.equal((await lead.post('/shifts/edit', { remove: [theirs] })).status, 403);
  assert.equal((await lead.post('/shifts/edit', { add: [body(null, MON, '09:00', '18:00')] })).status, 403, 'свободная смена для всех команд');
  assert.equal((await ann.post('/shifts/edit', { add: [body(ann.id, MON, '09:00', '18:00')] })).status, 403);
  assert.equal((await lead.put('/settings/shifts', RULES)).status, 403);
  // Свою смену чужому не переносят и черновик чужой команды не публикуют.
  const [mine] = (await edit(lead, { add: [body(ann.id, MON, '09:00', '18:00')] })).added;
  assert.equal((await lead.post('/shifts/edit', { change: [{ id: mine, userId: eve.id }] })).status, 403);
  assert.deepEqual(ok(await other.post('/shifts/publish', { from: MON, to: SUN })), { people: 0, shifts: 0 });
  const names = async (u: Client) => (await board(u, MON)).people.map((p) => p.name);
  assert.deepEqual([(await names(bob)).includes('Ева'), (await names(bob)).includes('Анна')], [false, true]);
  await rules(t, { see: 'own' });
  assert.deepEqual(await names(bob), ['Боб']);
  assert.ok((await names(lead)).includes('Анна'), 'руководитель видит своих всегда');
  await rules(t, { see: 'all' });
  const open = await board(bob, MON);
  assert.deepEqual([open.people.some((p) => p.id === eve.id), open.shifts.find((s) => s.id === theirs)!.note, open.shifts.some((s) => s.id === mine)], [true, '', false]);
  // Право «Вести график всех» открывает всё.
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${junior}, 'cap', 'schedule', 'true')`;
  const boss = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Вера' });
  await edit(boss, { change: [{ id: theirs, from: '10:00' }] });
  await rules(t);
  await t.sql`delete from grants where role_id = ${junior} and object = 'cap' and object_id = 'schedule'`;
});

test('роль без отметки «составляет график» оставляет руководителя обычным сотрудником', async () => {
  await wipe(t);
  const [id] = await put(lead, body(ann.id, MON, '09:00', '18:00'));
  const role = await t.id('roles', 'lead');
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${role}, 'lead', '*', ${t.sql.json({ schedule: false })}) on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
  assert.equal((await lead.post('/shifts/edit', { remove: [id] })).status, 403);
  assert.equal((await board(lead, MON)).manage, null);
  // Просьба об обмене уходит тому, кто её может решить.
  const ask = ok(await ann.post(`/shifts/${id}/ask`, { toUserId: bob.id })).id;
  await t.sql`truncate notifications cascade`;
  ok(await bob.post(`/shifts/asks/${ask}/agree`));
  assert.deepEqual([await told(t, lead), (await told(t, t.admin)).length], [[], 1]);
  await t.sql`delete from grants where role_id = ${role} and object = 'lead'`;
});

// ——— Люди сами ———

test('две руки берут одну свободную смену: достаётся одному', async () => {
  await wipe(t);
  const [id] = await put(lead, body(null, MON, '09:00', '18:00', { teamId: team1, roleId: sales }));
  assert.deepEqual([(await own(ann, MON)).free.length, (await own(eve, MON)).free.length], [1, 0]);
  const got = await Promise.all([ann.post(`/shifts/${id}/take`), bob.post(`/shifts/${id}/take`)]);
  assert.deepEqual(got.map((r) => r.status).sort(), [200, 409]);
  const [row] = await t.sql`select user_id from shifts where id = ${id}`;
  assert.equal(row.user_id, got[0].status === 200 ? ann.id : bob.id);
  assert.match(code(got.find((r) => r.status === 409)!)[1], /уже взяли/);
  assert.equal((await told(t, lead)).length, 1);
  assert.notEqual((await eve.post(`/shifts/${id}/take`)).status, 200);
  // Две смены сразу и короткий отдых человек сам себе не устроит.
  const [again, early] = await put(lead, body(null, MON, '17:00', '22:00', { teamId: team1 }), body(null, addDays(MON, 1), '02:00', '08:00', { teamId: team1 }));
  const winner = got[0].status === 200 ? ann : bob;
  assert.match(code(await winner.post(`/shifts/${again}/take`))[1], /уже есть смена/);
  assert.match(code(await winner.post(`/shifts/${early}/take`))[1], /8 ч отдыха/);
});

test('свободная смена с решением руководителя и запрет брать самим', async () => {
  await wipe(t);
  await rules(t, { take: 'lead' });
  const [id] = await put(lead, body(null, MON, '09:00', '18:00', { teamId: team1, roleId: sales }));
  await t.sql`truncate notifications cascade`;
  assert.deepEqual([ok(await ann.post(`/shifts/${id}/take`)), ok(await bob.post(`/shifts/${id}/take`))], [{ asked: true }, { asked: true }]);
  assert.equal((await ann.post(`/shifts/${id}/take`)).status, 409);
  assert.equal((await t.sql`select user_id from shifts where id = ${id}`)[0].user_id, null);
  const asks = (await board(lead, MON)).asks;
  assert.deepEqual([asks.length, (await board(other, MON)).asks.length, (await told(t, lead)).length], [2, 0, 2]);
  const annAsk = asks.find((a) => a.userId === ann.id)!;
  assert.equal((await ann.post(`/shifts/asks/${annAsk.id}/approve`)).status, 403);
  ok(await lead.post(`/shifts/asks/${annAsk.id}/approve`));
  assert.equal((await t.sql`select user_id from shifts where id = ${id}`)[0].user_id, ann.id);
  assert.match((await told(t, bob)).join(), /уже отдали/);
  assert.equal((await own(bob, MON)).asks[0].status, 'cancelled');
  await rules(t, { take: 'off' });
  await put(lead, body(null, SUN, '09:00', '18:00', { teamId: team1 }));
  assert.equal((await own(bob, MON)).free.length, 0);
  await rules(t);
});

test('обмен без подтверждения ничего не меняет, с подтверждением меняет обе смены', async () => {
  await wipe(t);
  const [a, b] = await put(lead, body(ann.id, MON, '09:00', '18:00'), body(bob.id, addDays(MON, 2), '09:00', '18:00'));
  const owners = async () => (await t.sql`select user_id from shifts order by day`).map((s) => (s.user_id === ann.id ? 'ann' : 'bob')).join();
  const ask = async (more: object = {}) => ok(await ann.post(`/shifts/${a}/ask`, { toShiftId: b, ...more })).id as string;
  assert.equal((await bob.post(`/shifts/${a}/ask`, { toUserId: ann.id })).status, 404, 'чужую смену не отдают');
  assert.equal((await ann.post(`/shifts/${a}/ask`, { toUserId: eve.id })).status, 404, 'коллега другой команды');
  const first = await ask();
  assert.equal((await ann.post(`/shifts/${a}/ask`, { toUserId: bob.id })).status, 409, 'вторая просьба о той же смене');
  assert.equal((await lead.post(`/shifts/asks/${first}/approve`)).status, 403, 'коллега ещё не согласился');
  assert.equal(await owners(), 'ann,bob');
  ok(await bob.post(`/shifts/asks/${first}/agree`));
  assert.equal(await owners(), 'ann,bob', 'согласия коллеги мало');
  assert.equal((await other.post(`/shifts/asks/${first}/approve`)).status, 404, 'чужой тимлид');
  assert.equal((await bob.post(`/shifts/asks/${first}/approve`)).status, 403);
  ok(await lead.post(`/shifts/asks/${first}/decline`, { answer: 'Нельзя' }));
  assert.equal(await owners(), 'ann,bob');
  assert.match((await told(t, ann)).join(), /отклонён: Нельзя/);

  const second = await ask();
  ok(await bob.post(`/shifts/asks/${second}/agree`));
  assert.deepEqual((await board(lead, MON)).asks.map((x) => x.id), [second]);
  ok(await lead.post(`/shifts/asks/${second}/approve`));
  assert.equal(await owners(), 'bob,ann');
  assert.equal((await lead.post(`/shifts/asks/${second}/approve`)).status, 409);

  // Смену изменили, пока просьба ждала: договорённость к новой смене не относится.
  const third = ok(await bob.post(`/shifts/${a}/ask`, { toUserId: ann.id })).id;
  await edit(lead, { change: [{ id: a, from: '12:00' }] });
  ok(await lead.post('/shifts/publish', { from: MON, to: SUN }));
  assert.equal((await ann.post(`/shifts/asks/${third}/agree`)).status, 409);
});

test('обмен по согласию коллеги, запрет обменов, решение только по праву и просьба всем', async () => {
  await wipe(t);
  const [a] = await put(lead, body(ann.id, MON, '09:00', '18:00'));
  await rules(t, { swaps: 'off' });
  assert.equal((await ann.post(`/shifts/${a}/ask`, {})).status, 403);
  await rules(t, { swaps: 'free' });
  const open = ok(await ann.post(`/shifts/${a}/ask`, {})).id;
  assert.deepEqual([(await own(bob, MON)).asks.map((x) => x.can), (await own(eve, MON)).asks.length], [[['agree']], 0]);
  assert.match((await told(t, bob)).join(), /отдаёт смену/);
  ok(await bob.post(`/shifts/asks/${open}/agree`));
  assert.equal((await t.sql`select user_id from shifts where id = ${a}`)[0].user_id, bob.id);
  assert.match((await told(t, lead)).join(), /Берёт Боб/);

  await rules(t, { approver: 'planner' });
  const back = ok(await bob.post(`/shifts/${a}/ask`, { toUserId: ann.id })).id;
  ok(await ann.post(`/shifts/asks/${back}/agree`));
  assert.equal((await lead.post(`/shifts/asks/${back}/approve`)).status, 403);
  ok(await t.admin.post(`/shifts/asks/${back}/approve`));
  assert.equal((await t.sql`select user_id from shifts where id = ${a}`)[0].user_id, ann.id);
  await rules(t, { wishes: false });
  assert.equal((await ann.post('/shifts/wishes', { day: MON, on: true })).status, 403);
  await rules(t);
});

test('смена началась, а обмен не подтвердили: просьба закрывается, смена остаётся', async () => {
  await wipe(t);
  const [id] = await put(lead, body(ann.id, MON, '09:00', '18:00'));
  const ask = ok(await ann.post(`/shifts/${id}/ask`, { toUserId: bob.id })).id;
  const soon = near(-1, 3);
  await t.sql`update shifts set day = ${soon.day}, from_at = ${soon.from}, to_at = ${soon.to}`;
  await t.sql.begin((tx) => expireAsks(tx));
  assert.deepEqual((await t.sql`select a.status, s.user_id from shift_asks a join shifts s on s.id = a.shift_id where a.id = ${ask}`).map((x) => [x.status, x.user_id]), [['cancelled', ann.id]]);
  assert.match((await told(t, ann)).join(), /не успели подтвердить/);
});

// ——— План и факт, календарь, «сейчас» ———

test('план и факт: опоздал, не вышел, переработал; план рядом с табелем; кто видит', async () => {
  await wipe(t);
  await t.sql`truncate work_days, work_shifts, work_approvals, work_fixes`;
  const day = addDays(today(), -2);
  await put(lead, body(ann.id, day, '09:00', '18:00', { rest: 60 }), body(bob.id, day, '20:00', '04:00'), body(ann.id, addDays(day, 1), '09:00', '18:00'));
  assert.equal((await board(lead, day)).facts, null, 'учёт времени не ведётся');
  await t.admin.put('/settings/time', { activity: false, shifts: true, off: [], maxShift: 14 });
  const work = (u: Client, d: string, from: string, d2: string, to: string, rest = 0) => t.sql`insert into work_shifts (user_id, day, started_at, ended_at, rest) values (${u.id}, ${d}, ${`${d}T${from}:00+05:00`}, ${`${d2}T${to}:00+05:00`}, ${rest})`;
  await work(ann, day, '09:40', day, '18:00', 60);
  await work(bob, day, '20:00', addDays(day, 1), '06:00');
  const b = await board(lead, day, addDays(day, 1));
  const marks = b.facts!.map((f) => `${f.userId === ann.id ? 'ann' : 'bob'} ${f.day === day ? 1 : 2} ${f.marks.map((m) => `${m.kind}:${m.minutes}`).join()}`).sort();
  assert.deepEqual(marks, ['ann 1 late:40', 'ann 2 absent:540', 'bob 1 over:120']);
  // Коллега чужого времени не видит, а своё видит.
  assert.deepEqual([...new Set((await board(bob, day)).facts!.map((f) => f.userId))], [bob.id]);
  const sheet = ok(await lead.get<any>(`/time/sheet?from=${day}&to=${day}`)).people.find((p: any) => p.id === ann.id).days[0];
  assert.deepEqual([sheet.plan, sheet.minutes], [{ from: '09:00', to: '18:00', minutes: 480 }, 440]);
  await t.admin.put('/settings/time', { activity: false, shifts: false, off: [], maxShift: 14 });
});

test('личная ссылка на календарь отдаёт смены, а прежняя ссылка не меняется сама', async () => {
  await wipe(t);
  await put(lead, body(ann.id, MON, '20:00', '08:00', { note: 'Касса' }));
  const { url } = ok(await ann.post<any>('/calendar/link', {}));
  const load = async () => (await t.app.inject({ url: new URL(url).pathname })).body;
  const ics = await load();
  assert.match(ics, /SUMMARY:Смена 20:00–08:00/);
  assert.match(ics.replace(/\r\n /g, ''), /DTSTART:\d{8}T150000Z[\s\S]*DTEND:\d{8}T030000Z/);
  ok(await ann.put('/calendar', { tasks: true, views: [] }));
  assert.match(await load(), /Смена/, 'старая вкладка выбор не сбрасывает');
  ok(await ann.put('/calendar', { tasks: true, shifts: false, views: [] }));
  assert.doesNotMatch(await load(), /Смена/);
  // Черновик в календарь не попадает.
  await t.sql`update calendar_links set shifts = true`;
  await edit(lead, { add: [body(ann.id, addDays(MON, 3), '09:00', '18:00')] });
  assert.equal((await load()).match(/BEGIN:VEVENT/g)!.length, 1);
});

test('кто сейчас на смене: отметка в «Кто есть кто» и кому она видна', async () => {
  await wipe(t);
  const now = near(-1, 3);
  await put(lead, body(ann.id, now.day, now.from, now.to));
  const shift = async (u: Client) => ok(await u.get<any[]>('/company/people')).find((p) => p.id === ann.id).shift;
  const names = async (u: Client) => ok(await u.get<any>('/shifts/now')).people.map((p: any) => p.name);
  assert.ok((await shift(eve)).until);
  assert.deepEqual([await names(eve), await names(bob)], [['Анна'], ['Анна']]);
  // Во сколько человек пришёл, это уже учёт времени: коллеге не видно.
  assert.equal(ok(await bob.get<any>('/shifts/now')).people[0].since, null);
  await rules(t, { now: 'team' });
  assert.deepEqual([await names(eve), await names(bob), await shift(eve)], [[], ['Анна'], null]);
  await rules(t, { now: 'lead' });
  assert.deepEqual([await names(bob), await names(lead), await names(ann)], [[], ['Анна'], ['Анна']]);
  await rules(t);
});
