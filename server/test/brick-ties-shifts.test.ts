// Запись по графику смен: мест столько, сколько людей на смене, а отменённая смена не теряет ни записи, ни заявки.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import type { FieldDef } from '@crm/shared/fields';
import { addDays } from '@crm/shared/report';
import { newSlot, type SlotRules } from '@crm/shared/slots';
import { checkBookings } from '../src/modules/shifts/bookings.ts';
import { forgetLimits } from '../src/modules/engine/public.ts';
import { body, put, told, wipe, workdays } from './shifts-kit.ts';
import { ok, publish, testApp, turn, view, type Client, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let anna: Client;
let boris: Client;
let master: string;
const DAY = addDays(ourToday(), 5);
const rules = (o: Partial<SlotRules> = {}): SlotRules => ({ ...newSlot(), holidays: false, notice: 0, ahead: 60, when: 'shift', ...o });
const at = (hour: number) => `${DAY}T${String(hour).padStart(2, '0')}:00:00.000Z`;

before(async () => {
  t = await testApp();
  await workdays(t, 'UTC');
  [anna, boris] = [await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Борис' })];
  master = await t.id('roles', 'junior');
});
after(() => t.close());
beforeEach(async () => {
  await wipe(t);
  await t.sql`truncate slot_bookings`;
  forgetLimits();
});

/** Процесс по ссылке: клиент выбирает время, заявка ждёт задачу мастера. */
async function booking(form: FieldDef[]) {
  const id = await publish(t, { start: { kind: 'link' }, title: 'Запись', form, steps: [{ id: 'job', kind: 'task', who: { kind: 'role', roleId: await t.id('roles', 'lead'), team: 'any' }, action: 'встречает клиента', form: [], due: null, late: 'remind', watchers: [] }] });
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
  let n = 0;
  const send = (time: string) => t.app.inject({ method: 'POST', url: `/api/start/${token}`, remoteAddress: `10.1.0.${++n}`, payload: { data: { at: time } } });
  const free = async (who = '') => {
    const r = (await t.app.inject({ url: `/api/start/${token}/slots?field=at&from=${DAY}${who && `&who=${who}`}` })).json();
    return { spots: r.spots.map((s: { name: string }) => s.name), hours: (r.days.find((d: { date: string }) => d.date === DAY)?.times ?? []).map((x: string) => Number(x.slice(11, 13))) };
  };
  const requests = async () => (await t.sql<{ id: string }[]>`select id from requests where process_id = ${id} order by created_at`).map((r) => r.id);
  return { id, send, free, requests };
}
const time = (slot: SlotRules): FieldDef => ({ id: 'at', name: 'Когда', type: 'datetime', required: true, slot });

test('мест столько, сколько людей нужной роли и команды на смене: двадцать клиентов разом получают ровно два', async () => {
  const any = await booking([time(rules({ roles: [master] }))]);
  assert.deepEqual((await any.free()).hours, [], 'графика ещё нет, записываться не к кому');
  await put(t.admin, body(anna.id, DAY, '09:00', '12:00'), body(boris.id, DAY, '10:00', '13:00'), body(t.admin.id, DAY, '06:00', '20:00'));
  assert.deepEqual((await any.free()).hours, [9, 10, 11, 12], 'смена администратора не в счёт');
  const all = await Promise.all(Array.from({ length: 20 }, () => any.send(at(10))));
  assert.deepEqual(all.map((r) => r.statusCode).sort(), [200, 200, ...Array(18).fill(400)]);
  assert.deepEqual((await any.free()).hours, [9, 11, 12]);
  assert.equal((await any.send(at(9))).statusCode, 200);
  assert.equal((await any.send(at(9))).json().error.code, 'taken', 'в девять на смене один человек');
  assert.equal((await any.send(at(14))).json().error.code, 'taken', 'вне смен клиент не запишется');

  // Другое поле считает тех же людей: в одиннадцать Анна уже занята, а команда у неё своя.
  const team = await booking([time(rules({ team: await t.id('teams', 'Команда 1') }))]);
  assert.deepEqual((await team.free()).hours, [11]);
});

test('запись к сотруднику из поля идёт по его сменам, а перерыв и ночная смена считаются по часам компании', async () => {
  const own = await booking([{ id: 'who', name: 'Мастер', type: 'user' }, time(rules({ by: 'who', roles: [master], minutes: 90, gap: 30 }))]);
  await put(t.admin, body(anna.id, DAY, '09:00', '13:00'), body(boris.id, DAY, '22:00', '02:00'));
  assert.deepEqual(await own.free(), { spots: ['Анна', 'Борис'], hours: [9, 11, 22] });
  assert.deepEqual((await own.free(boris.id)).hours, [22]);
  assert.equal((await own.send(`${at(22)}|${anna.id}`)).statusCode, 400, 'у Анны ночью смены нет');
  assert.equal((await own.send(`${at(22)}|${boris.id}`)).statusCode, 200);
  assert.equal((await own.send(at(22))).json().error.code, 'taken', 'кроме Бориса ночью никого');
  // Отпускник на смене не бывает, даже если смену снять забыли.
  await t.sql`update users set away_from = ${DAY}, away_until = ${DAY} where id = ${anna.id}`;
  assert.deepEqual((await own.free()).hours, []);
  await t.sql`update users set away_from = null, away_until = null where id = ${anna.id}`;
});

test('смену отменили: запись переходит к свободному на смене, а если его нет, остаётся, и ответственный узнаёт один раз', async () => {
  const any = await booking([time(rules({ roles: [master] }))]);
  const [first] = await put(t.admin, body(anna.id, DAY, '09:00', '12:00'), body(boris.id, DAY, '09:00', '12:00'));
  assert.equal((await any.send(at(9))).statusCode, 200);
  assert.equal((await any.send(at(10))).statusCode, 200);
  await turn(t);
  const [a] = await any.requests();
  const lead = await t.user({ roles: ['lead'], name: 'Старший' });
  await t.sql`update tasks set assignee_id = ${lead.id} where request_id = any(${await any.requests()})`;
  const spots = async () => (await t.sql<{ spot: string; lost: boolean }[]>`select spot, lost_at is not null as lost from slot_bookings order by starts_at`).map((b) => [b.spot, b.lost]);
  const cancel = async (id: string) => { await ok(t.admin.post('/shifts/edit', { remove: [id] })); return ok(t.admin.post('/shifts/publish', { from: DAY, to: DAY })); };
  assert.equal((await cancel(first)).lost, undefined);
  assert.deepEqual(await spots(), [[`user:${boris.id}`, false], [`user:${boris.id}`, false]]);
  assert.deepEqual(await told(t, lead), [], 'клиента есть кому встретить, беспокоить некого');

  const [{ id: second }] = await t.sql<{ id: string }[]>`select id from shifts`;
  assert.equal((await cancel(second)).lost, 2);
  await t.sql.begin((tx) => checkBookings(tx));
  const notes = (await told(t, lead)).filter((x) => x.includes('осталась без сотрудника'));
  assert.equal(notes.length, 2, 'о каждой записи один раз');
  assert.match(notes[0], /Заявка № \d+ «Запись»/);
  const r = await view(t, a);
  assert.equal(r.status, 'active');
  assert.ok(r.log.some((l) => l.text.includes('Запись осталась')), JSON.stringify(r.log));
  assert.deepEqual((await spots()).map(([, lost]) => lost), [true, true], 'время по-прежнему занято');

  await put(t.admin, body(anna.id, DAY, '08:00', '12:00'));
  assert.deepEqual(await spots(), [[`user:${anna.id}`, false], [`user:${anna.id}`, false]], 'поставили другого, и записи снова с сотрудником');
});

test('запись к строке базы: часы даёт смена, а мест не больше, чем людей, пока это правило не сняли; документ настройки его переносит', async () => {
  const { id: base } = await ok(t.admin.post('/bases', { name: 'Боксы' }));
  const [{ id: name }] = (await ok(t.admin.get(`/bases/${base}`))).fields;
  for (const x of ['Первый', 'Второй', 'Третий']) await ok(t.admin.post(`/bases/${base}/rows`, { data: { [name]: x } }));
  const { id: visits } = await ok(t.admin.post('/bases', { name: 'Визиты' }));
  const { id: box } = await ok(t.admin.post(`/bases/${visits}/fields`, { name: 'Бокс', type: 'link', linkBaseId: base }));
  const slot = rules({ by: box, roles: [master] });
  const nobody = await t.admin.post(`/bases/${visits}/fields`, { name: 'Время', type: 'datetime', slot: rules({ by: box }) });
  assert.match(JSON.stringify(nobody.body), /выберите, кто должен быть на смене/);
  const { id: field } = await ok(t.admin.post(`/bases/${visits}/fields`, { name: 'Время', type: 'datetime', slot }));
  await put(t.admin, body(anna.id, DAY, '09:00', '11:00'), body(boris.id, DAY, '09:00', '11:00'));
  const [{ id: title }] = (await ok(t.admin.get(`/bases/${visits}`))).fields;
  const add = () => t.admin.post(`/bases/${visits}/rows`, { data: { [title]: 'Визит', [field]: at(9) } });
  const three = await Promise.all([add(), add(), add()]);
  assert.deepEqual(three.map((r) => r.body.error?.code ?? 'ok').sort(), ['ok', 'ok', 'taken'], `боксов три, а людей двое: ${JSON.stringify(three.map((r) => r.body.error))}`);
  const hours = async () => (await ok(t.admin.get(`/slots?field=${field}&from=${DAY}`))).days.find((d: { date: string }) => d.date === DAY)?.times.length;
  assert.equal(await hours(), 1);
  await ok(t.admin.patch(`/fields/${field}`, { slot: { ...slot, crowd: true } }));
  assert.equal(await hours(), 2);
  assert.equal((await add()).status, 200);

  const doc = await ok(t.admin.post('/config/export', {}));
  const said = Object.values<any>(Object.values<any>(doc.parts.bases).find((b) => b.name === 'Визиты').fields).find((f) => f.name === 'Время').slot;
  assert.deepEqual([said.when, said.crowd, said.roles], ['shift', true, ['roles.junior']]);
  const plan = await ok(t.admin.post('/config/plan', { doc }));
  assert.deepEqual([plan.changes, plan.problems], [[], []]);
});
