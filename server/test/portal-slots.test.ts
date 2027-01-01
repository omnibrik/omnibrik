// Запись на время: двое не займут одно, часы идут по поясу компании, выбирают только свободное.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { newSlot, type SlotRules } from '@crm/shared/slots';
import { forgetLimits } from '../src/modules/engine/public.ts';
import { timesOf } from '../src/core/slots.ts';
import { publishDef } from './talk-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let one: Client;
let two: Client;
let base: string;
const F: Record<string, string> = {};
/** Каждый день с утра до вечера: тесты не зависят от дня недели и праздников. */
const daily = (o: Partial<SlotRules> = {}): SlotRules => ({ ...newSlot(), hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '12:00' }], holidays: false, notice: 0, ...o });
const day = (n: number) => addDays(ourToday(), n);

before(async () => {
  t = await testApp();
  one = await t.user({ roles: ['lead'], name: 'Мастер Один' });
  two = await t.user({ roles: ['lead'], name: 'Мастер Два' });
  const made = await t.admin.post('/bases', { name: 'Записи' });
  base = made.body.id;
  const add = async (key: string, body: object) => { const r = await t.admin.post(`/bases/${base}/fields`, body); assert.equal(r.status, 200, JSON.stringify(r.body)); F[key] = r.body.id; };
  await add('who', { name: 'Мастер', type: 'user' });
  await add('at', { name: 'Время', type: 'datetime', slot: daily({ by: F.who, roles: [await t.id('roles', 'lead')] }) });
  F.name = (await t.admin.get(`/bases/${base}`)).body.fields[0].id;
});
after(() => t.close());

const row = (name: string, who: string | null, at: string) => t.admin.post(`/bases/${base}/rows`, { data: { [F.name]: name, [F.who]: who, [F.at]: at } });
const free = async (q: Record<string, string>) => { const r = await t.admin.get(`/slots?${new URLSearchParams(q)}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

test('Занятое время пропадает из свободного, второй раз его не записать, а перенос и удаление его освобождают', async () => {
  const first = await free({ field: F.at, who: one.id, from: day(2) });
  assert.deepEqual(first.days[0].times.length, 3);
  const [a, b] = first.days[0].times;
  const made = await row('Первый', one.id, a);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const again = await row('Второй', one.id, a);
  assert.equal(again.status, 400);
  assert.equal(again.body.error.code, 'taken');
  assert.equal((await row('К другому мастеру', two.id, a)).status, 200);
  assert.deepEqual((await free({ field: F.at, who: one.id, from: day(2) })).days[0].times.length, 2);
  // Свою запись при переносе видно как свободную.
  assert.equal((await free({ field: F.at, who: one.id, from: day(2), row: made.body.row.id })).days[0].times.length, 3);
  assert.equal((await t.admin.patch(`/rows/${made.body.row.id}`, { data: { [F.at]: b }, version: 1 })).status, 200);
  assert.equal((await row('Второй', one.id, a)).status, 200);
  assert.equal((await t.admin.del(`/rows/${made.body.row.id}`)).status, 200);
  assert.equal((await row('Третий', one.id, b)).status, 200);
  assert.equal((await t.admin.post(`/rows/${made.body.row.id}/restore`)).status, 400, 'время удалённой строки уже занял другой');
});

test('Двадцать человек одновременно на последнее свободное время: записан один', async () => {
  const at = { id: 'f_at', name: 'Когда', type: 'datetime' as const, required: true, slot: daily({ hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '10:00', to: '11:00' }], ahead: 60 }) };
  const id = await publishDef(t, [{ id: 's1', kind: 'wait', mode: 'time', due: { n: 5, unit: 'day' }, until: null, filter: { match: 'all', items: [] } } as never], { form: [at], start: { kind: 'link' } });
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
  const [target] = (await t.app.inject({ url: `/api/start/${token}/slots?field=f_at&from=${day(5)}` })).json().days;
  assert.equal(target.times.length, 1);
  forgetLimits();
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => t.app.inject({ method: 'POST', url: `/api/start/${token}`, remoteAddress: `10.0.0.${i + 1}`, payload: { data: { f_at: target.times[0] } } })));
  assert.deepEqual(all.map((r) => r.statusCode).sort(), [200, ...Array(19).fill(400)]);
  assert.ok(all.filter((r) => r.statusCode === 400).every((r) => r.json().error.code === 'taken'), all.find((r) => r.statusCode === 400)!.body);
  const [{ n }] = await t.sql<{ n: number }[]>`select count(*)::int as n from slot_bookings where request_field = 'f_at'`;
  assert.equal(n, 1);
  // Отменённая заявка время отпускает.
  const [r] = await t.sql<{ id: string }[]>`select id from requests where process_id = ${id}`;
  assert.equal((await t.admin.post(`/requests/${r.id}/cancel`, { comment: 'Не придут' })).status, 200);
  assert.equal((await t.sql`select 1 from slot_bookings where request_field = 'f_at'`).length, 0);
});

test('По ссылке записываются к конкретному мастеру, а самого списка сотрудников в форме нет', async () => {
  const id = await publishDef(t, [{ id: 's1', kind: 'wait', mode: 'time', due: { n: 5, unit: 'day' }, until: null, filter: { match: 'all', items: [] } } as never], {
    form: [{ id: 'f_who', name: 'Мастер', type: 'user' }, { id: 'f_at', name: 'Когда', type: 'datetime', required: true, slot: daily({ by: 'f_who', choose: true, ahead: 60, roles: [await t.id('roles', 'lead')] }) }], start: { kind: 'link' },
  });
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
  const page = (await t.app.inject({ url: `/api/start/${token}` })).json();
  assert.deepEqual(page.form.map((f: { id: string }) => f.id), ['f_at']);
  const times = (await t.app.inject({ url: `/api/start/${token}/slots?field=f_at&from=${day(7)}` })).json();
  assert.deepEqual(times.spots.map((s: { name: string }) => s.name).sort(), ['Мастер Два', 'Мастер Один']);
  const time = times.days[0].times[0];
  const send = (at: string) => t.app.inject({ method: 'POST', url: `/api/start/${token}`, payload: { data: { f_at: at } } });
  assert.equal((await send(`${time}|${two.id}`)).statusCode, 200);
  assert.equal((await send(`${time}|${two.id}`)).json().error.code, 'taken');
  // Без выбора система сама ставит свободного, а третьему места нет.
  assert.equal((await send(time)).statusCode, 200);
  assert.deepEqual((await t.sql<{ who: string }[]>`select data ->> 'f_who' as who from requests where process_id = ${id} order by created_at`).map((x) => x.who), [two.id, one.id]);
  assert.equal((await send(time)).json().error.code, 'taken');
});

test('Перевод часов: несуществующего часа нет, повторного нет дважды, а рабочий день остаётся по часам компании', () => {
  const w = { timezone: 'Europe/Berlin', days: [1, 2, 3, 4, 5], holidays: [], start: '09:00', end: '18:00' } as never;
  const night = daily({ hours: [{ days: [7], from: '01:00', to: '05:00' }] });
  assert.deepEqual(timesOf(night, '2027-03-28', w).map((x) => x.toISOString()), ['2027-03-28T00:00:00.000Z', '2027-03-28T01:00:00.000Z', '2027-03-28T02:00:00.000Z']);
  assert.equal(new Set(timesOf(night, '2027-10-31', w).map((x) => x.getTime())).size, timesOf(night, '2027-10-31', w).length);
  const workday = daily({ hours: [{ days: [1, 5], from: '09:00', to: '10:00' }] });
  assert.equal(timesOf(workday, '2027-03-26', w)[0].toISOString(), '2027-03-26T08:00:00.000Z');
  assert.equal(timesOf(workday, '2027-03-29', w)[0].toISOString(), '2027-03-29T07:00:00.000Z');
});

test('Правила записи меняются документом настройки туда и обратно, а поле «к кому» нельзя удалить, пока к нему записывают', async () => {
  assert.equal((await t.admin.del(`/fields/${F.who}`)).status, 400);
  const read = async () => (await t.admin.post('/config/export', {})).body;
  const { parts: doc, ...head } = await read();
  const [key] = Object.entries<any>(doc.bases).find(([, b]) => b.name === 'Записи')!;
  const [at] = Object.entries<any>(doc.bases[key].fields).find(([, f]) => f.name === 'Время')!;
  const { slot } = doc.bases[key].fields[at];
  assert.deepEqual(slot.roles, ['roles.lead']);
  assert.equal(doc.bases[key].fields[slot.by].name, 'Мастер');
  const change = { ...head, parts: { bases: { [key]: { ...doc.bases[key], fields: { ...doc.bases[key].fields, [at]: { ...doc.bases[key].fields[at], slot: { ...slot, minutes: 30, gap: 15 } } } } } } };
  const plan = await t.admin.post('/config/plan', { doc: change });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.deepEqual(plan.body.problems ?? [], []);
  const done = await t.admin.post('/config/apply', { doc: change, stamp: plan.body.stamp });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual((await read()).parts.bases[key].fields[at].slot, { ...slot, minutes: 30, gap: 15 });
  assert.deepEqual((await t.admin.get(`/bases/${base}/structure`)).body.fields.find((f: any) => f.id === F.at).slot.by, F.who);
  assert.equal((await free({ field: F.at, who: two.id, from: day(9) })).days[0].times.length, 4);
});
