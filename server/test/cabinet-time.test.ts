import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { SheetReply, StatsReply, TeamStats, WorkReply } from '@crm/shared/worktime';
import { calc, count, is, only } from '@crm/shared/report-samples';
import { emptyReport, type ReportResult } from '@crm/shared/report';
import { registerHours } from '../src/core/ledger.ts';
import { createRow } from '../src/core/rows.ts';
import { registerPlan } from '../src/modules/cabinet/plan.ts';
import { closeForgotten, saveMarks } from '../src/modules/cabinet/time.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { close, DEAL, finish, ok, publish, start } from './motivation-kit.ts';

let t: TestApp;
let [lead, other, ann, bob]: Client[] = [];
const MINUTE = 60_000;
/** Сегодня и вчера по часам компании: Карачи, UTC+5 без перевода часов. */
const TZ = 'Asia/Karachi';
const date = (at = new Date()) => at.toLocaleDateString('en-CA', { timeZone: TZ });
const daysAgo = (n: number) => date(new Date(Date.now() - n * 86_400_000));
const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:00`);
/** Прошлый день того же или прошлого месяца: такие ещё можно исправить. */
const YESTERDAY = daysAgo(1);
const minute = (d: Date) => Math.floor(d.getTime() / MINUTE);
const settings = (more = {}) => ({ activity: true, shifts: false, off: [], maxShift: 14, ...more });
const turn = async (more = {}) => ok(await t.admin.put('/settings/time', settings(more)));
const work = async (who: Client, id = 'me', from = YESTERDAY, to = date()) => ok(await who.get<WorkReply>(`/time/people/${id}?from=${from}&to=${to}`));
const wipe = () => t.sql`truncate work_days, work_shifts, work_approvals, work_fixes`;
const shift = async (user: Client, day: string, from: string, to: string | null, rest = 0) =>
  (await t.sql`insert into work_shifts (user_id, day, started_at, ended_at, rest) values (${user.id}, ${day}, ${at(day, from)}, ${to && at(day, to)}, ${rest}) returning id`)[0].id as string;

before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  other = await t.user({ roles: ['lead'], team: 'Команда 2', name: 'Чужой тимлид' });
  ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  bob = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Боб' });
  await t.sql`update teams set lead_id = case name when 'Команда 1' then ${lead.id}::uuid else ${other.id}::uuid end where name in ('Команда 1', 'Команда 2')`;
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '18:00', holidays: [], timezone: TZ })})`;
});
after(async () => {
  registerHours(null);
  registerPlan(null);
  await t.close();
});

test('выключенный учёт не хранит ничего, а исключение для роли сильнее общего правила', async () => {
  const now = minute(new Date());
  assert.deepEqual(ok(await ann.post('/time/marks', { minutes: [now] })).on, false);
  assert.equal((await ann.post('/time/shift', { act: 'start' })).status, 409);
  await turn({ off: [await t.id('roles', 'sales')], shifts: true });
  assert.equal(ok(await ann.post('/time/marks', { minutes: [now] })).on, false);
  assert.equal((await ann.post('/time/shift', { act: 'start' })).status, 409);
  assert.equal(ok(await lead.post('/time/marks', { minutes: [now] })).saved, 1);
  const [n] = await t.sql`select (select count(*) from work_days where user_id = ${ann.id}) as days, (select count(*) from work_shifts) as shifts`;
  assert.deepEqual([Number(n.days), Number(n.shifts)], [0, 0]);
  await t.settle();
  // О начале учёта узнаёт каждый, кого он касается, и только он.
  const told = (await t.sql`select user_id from notifications where link = '/me/work'`).map((x) => x.user_id);
  assert.ok(told.includes(lead.id) && !told.includes(ann.id));
  await wipe();
});

test('две вкладки в одну минуту дают одну минуту, будущее и заднее число не принимаются', async () => {
  await turn();
  const now = minute(new Date());
  await Promise.all(Array.from({ length: 8 }, () => ann.post('/time/marks', { minutes: [now, now, now - 1] })));
  assert.equal(ok(await ann.post('/time/marks', { minutes: [now + 5, now + 600, now - 60, now - 1440] })).saved, 0);
  const own = await work(ann);
  assert.equal(own.totals.active, 2);
  // Обрыв связи на несколько минут отметок не теряет.
  assert.equal(ok(await ann.post('/time/marks', { minutes: [now - 5, now - 6] })).saved, 2);
  assert.equal((await work(ann)).totals.active, 4);
  // Руководитель видит ровно те же цифры.
  const [mine, seen] = [await work(ann), await work(lead, ann.id)];
  assert.deepEqual([seen.days, seen.totals], [mine.days, mine.totals]);
  assert.deepEqual([mine.manage, seen.manage], [false, true]);
  await wipe();
});

test('граница суток идёт по часам компании, вместе с рабочим временем и сменой пояса', async () => {
  const day = '2026-11-10';
  const mark = (time: string, d = day) => minute(at(d, time));
  await saveMarks(t.sql, ann.id, [mark('23:58'), mark('23:59'), mark('00:00', '2026-11-11'), mark('00:01', '2026-11-11')], false, at('2026-11-11', '00:01'));
  await saveMarks(t.sql, ann.id, [mark('08:59'), mark('09:00'), mark('09:01')], false, at(day, '09:01'));
  const r = await work(ann, 'me', day, '2026-11-11');
  assert.deepEqual(r.days.map((d) => [d.active, d.first, d.last, d.outside]), [[5, '08:59', '23:59', 3], [2, '00:00', '00:01', 2]]);
  assert.deepEqual(r.days[0].pieces, [[539, 542], [1438, 1440]]);
  // Отметка в ту же минуту после смены пояса попадает на своё место, а не дублируется.
  await t.sql`update settings set value = value || '{"timezone":"Asia/Tashkent"}' where key = 'workdays'`;
  await t.sql`update settings set value = value || '{"timezone":"Europe/Moscow"}' where key = 'workdays'`;
  await saveMarks(t.sql, ann.id, [mark('09:01'), mark('09:02')], false, at(day, '09:02'));
  assert.equal((await t.sql`select bit_count(marks) as n from work_days where user_id = ${ann.id} and day = ${day}`)[0].n, 6);
  await t.sql`update settings set value = value || ${t.sql.json({ timezone: TZ })} where key = 'workdays'`;
  // Перевод часов: сутки в 25 часов помещаются целиком.
  await t.sql`update settings set value = value || '{"timezone":"Europe/Berlin"}' where key = 'workdays'`;
  const night = Date.parse('2026-10-25T00:30:00Z') / MINUTE;
  for (const m of [night, night + 60, night + 120]) await saveMarks(t.sql, bob.id, [m], false, new Date(m * MINUTE));
  assert.deepEqual((await work(t.admin, bob.id, '2026-10-25', '2026-10-25')).days[0].pieces.map((p) => p[0]), [150, 150, 210], 'половина третьего бывает дважды');
  await t.sql`update settings set value = value || ${t.sql.json({ timezone: TZ })} where key = 'workdays'`;
  await wipe();
});

test('смена по кнопке: перерыв вычитается, вторая не начнётся, забытая закрывается один раз', async () => {
  await turn({ shifts: true });
  const both = await Promise.all([ann.post('/time/shift', { act: 'start' }), ann.post('/time/shift', { act: 'start' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await ann.post('/time/shift', { act: 'resume' })).status, 409);
  await t.sql`update work_shifts set started_at = now() - interval '2 hours', day = ${date(new Date(Date.now() - 2 * 3_600_000))} where user_id = ${ann.id}`;
  ok(await ann.post('/time/shift', { act: 'pause' }));
  await t.sql`update work_shifts set breaks = jsonb_build_array(jsonb_build_object('from', to_char((now() - interval '30 minutes') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'to', null))`;
  ok(await ann.post('/time/shift', { act: 'end' }));
  const [s] = await t.sql`select rest, ended_at, forgotten from work_shifts where user_id = ${ann.id}`;
  assert.ok(s.ended_at && !s.forgotten);
  assert.equal(s.rest, 30);
  assert.equal(ok(await ann.get('/time/now')).shift, null);

  // Начал позавчера и ушёл. Последнее, что известно: активность в 15:40.
  const day = daysAgo(2);
  await shift(bob, day, '10:00', null);
  await saveMarks(t.sql, bob.id, [minute(at(day, '15:39'))], true, at(day, '15:39'));
  const closed = await Promise.all([closeForgotten(t.sql), closeForgotten(t.sql), closeForgotten(t.sql)]);
  assert.equal(closed.reduce((a, b) => a + b), 1);
  await t.settle();
  const [x] = await t.sql`select ended_at, forgotten from work_shifts where user_id = ${bob.id}`;
  assert.deepEqual([x.ended_at.toISOString(), x.forgotten], [at(day, '15:40').toISOString(), true]);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${bob.id} and kind = 'time'`).length, 1);
  await wipe();
});

test('исправление без подтверждения не попадает ни в табель, ни в зарплату, прежнее значение остаётся', async () => {
  await turn({ shifts: true });
  const id = await shift(ann, YESTERDAY, '09:00', '12:00');
  const sheet = async (who: Client) => ok(await who.get<SheetReply>(`/time/sheet?from=${YESTERDAY}&to=${date()}`));
  const cell = async () => (await sheet(lead)).people.find((p) => p.id === ann.id)!.days.find((d) => d.day === YESTERDAY)!;
  assert.deepEqual([(await cell()).minutes, (await cell()).state], [180, 'waiting']);

  const wrong = await ann.post('/time/fixes', { day: YESTERDAY, shiftId: id, from: '09:00', to: '12:00', reason: 'так и было' });
  assert.match(JSON.stringify(wrong.body), /не изменилось/);
  assert.equal((await ann.post('/time/fixes', { day: date(new Date(Date.now() + 86_400_000)), from: '09:00', to: '10:00', reason: 'завтра' })).status, 400);
  const fix = ok(await ann.post('/time/fixes', { day: YESTERDAY, shiftId: id, from: '09:00', to: '18:30', rest: 60, reason: 'Не нажал «Закончить»' }));
  assert.equal(fix.waiting, true);
  assert.deepEqual([(await cell()).minutes, (await cell()).fix], [180, true]);
  // Пока о просьбе не решили, день не одобрить, а чужому руководителю и самому сотруднику решать её нельзя.
  assert.deepEqual(ok(await lead.post('/time/approve', { items: [{ userId: ann.id, day: YESTERDAY, minutes: 180 }] })).done, 0);
  for (const who of [ann, bob, other]) assert.equal((await who.post(`/time/fixes/${fix.id}/approve`)).status, 403);
  assert.equal((await ann.post('/time/fixes', { userId: bob.id, day: YESTERDAY, from: '09:00', to: '10:00', reason: 'чужое' })).status, 403);
  await t.settle();
  assert.equal((await t.sql`select 1 from notifications where user_id = ${lead.id} and link = '/me/team' and kind = 'time'`).length, 1);

  const verdicts = await Promise.all([lead.post(`/time/fixes/${fix.id}/approve`), t.admin.post(`/time/fixes/${fix.id}/decline`, { answer: 'нет' })]);
  assert.deepEqual(verdicts.map((r) => r.status).sort(), [200, 409]);
  if (verdicts[0].status === 200) assert.deepEqual([(await cell()).minutes, (await cell()).state], [510, 'approved']);
  const [f] = (await work(ann)).days.find((d) => d.day === YESTERDAY)!.fixes;
  assert.deepEqual([f.before, f.after.minutes], [{ minutes: 180, from: '09:00', to: '12:00', rest: 0 }, 510]);
  // Отклонённое ничего не меняет, а руководитель правит сам и объясняет почему.
  await t.sql`truncate work_approvals, work_fixes`;
  await t.sql`update work_shifts set started_at = ${at(YESTERDAY, '09:00')}, ended_at = ${at(YESTERDAY, '12:00')}, rest = 0`;
  const again = ok(await ann.post('/time/fixes', { day: YESTERDAY, shiftId: id, from: '08:00', to: '12:00', reason: 'раньше пришла' }));
  assert.equal((await lead.post(`/time/fixes/${again.id}/decline`, {})).status, 400);
  ok(await lead.post(`/time/fixes/${again.id}/decline`, { answer: 'Вас ещё не было' }));
  assert.deepEqual([(await cell()).minutes, (await cell()).state, (await cell()).fix], [180, 'waiting', false]);
  assert.equal(ok(await lead.post('/time/fixes', { userId: ann.id, day: YESTERDAY, shiftId: id, from: '09:00', to: '13:00', reason: 'Ушла в час' })).waiting, false);
  assert.deepEqual([(await cell()).minutes, (await cell()).state], [240, 'approved']);
  await wipe();
});

test('чужую команду тимлид не видит, свою видит вместе с вложенными, право «Учёт времени» открывает всех', async () => {
  await turn();
  await saveMarks(t.sql, ann.id, [minute(at(YESTERDAY, '10:00'))], false, at(YESTERDAY, '10:00'));
  const range = `from=${YESTERDAY}&to=${YESTERDAY}`;
  for (const url of [`/time/people/${ann.id}?${range}`, `/time/people/${ann.id}/stats`]) {
    assert.equal((await other.get(url)).status, 403);
    assert.equal((await bob.get(url)).status, 403);
    assert.equal((await lead.get(url)).status, 200);
  }
  assert.equal((await bob.get(`/time/sheet?${range}`)).status, 403);
  assert.equal((await bob.get(`/time/sheet/export?${range}`)).status, 403);
  const names = async (who: Client, more = '') => ok(await who.get<SheetReply>(`/time/sheet?${range}${more}`)).people.map((p) => p.name);
  assert.deepEqual(await names(lead), ['Анна', 'Боб']);
  assert.ok(!(await names(other)).includes('Анна'));
  assert.ok(!(await names(other, `&team=${await t.id('teams', 'Команда 1')}`)).length);
  assert.equal((await other.post('/time/approve', { items: [{ userId: ann.id, day: YESTERDAY, minutes: 1 }] })).status, 403);
  // Своё время руководитель не одобряет.
  assert.equal((await lead.post('/time/approve', { items: [{ userId: lead.id, day: YESTERDAY, minutes: 1 }] })).status, 403);

  // Отдел над командой: его руководитель видит и её.
  await t.sql`update teams set parent_id = (select id from teams where name = 'Команда 2') where name = 'Команда 1'`;
  assert.ok((await names(other)).includes('Анна'));
  await t.sql`update teams set parent_id = null`;
  const hr = await t.user({ roles: ['hr'] });
  assert.equal((await hr.get(`/time/sheet?${range}`)).status, 403);
  ok(await t.admin.put('/grants', { roleId: await t.id('roles', 'hr'), object: 'cap', objectId: 'time', rights: true }));
  assert.ok((await names(hr)).includes('Анна'));
  assert.equal((await hr.post('/time/approve', { items: [{ userId: ann.id, day: YESTERDAY, minutes: 1 }] })).status, 403, 'видеть и одобрять это разные права');
  const file = await lead.get(`/time/sheet/export?${range}`);
  assert.equal(file.status, 200);
  assert.ok(String(file.body).startsWith('PK'));
  await wipe();
});

test('смена → одобрение тимлида → строка в ведомости, а часы без одобрения в неё не входят', async () => {
  await turn({ shifts: true });
  const [fin, dir] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] })];
  ok(await dir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  const staff = await t.id('bases', 'staff');
  await t.sql.begin((tx) => createRow(tx, staff, { st_name: 'Анна', st_status: 'works', st_user: ann.id }, { userId: null }));
  const scheme = ok(await dir.post('/finance/pay-schemes', { name: 'Почасовая', monthly: false, hourly: true, rate: '12' })).id;
  const month = YESTERDAY.slice(0, 7);
  ok(await fin.post('/finance/pay-terms', { userId: ann.id, schemeId: scheme, from: `${month}-01` }));

  // Настоящая смена от первого нажатия до последнего, сдвинутая во вчерашний день.
  ok(await ann.post('/time/shift', { act: 'start' }));
  await t.sql`update work_shifts set started_at = now() - interval '3 hours'`;
  ok(await ann.post('/time/shift', { act: 'end' }));
  await t.sql`update work_shifts set day = ${YESTERDAY}, started_at = ${at(YESTERDAY, '09:00')}, ended_at = ${at(YESTERDAY, '16:50')}, rest = 30`;
  const line = async () => { const s = ok(await fin.get(`/finance/payrolls/${month}`)); return { line: s.people.find((p: any) => p.userId === ann.id)?.lines.find((l: any) => l.kind === 'hours'), warnings: s.payroll.warnings.join() }; };
  ok(await fin.post('/finance/payrolls', { month }));
  assert.equal((await line()).line, undefined);
  assert.match((await line()).warnings, /Анна: 7,33 ч ещё не одобрено/);

  const seen = ok(await lead.get<SheetReply>(`/time/sheet?from=${YESTERDAY}&to=${YESTERDAY}`)).people.find((p) => p.id === ann.id)!.days[0];
  assert.equal(seen.minutes, 440);
  assert.equal(ok(await lead.post('/time/approve', { items: [{ userId: ann.id, day: YESTERDAY, minutes: 439 }] })).skipped[0].why, 'Время изменилось, проверьте его ещё раз');
  // Одобрение ведёт к выплате: оставленный без присмотра компьютер его не даст.
  await t.sql`update sessions set proved_at = now() - interval '1 hour' where user_id = ${lead.id}`;
  for (const [url, body] of [['/time/approve', { items: [{ userId: ann.id, day: YESTERDAY, minutes: 440 }] }], ['/time/fixes', { userId: ann.id, day: YESTERDAY, from: '09:00', to: '10:00', reason: 'проверка' }]] as const) assert.equal((await lead.post(url, body)).body.error.code, 'prove');
  await t.sql`update sessions set proved_at = now() where user_id = ${lead.id}`;
  const twice = await Promise.all([1, 2].map(() => lead.post('/time/approve', { items: [{ userId: ann.id, day: YESTERDAY, minutes: 440 }] })));
  assert.equal(twice.reduce((s, r) => s + ok(r).done, 0), 1);
  const { payroll } = ok(await fin.get(`/finance/payrolls/${month}`));
  ok(await fin.post(`/finance/payrolls/${payroll.id}/rebuild`));
  const paid = (await line()).line;
  assert.deepEqual([paid.hours, paid.price, paid.amount], [7.33, 1200, 8796]);
  // Одобренное остаётся за человеком, даже если учёт потом выключили.
  await turn({ activity: false });
  ok(await fin.post(`/finance/payrolls/${payroll.id}/rebuild`));
  assert.equal((await line()).line.amount, 8796);
  await wipe();
});

test('числа в статистике те же, что в отчёте, на главной и в «Мотивации»', async () => {
  await turn();
  const deal = await publish(t, 'Сделка на проверку', DEAL);
  for (let i = 0; i < 3; i++) await close(t, ann, deal, { cur: 'USD', sum: '10' });
  await close(t, bob, deal, { cur: 'USD', sum: '10' });
  const late = await start(ann, deal, { cur: 'USD', sum: '5' });
  await t.sql`update tasks set due_at = now() - interval '1 hour', created_at = now() - interval '4 hours' where request_id = ${late}`;
  await finish(ann, late);
  await start(ann, deal, { cur: 'USD', sum: '1' });
  await t.settle();

  const mine = ok(await ann.get<StatsReply>('/time/people/me/stats?kind=month'));
  assert.deepEqual([mine.now.tasks, mine.now.requests, mine.now.late, mine.now.returned], [4, 4, 25, 0]);
  assert.equal(mine.team, null, 'в команде из трёх человек среднее выдало бы чужие цифры');
  const seen = ok(await lead.get<TeamStats>('/time/stats?kind=month')).people.find((p) => p.id === ann.id)!;
  assert.deepEqual(seen.now, mine.now);

  const config = { ...emptyReport('tasks'), view: 'rating', period: { field: 'done', kind: 'month' }, groups: [{ field: 'doer' }], measures: [count('n', 'Сделано', only(is('status', 'in', ['done', 'rejected']))), calc('h', 'Время', 'avg', 'hours')] };
  const report = ok(await t.admin.post<ReportResult>('/data/reports/run', { config })).rows.find((r) => r.key === ann.id)!;
  assert.deepEqual([report.cells[0][0].v, report.cells[1][0].v], [mine.now.tasks, mine.now.hours]);
  const person = ok<any>(await lead.get('/motivation/people?scope=team')).people.find((p: any) => p.id === ann.id);
  assert.deepEqual([person.closed, person.late, person.returned], [mine.now.requests, mine.now.late, mine.now.returned]);

  await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Четвёртый' });
  const four = ok(await ann.get<StatsReply>('/time/people/me/stats?kind=month'));
  assert.equal(four.team!.tasks, (4 + 1) / 4);
  assert.ok(!JSON.stringify(four).includes('Боб'));

  // Часы в отчёте «Рабочее время» те же, что в табеле, а план появляется рядом с фактом сам.
  await saveMarks(t.sql, ann.id, [0, 1, 2].map((i) => minute(at(YESTERDAY, '10:00')) + i), false, at(YESTERDAY, '10:02'));
  registerPlan(async (_db, ids) => new Map(ids.map((id) => [id, new Map([[YESTERDAY, { from: '09:00', to: '18:00', minutes: 480 }]])])));
  const day = (await work(lead, ann.id, YESTERDAY, YESTERDAY)).days[0];
  assert.deepEqual([day.minutes, day.plan?.minutes], [3, 480]);
  const hours = { ...emptyReport('worktime'), period: { field: null, kind: 'custom', from: YESTERDAY, to: YESTERDAY }, groups: [{ field: 'user' }], measures: [calc('h', 'Часы', 'sum', 'hours')] };
  ok(await t.admin.put('/grants', { roleId: await t.id('roles', 'sales'), object: 'cap', objectId: 'reports', rights: true }));
  const rows = async (who: Client) => ok(await who.post<ReportResult>('/data/reports/run', { config: hours })).rows.map((r) => r.key);
  assert.equal(ok(await t.admin.post<ReportResult>('/data/reports/run', { config: hours })).rows.find((r) => r.key === ann.id)!.cells[0][0].v, 3 / 60);
  assert.deepEqual([await rows(ann), await rows(bob)], [[ann.id], []]);
});
