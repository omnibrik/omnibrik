// Бронь по дням: одно место не займут дважды, день выезда свободен для нового заезда, а своя отмена его освобождает.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import type { FormField } from '@crm/shared/process';
import { newPortalProcess } from '@crm/shared/portal';
import { newStay, type StayRules } from '@crm/shared/slots';
import { moveStays } from '../src/core/stays.ts';
import { loadWorkdays } from '../src/modules/engine/time.ts';
import { enter, fakeSender, forgetLimits, kit, makeBase, nextIp, ok, publish, step, testApp, type TestApp } from './portal-kit.ts';
import { agent, all } from './agent-kit.ts';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
let flats: Awaited<ReturnType<typeof makeBase>>;
let stays: string;
const F: Record<string, string> = {};
const P: Record<string, string> = {};
const day = (n: number) => addDays(ourToday(), n);

before(async () => {
  t = await testApp();
  fakeSender('email', 'email');
  k = await kit(t);
  flats = await makeBase(t, { Имя: { type: 'text' }, Сдаётся: { type: 'bool' }, Код: { type: 'text' } });
  P.a = await flats.add({ Имя: 'Студия', Сдаётся: true, Код: 'замок-1234' });
  P.b = await flats.add({ Имя: 'Двушка', Сдаётся: true });
  P.c = await flats.add({ Имя: 'На ремонте', Сдаётся: false });
  stays = (await ok(t.admin.post('/bases', { name: 'Проживание' }))).id;
  F.name = (await ok(t.admin.get(`/bases/${stays}`))).fields[0].id;
  const field = async (key: string, body: object) => { F[key] = (await ok(t.admin.post(`/bases/${stays}/fields`, body))).id; };
  await field('flat', { name: 'Квартира', type: 'link', linkBaseId: flats.id });
  await field('until', { name: 'Выезд', type: 'date' });
  await field('from', { name: 'Заезд', type: 'date', stay: { ...newStay(F.until), by: F.flat, where: { match: 'all', items: [{ id: 'w', field: flats.f.Сдаётся, op: 'eq', value: true }] }, max: 14 } });
});
beforeEach(() => forgetLimits());
after(() => t.close());

const row = (name: string, flat: string | null, from: string, until: string | null) => t.admin.post(`/bases/${stays}/rows`, { data: { [F.name]: name, [F.flat]: flat ? [flat] : null, [F.from]: from, [F.until]: until } });
const free = (q: Record<string, string>) => ok(t.admin.get(`/slots?${new URLSearchParams({ field: F.from, ...q })}`));
const http = async (method: 'GET' | 'POST', url: string, payload?: object) => { const r = await t.app.inject({ method, url: `/api${url}`, remoteAddress: nextIp(), ...(payload ? { payload } : {}) }); return { status: r.statusCode, body: r.json() }; };
const form = (o: Partial<StayRules> = {}, by: Partial<FormField> = {}): FormField[] => [
  { id: 'flat', name: 'Квартира', type: 'link', linkBaseId: flats.id, ...by }, { id: 'from', name: 'Заезд', type: 'date', required: true, stay: { ...newStay('until'), same: `${stays}.${F.from}`, by: 'flat', ...o } }, { id: 'until', name: 'Выезд', type: 'date', required: true },
];
const inner = () => step('task', { id: 'inner', title: 'Встретить', who: { kind: 'user', userId: k.master.id }, action: 'встречает', form: [] });

test('Дни одного места не пересекаются. В день выезда заезжает следующий, другое место свободно', async () => {
  const one = await ok(row('Первые', P.a, day(3), day(6)));
  for (const [from, until] of [[3, 6], [4, 5], [2, 4], [5, 9], [1, 12]]) assert.equal((await row('Мешают', P.a, day(from), day(until))).body.error?.code, 'taken', `${from}..${until}`);
  assert.equal((await row('До', P.a, day(1), day(3))).status, 200);
  assert.equal((await row('После', P.a, day(6), day(8))).status, 200);
  assert.equal((await row('Рядом', P.b, day(3), day(6))).status, 200);
  // Свободные дни: занятых в списке нет, а у свободного сказано, до какого дня можно остаться.
  const days = (await free({ who: P.a })).days;
  const of = (n: number) => days.find((d: any) => d.date === day(n));
  for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.equal(of(n), undefined, String(n));
  assert.equal(of(0).until, day(1));
  assert.ok(of(8).until > day(30));
  // Свою бронь при переносе видно как свободную, перенос освобождает прежние дни, удаление тоже.
  assert.ok((await free({ who: P.a, row: one.row.id })).days.some((d: any) => d.date === day(4)));
  await ok(t.admin.patch(`/rows/${one.row.id}`, { data: { [F.from]: day(8), [F.until]: day(10) }, version: 1 }));
  assert.equal((await row('На прежние дни', P.a, day(3), day(6))).status, 200);
  assert.equal((await t.admin.patch(`/rows/${one.row.id}`, { data: { [F.from]: day(5) }, version: 2 })).body.error?.code, 'taken');
  await ok(t.admin.del(`/rows/${one.row.id}`));
  assert.equal((await row('После удаления', P.a, day(8), day(10))).status, 200);
  assert.equal((await t.admin.post(`/rows/${one.row.id}/restore`)).status, 400, 'дни удалённой брони уже заняты');
});

test('Двадцать броней одновременно на пересекающиеся дни: принята одна', async () => {
  const list = await Promise.all(Array.from({ length: 20 }, (_, i) => row(`Гости ${i}`, P.a, day(40 + (i % 3)), day(43 + (i % 4)))));
  assert.equal(list.filter((r) => r.status === 200).length, 1);
  assert.ok(list.filter((r) => r.status !== 200).every((r) => r.body.error.code === 'taken'));
});

test('Негодные даты отвечают понятно, а прошлое записывают для истории', async () => {
  assert.match((await row('Без выезда', P.b, day(20), null)).body.error.message, /до какого дня/);
  assert.match((await row('Наоборот', P.b, day(20), day(18))).body.error.message, /позже/);
  assert.match((await row('В тот же день', P.b, day(20), day(20))).body.error.message, /позже/);
  assert.match((await row('Опечатка', P.b, day(20), '9026-01-01')).body.error.message, /год/);
  assert.equal((await row('Давно', P.b, day(-20), day(-10))).status, 200);
  assert.equal((await row('Тоже давно', P.b, day(-19), day(-11))).status, 200, 'прошедшее место не держит');
  // Идёт сейчас: началась вчера, место занято до выезда.
  assert.equal((await row('Живут', P.b, day(-1), day(2))).status, 200);
  assert.equal((await row('Поверх', P.b, day(1), day(2))).body.error?.code, 'taken');
});

test('Последний день тоже занят, если так настроили: вещь напрокат, бронь на один день', async () => {
  const things = await makeBase(t, { Имя: { type: 'text' }, До: { type: 'date' } });
  const from = (await ok(t.admin.post(`/bases/${things.id}/fields`, { name: 'С', type: 'date', stay: { ...newStay(things.f.До), turn: false } }))).id;
  const add = (a: number, b: number) => t.admin.post(`/bases/${things.id}/rows`, { data: { [things.f.Имя]: 'x', [from]: day(a), [things.f.До]: day(b) } });
  assert.equal((await add(5, 5)).status, 200, 'на один день');
  assert.equal((await add(5, 6)).body.error?.code, 'taken');
  assert.equal((await add(6, 8)).status, 200);
  assert.equal((await add(8, 9)).body.error?.code, 'taken');
  assert.equal((await free({ field: from })).days.find((d: any) => d.date === day(4)).until, day(4));
  // Правило поменяли: занятость посчиталась заново, и выезд освободился.
  await ok(t.admin.patch(`/fields/${from}`, { stay: { ...newStay(things.f.До), turn: true } }));
  assert.equal((await add(8, 9)).status, 200);
});

test('По ссылке видно места и свободные дни, занять чужие дни и подставить чужое место нельзя', async () => {
  const id = await publish(t, { start: { kind: 'link' }, title: 'Бронь', teams: null, form: form(), steps: [inner()] });
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
  const page = (await http('GET', `/start/${token}`)).body;
  assert.deepEqual(page.form.map((f: any) => f.id), ['from', 'until']);
  assert.ok(!JSON.stringify(page).includes(flats.id) && !JSON.stringify(page).includes(stays), 'правила и базы остались внутри');
  const times = (await http('GET', `/start/${token}/slots?field=from&from=${day(60)}`)).body;
  assert.deepEqual(times.spots, [{ id: P.a, name: 'Студия' }, { id: P.b, name: 'Двушка' }], 'место на ремонте не предлагается');
  assert.deepEqual(times.stay, { turn: true, min: 1, max: 14 });
  assert.equal(times.days[0].until, day(74), 'не дольше самой длинной');
  const send = (from: string, until: string) => http('POST', `/start/${token}`, { data: { from, until } });
  assert.equal((await send(`${day(60)}|${P.c}`, day(62))).status, 400, 'место на ремонте');
  assert.equal((await send(`${day(60)}|${P.a}`, day(80))).status, 400, 'слишком долго');
  assert.equal((await send(`${day(-1)}|${P.a}`, day(2))).status, 400, 'в прошлом');
  assert.equal((await send(`${day(60)}|${P.a}`, day(63))).status, 200);
  assert.equal((await send(`${day(62)}|${P.a}`, day(64))).body.error.code, 'taken');
  assert.equal((await row('Свои на те же дни', P.a, day(61), day(62))).body.error?.code, 'taken', 'форма и база держат одно и то же');
  assert.equal((await send(`${day(63)}|${P.a}`, day(65))).status, 200, 'в день выезда');
  // Место не выбрали: досталось свободное.
  assert.equal((await send(day(60), day(63))).status, 200);
  const got = await t.sql<{ data: any }[]>`select data from requests where process_id = ${id} order by created_at`;
  assert.deepEqual(got.map((r) => [r.data.from, r.data.until, r.data.flat]), [[day(60), day(63), [P.a]], [day(63), day(65), [P.a]], [day(60), day(63), [P.b]]]);
  assert.equal((await send(day(61), day(62))).body.error.code, 'taken');
  const rush = await Promise.all(Array.from({ length: 12 }, (_, i) => send(`${day(200 + (i % 4))}|${P.a}`, day(204 + (i % 3)))));
  assert.equal(rush.filter((r) => r.status === 200).length, 1, 'двенадцать человек сразу на пересекающиеся дни');
  assert.equal((await http('GET', `/start/${token}/slots?field=from&from=${day(60)}&who=${P.a}`)).body.days[0].date, day(65));
  // Отменённая заявка дни отпускает.
  const [first] = await t.sql<{ id: string }[]>`select id from requests where process_id = ${id} order by created_at limit 1`;
  await ok(t.admin.post(`/requests/${first.id}/cancel`, { comment: 'Не приедут' }));
  assert.equal((await send(`${day(60)}|${P.a}`, day(62))).status, 200);
});

test('Место открыто отдельным полем: выбирают из списка с описанием, а дни показываются только его', async () => {
  const id = await publish(t, {
    start: { kind: 'link' }, title: 'Бронь', teams: null, steps: [inner()],
    form: form({}, { required: true, where: { match: 'all', items: [{ id: 'w', field: flats.f.Сдаётся, op: 'eq', value: true }] }, outside: { show: [flats.f.Имя] } }),
  });
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
  const page = (await http('GET', `/start/${token}`)).body;
  assert.deepEqual(page.form.map((f: any) => [f.id, f.stay?.by]), [['flat', undefined], ['from', 'flat'], ['until', undefined]]);
  await ok(row('Заняли', P.b, day(90), day(95)));
  const at = async (who: string) => (await http('GET', `/start/${token}/slots?field=from&from=${day(90)}&who=${who}`)).body.days[0]?.date;
  assert.equal(await at(P.b), day(95));
  assert.equal(await at(P.a), day(90));
  assert.equal(await at(P.c), undefined, 'по месту, которого в списке нет, ничего не узнать');
  const send = (flat: string, a: number, b: number) => http('POST', `/start/${token}`, { data: { flat: [flat], from: day(a), until: day(b) } });
  assert.equal((await send(P.c, 90, 92)).status, 400);
  assert.equal((await send(P.b, 91, 92)).body.error.code, 'taken');
  assert.equal((await send(P.a, 90, 92)).status, 200);
});

test('В кабинете бронь видна днями, отмена освобождает их, а поздно отменить нельзя', async () => {
  const id = await publish(t, {
    start: { kind: 'button' }, title: 'Бронь из кабинета', teams: null, form: [...form(), { id: 'client', name: 'Клиент', type: 'link', linkBaseId: k.base.id }],
    steps: [step('record', { id: 'save', baseId: stays, op: 'create', set: [{ fieldId: F.name, value: { value: 'Из кабинета' } }, { fieldId: F.flat, value: { ref: 'data.flat' } }, { fieldId: F.from, value: { ref: 'data.from' } }, { fieldId: F.until, value: { ref: 'data.until' } }] }), inner()],
  });
  await k.save({ processes: [{ ...newPortalProcess(id), name: 'Забронировать', by: 'client', start: true, cancel: true, fields: [{ id: 'from', name: '', show: 'same' }, { id: 'until', name: '', show: 'same' }] }] });
  await k.invite(k.anna);
  const anna = await enter(t, 'anna@example.com');
  await ok(anna.post(`/portal/processes/${id}`, { data: { from: `${day(100)}|${P.a}`, until: day(103) } }));
  await t.settle();
  assert.equal((await row('Поверх', P.a, day(101), day(102))).body.error?.code, 'taken');
  const [b] = await ok(anna.get('/portal/bookings'));
  assert.deepEqual([b.days, b.who, b.cancel], [{ from: day(100), until: day(103) }, 'Студия', true]);
  // Сотрудник перенёс бронь: клиент видит новые дни.
  const [made] = await t.sql<{ id: string; version: number }[]>`select id, version from rows where base_id = ${stays} and data ->> ${F.name} = 'Из кабинета'`;
  await ok(t.admin.patch(`/rows/${made.id}`, { data: { [F.from]: day(101), [F.until]: day(105) }, version: made.version }));
  const seen = await ok(anna.get(`/portal/requests/${b.requestId}`));
  assert.deepEqual(seen.bookings[0].days, { from: day(101), until: day(105) });
  assert.deepEqual(seen.fields.map((v: any) => v.text), [day(101), day(105)]);
  assert.equal((await anna.post(`/portal/bookings/${b.id}/cancel`, {})).status, 404, 'после переноса это уже другая запись');
  await ok(anna.post(`/portal/bookings/${seen.bookings[0].id}/cancel`, {}));
  assert.equal((await row('Освободилось', P.a, day(101), day(105))).status, 200);
  await ok(anna.post(`/portal/processes/${id}`, { data: { from: `${day(0)}|${P.a}`, until: day(1) } }));
  const [late] = await ok(anna.get('/portal/bookings'));
  assert.equal(late.cancel, false);
  assert.equal((await anna.post(`/portal/bookings/${late.id}/cancel`, {})).status, 400);
});

test('Правила: соседнее поле нужно, удалить его нельзя, документ настройки возвращает то же самое, старая дата остаётся датой', async () => {
  assert.match((await t.admin.del(`/fields/${F.until}`)).body.error.message, /заканчивается бронь/);
  assert.match((await t.admin.del(`/fields/${F.flat}`)).body.error.message, /записывает/);
  assert.equal((await t.admin.post(`/fields/${F.until}/convert`, { type: 'text', apply: true, lost: 0 })).status, 400, 'и сменить ему тип нельзя');
  const set = (stay: object | null) => t.admin.patch(`/fields/${F.until}`, { stay });
  for (const stay of [{ ...newStay(F.until) }, { ...newStay(F.name) }, { ...newStay('net') }, { ...newStay(F.from) }, { ...newStay(F.from), min: 5, max: 2 }]) assert.equal((await set(stay)).status, 400, JSON.stringify(stay));
  const read = async () => ok(t.admin.post('/config/export', {}));
  const { parts, ...head } = await read();
  const [key, base] = Object.entries<any>(parts.bases).find(([, b]) => b.name === 'Проживание')!;
  const [at, field] = Object.entries<any>(base.fields).find(([, f]) => f.name === 'Заезд')!;
  assert.equal(base.fields[field.stay.until].name, 'Выезд');
  assert.equal(base.fields[field.stay.by].name, 'Квартира');
  assert.equal(Object.values<any>(base.fields).find((f) => f.name === 'Выезд').stay, undefined);
  const save = async (stay: object | null) => {
    const doc = { ...head, parts: { bases: { [key]: { ...base, fields: { ...base.fields, [at]: { ...field, stay } } } } } };
    const plan = await ok(t.admin.post('/config/plan', { doc }));
    assert.deepEqual(plan.problems ?? [], []);
    await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
    return (await read()).parts.bases[key].fields[at].stay;
  };
  assert.equal(await save(null), undefined);
  assert.equal((await t.sql`select 1 from slot_bookings where row_field = ${F.from} and ends_at > now()`).length, 0, 'обычная дата ничего не держит');
  assert.equal((await row('Теперь можно', P.a, day(41), day(42))).status, 200);
  assert.deepEqual(await save(field.stay), field.stay);
  assert.equal((await row('Снова нельзя', P.a, day(41), day(42))).body.error?.code, 'taken');
});

test('В календаре телефона бронь стоит на всех занятых днях, и та, что уже идёт, из него не пропадает', async () => {
  const view = (await ok(t.admin.post(`/bases/${stays}/views`, { name: 'Дни', type: 'calendar', shared: true, config: { dateField: F.from } }))).id;
  await ok(row('Длинная бронь', P.b, day(300), day(305)));
  await t.sql`insert into rows (base_id, no, data) values (${stays}, 9001, ${t.sql.json({ [F.name]: 'Живут давно', [F.flat]: [P.c], [F.from]: day(-200), [F.until]: day(20) })})`;
  const { url } = await ok(t.admin.post('/calendar/link', { tasks: false, views: [view] }));
  const ics = (await t.app.inject({ url: new URL(url).pathname })).body.replace(/\r\n /g, '');
  const event = (title: string) => ics.split('BEGIN:VEVENT').find((x) => x.includes(`SUMMARY:${title}`)) ?? '';
  const flat = (d: string) => d.replaceAll('-', '');
  assert.match(event('Длинная бронь'), new RegExp(`DTSTART;VALUE=DATE:${flat(day(300))}[^]*DTEND;VALUE=DATE:${flat(day(305))}`), 'день выезда уже свободен');
  assert.match(event('Живут давно'), new RegExp(`DTEND;VALUE=DATE:${flat(day(20))}`));
});

test('Сменили часовой пояс: дни брони прежние', async () => {
  // Только брони, которым до конца больше суток: сегодняшняя в Окленде к вечеру уже закончилась.
  const before = await t.sql<{ d: string; f: string }[]>`select from_day::text as d, free_day::text as f from slot_bookings where from_day is not null and free_day > ${day(2)} order by spot, from_day`;
  await t.sql.begin(async (tx) => moveStays(tx, { ...(await loadWorkdays(tx)), timezone: 'Pacific/Auckland' }));
  const now = await t.sql<{ d: string; f: string; h: string }[]>`select from_day::text as d, free_day::text as f, to_char(starts_at at time zone 'Pacific/Auckland', 'HH24:MI') as h from slot_bookings where from_day is not null and free_day > ${day(2)} order by spot, from_day`;
  assert.deepEqual(now.map(({ d, f }) => ({ d, f })), before.map((x) => ({ ...x })));
  assert.deepEqual([...new Set(now.map((x) => x.h))], ['00:00']);
  await t.sql.begin(async (tx) => moveStays(tx, await loadWorkdays(tx)));
});

test('ИИ-агент видит свободные дни и собирает форму с бронью и каталогом, называя поля словами', async () => {
  const a = await agent(t, t.admin, { scopes: all('write', 'config', 'bases', 'processes') });
  const [{ name: lead }] = await t.sql<{ name: string }[]>`select name from roles where key = 'lead'`;
  const [{ name: homes }] = await t.sql<{ name: string }[]>`select name from bases where id = ${flats.id}`;
  const [{ name: kindOf }] = await t.sql<{ name: string }[]>`select name from process_kinds order by position limit 1`;
  const days = await a.ok('read', { operation: 'slots.free', input: { base: 'Проживание', field: 'Заезд', who: P.b, from: day(120) } });
  assert.match(JSON.stringify(days), new RegExp(`"date":"${day(120)}","until":"${day(300)}"`), 'дальше стоит бронь с трёхсотого дня');
  await a.ok('create_process', {
    name: 'Бронь от агента', kind: kindOf, def: { start: 'link', steps: [{ kind: 'task', id: 'meet', who: lead, action: 'встречает' }], form: [
      { name: 'Где жить', type: 'link', base: homes, where: [{ field: 'Сдаётся', op: 'eq', value: true }], outside: { show: ['Имя'] } },
      { name: 'Приезд', type: 'date', required: true, stay: { same: 'Проживание.Заезд', until: 'Отъезд', by: 'Где жить' } }, { name: 'Отъезд', type: 'date', required: true },
    ] },
  });
  const [{ draft }] = await t.sql<{ draft: any }[]>`select draft from processes where name = 'Бронь от агента'`;
  const [flat, from, until] = draft.form;
  assert.deepEqual(flat.outside, { show: [flats.f.Имя] });
  assert.deepEqual([from.stay.same, from.stay.until, from.stay.by], [`${stays}.${F.from}`, until.id, flat.id]);
  await a.fails('create_process', { name: 'С опечаткой', kind: kindOf, def: { start: 'link', steps: [], form: [{ name: 'Где', type: 'link', base: homes, outside: { show: ['Нет такого'], показать: 1 } }] } }, /outside/);
  assert.match(await a.ok('get_guide', { topic: 'waits' }), /stay/);
});
