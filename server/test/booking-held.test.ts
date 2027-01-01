// Занятое время не теряется: ни когда заявка пишет строку, ни когда у поля меняют правила, снимают смену или объединяют карточки.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { emptyDef, type FormField, type ProcessDef } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { addDays } from '@crm/shared/report';
import { newSlot, newStay, type SlotRules } from '@crm/shared/slots';
import { draft, forgetLimits, makeBase, nextIp, ok, publish, step, testApp, when, type TestApp } from './portal-kit.ts';
import type { Client } from './helpers.ts';
import { loadUser } from '../src/core/access.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { body, put, wipe, workdays } from './shifts-kit.ts';

let t: TestApp;
let anna: Client;
let boris: Client;
let junior: string;
let services: Awaited<ReturnType<typeof makeBase<'Имя' | 'Минуты' | 'Мастера' | 'В каталоге'>>>;
const S: Record<string, string> = {};
const all = [1, 2, 3, 4, 5, 6, 7];
const TODAY = ourToday();
const day = (n: number) => addDays(TODAY, n);
const at = (n: number, clock: string) => `${day(n)}T${clock}:00.000Z`;
const rules = (o: Partial<SlotRules> = {}): SlotRules => ({ ...newSlot(), hours: [{ days: all, from: '09:00', to: '18:00' }], holidays: false, notice: 0, step: 30, ...o });

before(async () => {
  t = await testApp();
  await workdays(t, 'UTC');
  [anna, boris] = [await t.user({ roles: ['junior'], name: 'Анна' }), await t.user({ roles: ['junior'], name: 'Борис' })];
  junior = await t.id('roles', 'junior');
  services = await makeBase(t, { Имя: { type: 'text' }, Минуты: { type: 'number' }, Мастера: { type: 'user' }, 'В каталоге': { type: 'bool' } });
  const add = async (key: string, data: object) => { S[key] = await services.add({ 'В каталоге': true, ...data } as never); };
  await add('cut', { Имя: 'Стрижка', Минуты: 30 });
  await add('paint', { Имя: 'Окрашивание', Минуты: 180 });
  await add('nails', { Имя: 'Маникюр', Минуты: 60, Мастера: anna.id });
  await add('off', { Имя: 'Скидка', Минуты: 0 });
});
beforeEach(() => forgetLimits());
after(() => t.close());

type Fields = 'Имя' | 'Мастер' | 'Услуга' | 'Время';
/** База записей к сотруднику. У каждого теста своя, чтобы занятость одного не мешала другому. */
async function visits(slot: Partial<SlotRules> = {}): Promise<{ id: string; f: Record<Fields, string>; add: (data: Partial<Record<Fields, unknown>>) => Promise<{ status: number; body: any }>; rule: SlotRules }> {
  const b = await makeBase(t, { Имя: { type: 'text' }, Мастер: { type: 'user' }, Услуга: { type: 'link', linkBaseId: services.id } });
  const rule = rules({ by: b.f.Мастер, roles: [junior], service: b.f.Услуга, serviceMinutes: services.f.Минуты, ...slot });
  const f = { ...b.f, Время: (await ok(t.admin.post(`/bases/${b.id}/fields`, { name: 'Время', type: 'datetime', slot: rule }))).id };
  return { id: b.id, f, rule, add: (data) => t.admin.post(`/bases/${b.id}/rows`, { data: Object.fromEntries(Object.entries(data).map(([k, v]) => [f[k as Fields], v])) }) };
}
const edit = async (id: string, data: object) => t.admin.patch(`/rows/${id}`, { data, version: (await t.sql<{ version: number }[]>`select version from rows where id = ${id}`)[0].version });
const held = async (field: string) => (await t.sql<{ a: Date; b: Date; minutes: number }[]>`select starts_at as a, ends_at as b, minutes from slot_bookings where row_field = ${field} order by starts_at`).map((x) => `${x.a.toISOString().slice(11, 16)}-${x.b.toISOString().slice(11, 16)} ${x.minutes}`);
const token = async (id: string) => (await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`)[0].token;
const http = async (method: 'GET' | 'POST', url: string, payload?: object) => { const r = await t.app.inject({ method, url: `/api${url}`, remoteAddress: nextIp(), ...(payload ? { payload } : {}) }); return { status: r.statusCode, body: r.json() }; };
const inner = () => step('task', { id: 'inner', title: 'Принять', who: { kind: 'user', userId: anna.id }, action: 'принимает', form: [] });
/** Все замечания к процессу, вместе с теми, что не мешают опубликовать. */
const notes = async (def: object): Promise<string> => checkDef({ ...emptyDef(), ...def } as ProcessDef, await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access)).issues.map((x) => x.text).join('\n');
const what = (o: Partial<FormField> = {}): FormField => ({ id: 'what', name: 'Услуга', type: 'link', linkBaseId: services.id, required: true, where: when(services.f['В каталоге'], 'eq', true), outside: { show: [] }, ...o });

test('Заявка записала строку без услуги: занято столько же, сколько видел клиент, и при переносе тоже', async () => {
  const v = await visits();
  const form = [what(), { id: 'who', name: 'Мастер', type: 'user' }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...rules(), same: `${v.id}.${v.f.Время}`, by: 'who', service: 'what' } }] as FormField[];
  const save = (more: object[] = []) => step('record', { id: 'save', baseId: v.id, op: 'create', set: [{ fieldId: v.f.Имя, value: { value: 'С сайта' } }, { fieldId: v.f.Мастер, value: { ref: 'data.who' } }, { fieldId: v.f.Время, value: { ref: 'data.at' } }, ...more] });
  const def = { start: { kind: 'link' as const }, title: 'Запись', teams: null, form, steps: [save(), inner()] };
  const link = await token(await publish(t, def));
  const send = (service: string, time: string) => http('POST', `/start/${link}`, { data: { what: [service], at: `${time}|${anna.id}` } });
  assert.equal((await send(S.paint, at(3, '09:00'))).status, 200);
  await t.settle();
  assert.deepEqual(await held(v.f.Время), ['09:00-12:00 180']);
  assert.equal((await send(S.cut, at(3, '10:00'))).body.error?.code, 'taken');
  const [row] = await t.sql<{ id: string }[]>`select id from rows where base_id = ${v.id}`;
  // Сотрудник переносит запись, не заметив, что услуги в строке нет.
  await ok(edit(row.id, { [v.f.Время]: at(3, '13:00') }));
  assert.deepEqual(await held(v.f.Время), ['13:00-16:00 180']);
  await ok(edit(row.id, { [v.f.Мастер]: boris.id }));
  assert.deepEqual(await held(v.f.Время), ['13:00-16:00 180']);
  // Услугу вписали: теперь длину называет строка. Убрали нарочно: обычная длина.
  await ok(edit(row.id, { [v.f.Услуга]: [S.cut] }));
  assert.deepEqual(await held(v.f.Время), ['13:00-13:30 30']);
  await ok(edit(row.id, { [v.f.Услуга]: null }));
  assert.deepEqual(await held(v.f.Время), ['13:00-14:00 60']);
  // Проверка перед публикацией говорит об этом заранее, но не мешает.
  const said = /«Время».*«Услуга»/;
  assert.match(await notes(def), said);
  assert.doesNotMatch(await notes({ ...def, steps: [save([{ fieldId: v.f.Услуга, value: { ref: 'data.what' } }]), inner()] }), said);
});

test('Одна запись держит одно место: два сразу не принимает ни строка, ни форма', async () => {
  const flats = await makeBase(t, { Имя: { type: 'text' } });
  const [a, b] = [await flats.add({ Имя: 'Студия' }), await flats.add({ Имя: 'Двушка' })];
  const stays = await makeBase(t, { Имя: { type: 'text' }, Квартира: { type: 'link', linkBaseId: flats.id }, Выезд: { type: 'date' } });
  const from = (await ok(t.admin.post(`/bases/${stays.id}/fields`, { name: 'Заезд', type: 'date', stay: { ...newStay(stays.f.Выезд), by: stays.f.Квартира } }))).id;
  const both = await t.admin.post(`/bases/${stays.id}/rows`, { data: { [stays.f.Квартира]: [a, b], [from]: day(10), [stays.f.Выезд]: day(14) } });
  assert.equal(both.status, 400);
  assert.match(both.body.error.message, /Квартира.*одно/);
  assert.ok(both.body.error.fields[stays.f.Квартира]);
  const stay = await ok(t.admin.post(`/bases/${stays.id}/rows`, { data: { [stays.f.Квартира]: [a], [from]: day(10), [stays.f.Выезд]: day(14) } }));
  assert.equal((await edit(stay.row.id, { [stays.f.Квартира]: [a, b] })).status, 400);
  // То же у записи на время к строке базы.
  const time = (await ok(t.admin.post(`/bases/${stays.id}/fields`, { name: 'Осмотр', type: 'datetime', slot: rules({ by: stays.f.Квартира }) }))).id;
  assert.equal((await t.admin.post(`/bases/${stays.id}/rows`, { data: { [stays.f.Квартира]: [a, b], [time]: at(20, '10:00') } })).status, 400);
  assert.equal((await t.admin.post(`/bases/${stays.id}/rows`, { data: { [stays.f.Имя]: 'Просто две', [stays.f.Квартира]: [a, b] } })).status, 200, 'пока ничего не занято, строк может быть несколько');
  // Форма: снаружи разрешить «несколько» у места нельзя.
  const form = (many: boolean): FormField[] => [
    { id: 'flat', name: 'Квартира', type: 'link', linkBaseId: flats.id, required: true, outside: { show: [], ...(many ? { many } : {}) } },
    { id: 'from', name: 'Заезд', type: 'date', required: true, stay: { ...newStay('until'), same: `${stays.id}.${from}`, by: 'flat' } }, { id: 'until', name: 'Выезд', type: 'date', required: true },
  ];
  const def = (many: boolean) => ({ start: { kind: 'link' as const }, title: 'Бронь', teams: null, form: form(many), steps: [inner()] });
  assert.match(await (await draft(t, def(true))).issues(), /«Квартира».*одно/);
  const link = await token(await publish(t, def(false)));
  assert.equal((await http('POST', `/start/${link}`, { data: { flat: [a, b], from: day(30), until: day(31) } })).status, 400);
  assert.equal((await http('POST', `/start/${link}`, { data: { flat: [b], from: day(30), until: day(31) } })).status, 200);
  // Процесс запускает сотрудник: у него то же правило.
  const own = await publish(t, { ...def(false), start: { kind: 'button' }, form: form(false).map(({ outside: _, ...f }) => f) });
  const refused = await t.admin.post(`/processes/${own}/start`, { data: { flat: [a, b], from: day(40), until: day(41) } });
  assert.match(refused.body.error?.message ?? '', /одно/);
  // Процесс прошлой версии сам пишет в строку два места ко времени: он не останавливается, занято, как и раньше, первое.
  const old = await publish(t, { start: { kind: 'button' }, title: 'Как раньше', teams: null, form: [], steps: [step('record', { id: 'save', baseId: stays.id, op: 'create', set: [{ fieldId: stays.f.Имя, value: { value: 'Из процесса' } }, { fieldId: stays.f.Квартира, value: { value: [a, b] } }, { fieldId: time, value: { value: at(21, '10:00') } }] }), inner()] });
  await ok(t.admin.post(`/processes/${old}/start`, { data: {} }));
  await t.settle();
  assert.deepEqual((await t.sql<{ spot: string }[]>`select spot from slot_bookings where row_field = ${time}`).map((x) => x.spot), [`row:${a}`]);
});

test('Правила поля поменяли: стоящие записи время не теряют, а о тех, кому не хватило места, сказано', async () => {
  const v = await visits({ service: undefined, serviceMinutes: undefined });
  await ok(v.add({ Имя: 'Стрижка', Мастер: anna.id, Услуга: [S.cut], Время: at(5, '10:00') }));
  await ok(v.add({ Имя: 'Окрашивание', Мастер: anna.id, Услуга: [S.paint], Время: at(5, '09:00') }));
  await ok(v.add({ Имя: 'Беседа', Мастер: anna.id, Время: at(5, '14:00') }));
  const set = (slot: Partial<SlotRules>) => ok(t.admin.patch(`/fields/${v.f.Время}`, { slot: { ...v.rule, ...slot } }));
  const by = { service: v.f.Услуга, serviceMinutes: services.f.Минуты };
  /** Меняется при каждой записи строки в базу данных. */
  const mark = async () => (await t.sql<{ x: string }[]>`select string_agg(xmin::text, ',' order by starts_at) as x from slot_bookings where row_field = ${v.f.Время}`)[0].x;
  const before = await mark();
  const saved = await set(by);
  assert.deepEqual(await held(v.f.Время), ['09:00-10:00 60', '10:00-10:30 30', '14:00-15:00 60']);
  assert.equal(saved.tight, 1, 'окрашивание на три часа не поместилось');
  assert.equal((await v.add({ Имя: 'Третий', Мастер: anna.id, Время: at(5, '09:00') })).body.error?.code, 'taken');
  // Срок отмены на занятость не влияет: её не пересчитывают, и о местах не говорят.
  const now = await mark();
  assert.notEqual(now, before);
  assert.equal((await set({ ...by, cancel: 12, notice: 5, ahead: 90, choose: false })).tight, undefined);
  assert.equal(await mark(), now);
  assert.deepEqual(await held(v.f.Время), ['09:00-10:00 60', '10:00-10:30 30', '14:00-15:00 60']);
  // Длиннее стал перерыв: соседние записи остаются на своих местах.
  assert.equal((await set({ ...by, gap: 30 })).tight, 1);
  assert.deepEqual(await held(v.f.Время), ['09:00-10:00 60', '10:00-11:00 30', '14:00-15:30 60']);
  // Поле целиком стало другим: очередь одна на всех, и первая запись на это время остаётся за собой.
  await ok(v.add({ Имя: 'У Бориса тогда же', Мастер: boris.id, Услуга: [S.cut], Время: at(5, '10:00') }));
  assert.equal((await ok(t.admin.patch(`/fields/${v.f.Время}`, { slot: { ...rules(by) } }))).tight, 2);
  assert.deepEqual(await held(v.f.Время), ['09:00-10:00 60', '10:00-10:30 30', '14:00-15:00 60']);
});

test('Правила поменял документ настройки: записи клиентов на месте, и о нехватке места сказано до применения', async () => {
  const v = await visits({ service: undefined, serviceMinutes: undefined });
  const link = await token(await publish(t, {
    start: { kind: 'link' }, title: 'Запись', teams: null, form: [what(), { id: 'who', name: 'Мастер', type: 'user' }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...rules(), same: `${v.id}.${v.f.Время}`, by: 'who' } }],
    steps: [step('record', { id: 'save', baseId: v.id, op: 'create', set: [{ fieldId: v.f.Имя, value: { value: 'С сайта' } }, { fieldId: v.f.Мастер, value: { ref: 'data.who' } }, { fieldId: v.f.Услуга, value: { ref: 'data.what' } }, { fieldId: v.f.Время, value: { ref: 'data.at' } }] }), inner()],
  }));
  assert.equal((await http('POST', `/start/${link}`, { data: { what: [S.paint], at: `${at(7, '09:00')}|${anna.id}` } })).status, 200);
  await t.settle();
  await ok(v.add({ Имя: 'Сосед', Мастер: anna.id, Услуга: [S.cut], Время: at(7, '10:00') }));
  const booked = () => t.sql<{ id: string; request_id: string | null }[]>`select id, request_id from slot_bookings where row_field = ${v.f.Время} order by starts_at`;
  const before = await booked();
  assert.ok(before[0].request_id);
  const { parts, ...head } = await ok(t.admin.post('/config/export', {}));
  const [{ name }] = await t.sql<{ name: string }[]>`select name from bases where id = ${v.id}`;
  const [key, base] = Object.entries<any>(parts.bases).find(([, b]) => b.name === name)!;
  const [when_, field] = Object.entries<any>(base.fields).find(([, f]) => f.name === 'Время')!;
  const keyOf = (fields: Record<string, any>, x: string) => Object.entries(fields).find(([, f]) => f.name === x)![0];
  const there = Object.values<any>(parts.bases).find((b) => Object.values<any>(b.fields).some((f) => f.name === 'В каталоге')).fields;
  const doc = { ...head, parts: { bases: { [key]: { ...base, fields: { ...base.fields, [when_]: { ...field, slot: { ...field.slot, service: keyOf(base.fields, 'Услуга'), serviceMinutes: keyOf(there, 'Минуты') } } } } } } };
  const plan = await ok(t.admin.post('/config/plan', { doc }));
  assert.deepEqual(plan.problems ?? [], []);
  assert.match(JSON.stringify(plan.warnings), /1 записи не хватает времени/);
  assert.deepEqual((await booked()).map((x) => ({ ...x })), before.map((x) => ({ ...x })), 'сравнение ничего не меняет');
  await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
  assert.deepEqual(await held(v.f.Время), ['09:00-10:00 60', '10:00-10:30 30']);
  assert.deepEqual((await booked()).map((x) => ({ ...x })), before.map((x) => ({ ...x })), 'клиент по-прежнему видит свою запись');
  // Правило убрали совсем: время больше никто не держит.
  await ok(t.admin.patch(`/fields/${v.f.Время}`, { slot: null }));
  assert.deepEqual(await held(v.f.Время), []);
});

test('Кого и что занял клиент, в строку не перенесли: строке достаётся то же самое, а не первое свободное', async () => {
  const v = await visits({ serviceWho: [services.f.Мастера] });
  const flats = await makeBase(t, { Имя: { type: 'text' } });
  await flats.add({ Имя: 'Первая' });
  const second = await flats.add({ Имя: 'Вторая' });
  const stays = await makeBase(t, { Имя: { type: 'text' }, Квартира: { type: 'link', linkBaseId: flats.id }, Выезд: { type: 'date' } });
  const from = (await ok(t.admin.post(`/bases/${stays.id}/fields`, { name: 'Заезд', type: 'date', stay: { ...newStay(stays.f.Выезд), by: stays.f.Квартира } }))).id;
  const link = await token(await publish(t, {
    start: { kind: 'link' }, title: 'Всё сразу', teams: null,
    form: [
      { id: 'flat', name: 'Квартира', type: 'link', linkBaseId: flats.id }, { id: 'from', name: 'Заезд', type: 'date', required: true, stay: { ...newStay('until'), same: `${stays.id}.${from}`, by: 'flat' } }, { id: 'until', name: 'Выезд', type: 'date', required: true },
      what(), { id: 'who', name: 'Мастер', type: 'user' }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...rules(), same: `${v.id}.${v.f.Время}`, by: 'who', service: 'what' } },
    ],
    steps: [
      step('record', { id: 'stay', baseId: stays.id, op: 'create', set: [{ fieldId: stays.f.Имя, value: { value: 'Гость' } }, { fieldId: from, value: { ref: 'data.from' } }, { fieldId: stays.f.Выезд, value: { ref: 'data.until' } }] }),
      step('record', { id: 'visit', baseId: v.id, op: 'create', set: [{ fieldId: v.f.Имя, value: { value: 'Гость' } }, { fieldId: v.f.Время, value: { ref: 'data.at' } }] }), inner(),
    ],
  }));
  assert.equal((await http('POST', `/start/${link}`, { data: { from: `${day(26)}|${second}`, until: day(29), what: [S.cut], at: `${at(26, '09:00')}|${boris.id}` } })).status, 200);
  await t.settle();
  const [stay] = await t.sql<{ data: any }[]>`select data from rows where base_id = ${stays.id}`;
  const [visit] = await t.sql<{ data: any }[]>`select data from rows where base_id = ${v.id}`;
  assert.deepEqual([stay.data[stays.f.Квартира], visit.data[v.f.Мастер]], [[second], boris.id]);
  assert.equal((await t.sql`select 1 from slot_bookings where starts_at >= ${day(26)} and starts_at < ${day(27)}`).length, 2, 'лишнего никто не держит');
});

test('Бронь правят обоими днями сразу: так пишет ячейка таблицы, а один день из двух понятно отвергается', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Выезд: { type: 'date' } });
  const from = (await ok(t.admin.post(`/bases/${b.id}/fields`, { name: 'Заезд', type: 'date', stay: newStay(b.f.Выезд) }))).id;
  const { row } = await ok(t.admin.post(`/bases/${b.id}/rows`, { data: { [b.f.Имя]: 'Гость' } }));
  assert.match((await edit(row.id, { [from]: day(30) })).body.error.message, /заполните «Выезд»/);
  await ok(edit(row.id, { [from]: day(30), [b.f.Выезд]: day(33) }));
  assert.match((await edit(row.id, { [from]: day(40) })).body.error.message, /позже.*оба дня вместе/);
  await ok(edit(row.id, { [from]: day(40), [b.f.Выезд]: day(43) }));
  await ok(edit(row.id, { [from]: null, [b.f.Выезд]: null }));
  assert.equal((await t.sql`select 1 from slot_bookings where row_id = ${row.id}`).length, 0);
});

test('Последний день брони теперь тоже занят: соседние брони остаются на своих днях, а клиент видит свои даты', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, До: { type: 'date' } });
  const from = (await ok(t.admin.post(`/bases/${b.id}/fields`, { name: 'С', type: 'date', stay: newStay(b.f.До) }))).id;
  const add = (x: number, y: number) => t.admin.post(`/bases/${b.id}/rows`, { data: { [b.f.Имя]: 'Гость', [from]: day(x), [b.f.До]: day(y) } });
  await ok(add(10, 14));
  await ok(add(14, 16));
  const { tight } = await ok(t.admin.patch(`/fields/${from}`, { stay: { ...newStay(b.f.До), turn: false } }));
  assert.equal(tight, 1);
  const list = await t.sql<{ a: string; z: string; ends: Date }[]>`select from_day::text as a, free_day::text as z, ends_at as ends from slot_bookings where row_field = ${from} order by starts_at`;
  assert.deepEqual(list.map((x) => [x.a, x.z, x.ends.toISOString().slice(0, 10)]), [[day(10), day(15), day(14)], [day(14), day(17), day(17)]]);
  assert.equal((await add(13, 13)).body.error?.code, 'taken');
  assert.equal((await add(17, 17)).status, 200);
  // Правки, от которых занятость не зависит, стоящие брони не трогают.
  assert.equal((await ok(t.admin.patch(`/fields/${from}`, { stay: { ...newStay(b.f.До), turn: false, min: 2, cancel: null } }))).tight, undefined);
});

test('Обычная дата стала временем для записи: каждый занимает хотя бы то, что до соседа', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Когда: { type: 'datetime' } });
  for (const [name, time] of [['Первая', '10:00'], ['Вторая', '10:30'], ['В ту же минуту', '10:00'], ['Свободная', '15:00']]) await b.add({ Имя: name, Когда: at(6, time) });
  const { tight } = await ok(t.admin.patch(`/fields/${b.f.Когда}`, { slot: rules() }));
  assert.equal(tight, 2);
  assert.deepEqual(await held(b.f.Когда), ['10:00-10:30 30', '10:30-11:30 60', '15:00-16:00 60']);
});

test('Клиент по ссылке и сотрудник пишут одновременно на одну услугу в разное время: проходят оба', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Мастер: { type: 'user' }, Услуга: { type: 'link', linkBaseId: services.id, where: when(services.f['В каталоге'], 'eq', true) } });
  const time = (await ok(t.admin.post(`/bases/${b.id}/fields`, { name: 'Время', type: 'datetime', slot: rules({ by: b.f.Мастер, service: b.f.Услуга, serviceMinutes: services.f.Минуты }) }))).id;
  const link = await token(await publish(t, { start: { kind: 'link' }, title: 'Запись', teams: null, steps: [inner()], form: [what(), { id: 'who', name: 'Мастер', type: 'user' }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...rules(), same: `${b.id}.${time}`, by: 'who', service: 'what' } }] }));
  const wrong: string[] = [];
  for (let i = 0; i < 24; i++) {
    const [a, z] = await Promise.all([
      http('POST', `/start/${link}`, { data: { what: [S.cut], at: `${at(1 + i, '09:00')}|${boris.id}` } }),
      t.admin.post(`/bases/${b.id}/rows`, { data: { [b.f.Имя]: 'По телефону', [b.f.Мастер]: boris.id, [b.f.Услуга]: [S.cut], [time]: at(1 + i, '12:00') } }),
    ]);
    if (a.status !== 200 || z.status !== 200) wrong.push(`${i}: ${a.body.error?.code} ${z.body.error?.code}`);
  }
  assert.deepEqual(wrong, []);
});

test('Смену сняли: клиента передают только тому, кто делает его услугу', async () => {
  await wipe(t);
  const work = day(27);
  const [mine] = await put(t.admin, body(anna.id, work, '09:00', '12:00'), body(boris.id, work, '09:00', '12:00'));
  const id = await publish(t, { start: { kind: 'link' }, title: 'Запись', teams: null, steps: [inner()], form: [what(), { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: rules({ when: 'shift', roles: [junior], service: 'what', serviceWho: [services.f.Мастера] }) }] });
  const link = await token(id);
  assert.equal((await http('POST', `/start/${link}`, { data: { what: [S.nails], at: `${work}T09:00:00.000Z` } })).status, 200);
  assert.equal((await http('POST', `/start/${link}`, { data: { what: [S.cut], at: `${work}T10:00:00.000Z` } })).status, 200);
  const spots = () => t.sql<{ spot: string; lost: boolean }[]>`select spot, lost_at is not null as lost from slot_bookings b join requests r on r.id = b.request_id where r.process_id = ${id} order by b.starts_at`;
  assert.equal((await spots())[0].spot, `user:${anna.id}`);
  await ok(t.admin.post('/shifts/edit', { remove: [mine] }));
  assert.equal((await ok(t.admin.post('/shifts/publish', { from: work, to: work }))).lost, 1, 'маникюр делает только Анна');
  const [nails, cut] = await spots();
  assert.deepEqual([nails.spot, nails.lost], [`user:${anna.id}`, true]);
  assert.deepEqual([cut.spot, cut.lost], [`user:${boris.id}`, false], 'стрижку делают все');
  // Кто делает услугу, спросили уже после записи: маникюр переходит к Анне, а стрижка остаётся у того, у кого была.
  const day9 = day(28);
  await put(t.admin, body(anna.id, day9, '09:00', '12:00'), body(boris.id, day9, '09:00', '12:00'));
  const base = await visits({ by: undefined, when: 'shift', serviceMinutes: undefined, service: undefined });
  for (const [name, service] of [['Раз', S.nails], ['Два', S.nails], ['Три', S.cut]]) await ok(base.add({ Имя: name, Услуга: [service], Время: `${day9}T${name === 'Три' ? '11' : name === 'Два' ? '10' : '09'}:00:00.000Z` }));
  const whose = async () => (await t.sql<{ spot: string }[]>`select spot from slot_bookings where row_field = ${base.f.Время} order by starts_at`).map((x) => x.spot);
  const was = await whose();
  assert.equal(new Set(was).size, 2, 'сначала записали к кому попало');
  await ok(t.admin.patch(`/fields/${base.f.Время}`, { slot: { ...base.rule, by: undefined, service: base.f.Услуга, serviceWho: [services.f.Мастера] } }));
  assert.deepEqual(await whose(), [`user:${anna.id}`, `user:${anna.id}`, was[2]]);
  // Минуты услуги этим записям не указ: длина у них своя.
  await ok(edit(S.nails, { [services.f.Минуты]: 90 }));
  await t.settle();
  assert.equal((await t.sql<{ minutes: number }[]>`select minutes from slot_bookings b join requests r on r.id = b.request_id where r.process_id = ${id} order by b.starts_at limit 1`)[0].minutes, 60);
  await ok(edit(S.nails, { [services.f.Минуты]: 60 }));
});

test('Личное поле нельзя выведать условием: с ответом посетителя его не сравнивают', async () => {
  const people = await makeBase(t, { Имя: { type: 'text' }, Доход: { type: 'number', personal: true }, Возраст: { type: 'number' }, Телефон: { type: 'phone', mask: 2 }, Город: { type: 'text' } });
  await people.add({ Имя: 'Человек', Доход: 73450, Возраст: 40, Телефон: '+12010000007', Город: 'слово' });
  const form = (field: string, op: string, value: unknown): FormField[] => [{ id: 'sum', name: 'Сумма', type: 'number' }, { id: 'tel', name: 'Телефон', type: 'phone' }, { id: 'who', name: 'Кто', type: 'link', linkBaseId: people.id, where: when(field, op, value), outside: { show: [] } }];
  const def = (f: FormField[]) => ({ start: { kind: 'link' as const }, title: 'Поиск', teams: null, form: f, steps: [inner()] });
  assert.match(await (await draft(t, def(form(people.f.Доход, 'gte', { ref: 'data.sum' })))).issues(), /«Доход»/);
  assert.match(await (await draft(t, def(form(people.f.Телефон, 'eq', { ref: 'data.tel' })))).issues(), /«Телефон»/);
  // Значение, которое вписал сам автор, посетитель не меняет: можно, но автора предупредят.
  assert.match(await notes(def(form(people.f.Доход, 'gte', 100))), /«Доход»/);
  // Поле стало личным уже после публикации: список закрывается сам.
  const link = await token(await publish(t, def(form(people.f.Возраст, 'gte', { ref: 'data.sum' }))));
  const pick = (sum: number) => http('POST', `/start/${link}/pick`, { field: 'who', data: { sum } });
  assert.equal((await pick(30)).body.rows.length, 1);
  assert.equal((await pick(50)).body.rows.length, 0);
  await ok(t.admin.patch(`/fields/${people.f.Возраст}`, { personal: true }));
  const [low, high] = [await pick(30), await pick(50)];
  assert.deepEqual(low.body, high.body, 'ответ больше не зависит от набранного');
  assert.deepEqual(low.body.rows, []);
  assert.ok(low.body.why);
  // Через личное поле выбранной строки другой список тоже не отбирают.
  const cities = await makeBase(t, { Имя: { type: 'text' } });
  const chain: FormField[] = [{ id: 'who', name: 'Кто', type: 'link', linkBaseId: people.id, outside: { show: [] } }, { id: 'city', name: 'Город', type: 'link', linkBaseId: cities.id, where: when(cities.f.Имя, 'eq', { ref: `data.who.${people.f.Город}` }), outside: { show: [] } }];
  const near = await draft(t, def(chain));
  await ok(t.admin.patch(`/fields/${people.f.Город}`, { personal: true }));
  assert.match(await near.issues(), /«Город»/);
});

test('Объединили две карточки места или услуги: занятость переходит к главной, а отмена её возвращает', async () => {
  const flats = await makeBase(t, { Имя: { type: 'text' } });
  const stays = await makeBase(t, { Имя: { type: 'text' }, Квартира: { type: 'link', linkBaseId: flats.id }, Выезд: { type: 'date' } });
  const from = (await ok(t.admin.post(`/bases/${stays.id}/fields`, { name: 'Заезд', type: 'date', stay: { ...newStay(stays.f.Выезд), by: stays.f.Квартира } }))).id;
  const add = (flat: string, a: number, b: number) => t.admin.post(`/bases/${stays.id}/rows`, { data: { [stays.f.Квартира]: [flat], [from]: day(a), [stays.f.Выезд]: day(b) } });
  const [x, y, z] = [await flats.add({ Имя: 'Студия' }), await flats.add({ Имя: 'Студия дубль' }), await flats.add({ Имя: 'Студия ещё' })];
  await ok(add(y, 10, 14));
  await ok(add(x, 14, 16));
  await ok(t.admin.post(`/rows/${x}/merge`, { other: y }));
  assert.equal((await add(x, 11, 13)).body.error?.code, 'taken');
  await ok(t.admin.post(`/rows/${y}/restore`));
  assert.equal((await add(x, 11, 13)).status, 200, 'отменили: главная снова свободна');
  assert.equal((await add(y, 12, 13)).body.error?.code, 'taken', 'а у второй её бронь на месте');
  // Обе заняты на одни дни: сначала человек решает, что с этим делать.
  await ok(add(z, 12, 15));
  const no = await t.admin.post(`/rows/${x}/merge`, { other: z });
  assert.equal(no.status, 409);
  assert.match(no.body.error.message, /одни и те же/);
  assert.equal((await t.sql`select 1 from rows where id = ${z} and deleted_at is null`).length, 1);

  const v = await visits();
  const [main, twin] = [await services.add({ Имя: 'Мойка', Минуты: 30 }), await services.add({ Имя: 'Мойка дубль', Минуты: 45 })];
  await ok(v.add({ Имя: 'Запись', Мастер: anna.id, Услуга: [twin], Время: at(12, '09:00') }));
  await ok(t.admin.post(`/rows/${main}/merge`, { other: twin }));
  await t.settle();
  assert.deepEqual(await held(v.f.Время), ['09:00-09:30 30']);
  await ok(edit(main, { [services.f.Минуты]: 120 }));
  await t.settle();
  assert.deepEqual(await held(v.f.Время), ['09:00-11:00 120']);
  await ok(t.admin.post(`/rows/${twin}/restore`));
  await t.settle();
  assert.deepEqual(await held(v.f.Время), ['09:00-09:45 45'], 'услуга снова своя, и минуты её');
});

test('Поле, по которому считает время форма процесса, просто так не удалить', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' }, Минуты: { type: 'number' }, Мастера: { type: 'user' } });
  const service = await base.add({ Имя: 'Долгая', Минуты: 180, Мастера: anna.id });
  const id = await publish(t, {
    start: { kind: 'link' }, title: 'Запись', teams: null, steps: [inner()],
    form: [{ id: 'what', name: 'Услуга', type: 'link', linkBaseId: base.id, required: true, outside: { show: [] } }, { id: 'who', name: 'Мастер', type: 'user' }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: rules({ by: 'who', roles: [junior], service: 'what', serviceMinutes: base.f.Минуты, serviceWho: [base.f.Мастера] }) }],
  });
  const { name } = await ok(t.admin.get(`/processes/${id}`));
  for (const f of ['Минуты', 'Мастера'] as const) {
    const r = await t.admin.del(`/fields/${base.f[f]}`);
    assert.equal(r.status, 400);
    assert.ok(r.body.error.message.includes(name), r.body.error.message);
  }
  assert.equal((await t.admin.post(`/fields/${base.f.Минуты}/convert`, { type: 'text', apply: true, lost: 0 })).status, 400);
  // Поле всё же пропало: форма останавливается, а не записывает на час и к кому попало.
  await t.sql`update fields set archived_at = now() where id = ${base.f.Минуты}`;
  const free = await http('GET', `/start/${await token(id)}/slots?field=at&service=${service}`);
  assert.equal(free.status, 400, JSON.stringify(free.body).slice(0, 200));
  assert.match(free.body.error.message, /минуты/);
});

test('Форма берёт правила из базы, а услуга или место в ней из другой: так не опубликовать', async () => {
  const v = await visits();
  const other = await makeBase(t, { Имя: { type: 'text' }, Минуты: { type: 'number' } });
  const form = (linkBaseId: string): FormField[] => [what({ linkBaseId, where: undefined }), { id: 'who', name: 'Мастер', type: 'user' }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...rules(), same: `${v.id}.${v.f.Время}`, by: 'who', service: 'what' } }];
  const def = (f: FormField[]) => ({ start: { kind: 'link' as const }, title: 'Запись', teams: null, form: f, steps: [inner()] });
  assert.match(await (await draft(t, def(form(other.id)))).issues(), /«Услуга».*баз/);
  // Правила без услуги были и в прошлых версиях. Форму запуска тогда не проверяли, поэтому такой процесс публикуется, а автору об этом говорят.
  const past = (o: Partial<SlotRules>): FormField[] => [{ id: 'who', name: 'Кабинет', type: 'link', linkBaseId: other.id }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...rules(), same: `${v.id}.${v.f.Время}`, ...o } }];
  for (const [o, text] of [[{ by: 'who' }, /«Кабинет».*не общая/], [{}, /«Мастер».*не общая/], [{ by: 'нет_такого' }, /больше нет/], [{ same: `${v.id}.нет_такого` }, /больше нет/]] as const) {
    const old = { ...def(past(o)), start: { kind: 'button' as const } };
    assert.equal(await (await draft(t, old)).issues(), '', JSON.stringify(o));
    assert.match(await notes(old), text);
  }
  assert.equal(await (await draft(t, def(form(services.id)))).issues(), '');
  const flats = await makeBase(t, { Имя: { type: 'text' } });
  const stays = await makeBase(t, { Имя: { type: 'text' }, Квартира: { type: 'link', linkBaseId: flats.id }, Выезд: { type: 'date' } });
  const from = (await ok(t.admin.post(`/bases/${stays.id}/fields`, { name: 'Заезд', type: 'date', stay: { ...newStay(stays.f.Выезд), by: stays.f.Квартира } }))).id;
  const stay = (linkBaseId: string): FormField[] => [{ id: 'flat', name: 'Квартира', type: 'link', linkBaseId, outside: { show: [] } }, { id: 'from', name: 'Заезд', type: 'date', required: true, stay: { ...newStay('until'), same: `${stays.id}.${from}`, by: 'flat' } }, { id: 'until', name: 'Выезд', type: 'date', required: true }];
  assert.match(await (await draft(t, def(stay(other.id)))).issues(), /«Квартира».*баз/);
  assert.equal(await (await draft(t, def(stay(flats.id)))).issues(), '');
});

test('Ноль минут это ноль, а сколько длится одна только «нулевая» услуга, решает обычная длительность', async () => {
  const v = await visits();
  const minutes = async (...list: string[]) => (await ok(t.admin.get(`/slots?${new URLSearchParams({ field: v.f.Время, who: anna.id, service: list.join() })}`))).minutes;
  assert.equal(await minutes(S.cut, S.off), 30);
  assert.equal(await minutes(S.off), 60);
  await ok(v.add({ Имя: 'Со скидкой', Мастер: anna.id, Услуга: [S.cut, S.off], Время: at(15, '09:00') }));
  assert.deepEqual(await held(v.f.Время), ['09:00-09:30 30']);
});

test('Причины понятны: услугу сейчас никто не делает, а строка мешает сама себе', async () => {
  const vera = await t.user({ roles: ['junior'], name: 'Вера' });
  const lashes = await services.add({ Имя: 'Ресницы', Минуты: 60, Мастера: vera.id });
  const v = await visits({ serviceWho: [services.f.Мастера] });
  await t.sql`update users set status = 'blocked' where id = ${vera.id}`;
  const why = async (...list: string[]) => (await ok(t.admin.get(`/slots?${new URLSearchParams({ field: v.f.Время, service: list.join() })}`))).why;
  assert.match(await why(lashes), /Сейчас эту услугу никто не делает/);
  assert.match(await why(lashes, S.nails), /сразу никто не делает/);

  const second = (await ok(t.admin.post(`/bases/${v.id}/fields`, { name: 'Второе время', type: 'datetime', slot: rules({ by: v.f.Мастер, roles: [junior] }) }))).id;
  const row = (a: string, b: string) => t.admin.post(`/bases/${v.id}/rows`, { data: { [v.f.Имя]: 'Два поля', [v.f.Мастер]: anna.id, [v.f.Время]: a, [second]: b } });
  const self = await row(at(16, '10:00'), at(16, '10:30'));
  assert.equal(self.status, 400);
  assert.match(self.body.error.message, /«Время».*«Второе время»|«Второе время».*«Время»/);
  assert.ok(self.body.error.fields[second]);
  const fine = await ok(row(at(16, '10:00'), at(16, '11:00')));
  const moved = await edit(fine.row.id, { [second]: at(16, '10:30') });
  assert.match(moved.body.error.message, /«Время»/, 'и при правке одного из них');
  await ok(edit(fine.row.id, { [v.f.Время]: at(16, '12:00'), [second]: at(16, '10:30') }));
});

