// Записи и брони в пробной копии: занятое там тоже занято, а вымышленные брони заканчиваются позже, чем начинаются.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { newSlot, newStay } from '@crm/shared/slots';
import { makeBase, ok } from './bricks-kit.ts';
import { copyApp, type CopyApp, type Tab } from './sandbox-kit.ts';

let t: CopyApp;
let a: Tab;
const day = (n: number) => addDays(ourToday(), n);
before(async () => {
  t = await copyApp();
  a = t.tab(t.admin.cookie);
});
after(() => t.close());

test('Копия помнит занятые дни и время, а новые брони в ней не пересекаются с прежними', async () => {
  const flats = await makeBase(t, { Имя: { type: 'text' } });
  const stays = await makeBase(t, { Гость: { type: 'text' }, Квартира: { type: 'link', linkBaseId: flats.id }, До: { type: 'date' } });
  const from = (await ok(t.admin.post(`/bases/${stays.id}/fields`, { name: 'Заезд', type: 'date', stay: { ...newStay(stays.f.До), by: stays.f.Квартира } }))).id;
  const at = (await ok(t.admin.post(`/bases/${stays.id}/fields`, { name: 'Осмотр', type: 'datetime', slot: { ...newSlot(), service: stays.f.Квартира, minutes: 30 } }))).id;
  const flat = await flats.add({ Имя: 'Студия' });
  const time = `${day(10)}T09:00:00.000Z`;
  await ok(t.admin.post(`/bases/${stays.id}/rows`, { data: { [stays.f.Гость]: 'Гость', [stays.f.Квартира]: [flat], [from]: day(10), [stays.f.До]: day(14), [at]: time } }));
  const s = await t.make(a, { rows: 'real', limit: 100, open: [] });
  assert.deepEqual([s.status, s.error], ['ready', null]);
  const inside = await t.inside()<{ from_day: string | null; minutes: number }[]>`select from_day::text, minutes from slot_bookings order by from_day nulls last`;
  assert.deepEqual(inside.map((x) => x.from_day), [day(10), null]);
  await a.enter();
  const g = Object.fromEntries((await t.inside()<{ id: string; name: string }[]>`select id, name from fields where base_id = ${stays.id}`).map((x) => [x.name, x.id]));
  const add = (a1: number, b: number) => a.post(`/bases/${stays.id}/rows`, { data: { [g.Гость]: 'Другой', [g.Квартира]: [flat], [g.Заезд]: day(a1), [g.До]: day(b) } });
  assert.equal((await add(12, 16)).status, 400);
  assert.equal((await add(14, 16)).status, 200);
});

test('Вымышленные брони проходят те же правила', async () => {
  const s = await t.make(a, { rows: 'example', limit: 6 });
  assert.deepEqual([s.status, s.error], ['ready', null]);
  const rows = await t.inside()<{ data: Record<string, any> }[]>`select r.data from rows r join bases b on b.id = r.base_id where exists (select 1 from fields f where f.base_id = b.id and f.name = 'Заезд')`;
  const g = Object.fromEntries((await t.inside()<{ id: string; name: string }[]>`select f.id, f.name from fields f where f.base_id in (select base_id from fields where name = 'Заезд')`).map((x) => [x.name, x.id]));
  assert.ok(rows.length > 0, 'часть броней могла попасть на занятые дни, но не все');
  assert.ok(rows.every((r) => r.data[g.До] > r.data[g.Заезд]), JSON.stringify(rows.slice(0, 2)));
});
