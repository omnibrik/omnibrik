// Запись на услугу: длительность и исполнителя называет сама услуга. Записи разной длины не пересекаются, даже когда их делают сразу несколько человек.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { newSlot, type SlotRules } from '@crm/shared/slots';
import { forgetLimits, makeBase, nextIp, ok, publish, step, testApp, type TestApp } from './portal-kit.ts';
import { agent, all as all_ } from './agent-kit.ts';
import { NOBODY } from './guard-kit.ts';
import type { Client } from './helpers.ts';

let t: TestApp;
let one: Client;
let two: Client;
let services: Awaited<ReturnType<typeof makeBase>>;
let visits: string;
const F: Record<string, string> = {};
const S: Record<string, string> = {};
const all = [1, 2, 3, 4, 5, 6, 7];
const daily = (o: Partial<SlotRules> = {}): SlotRules => ({ ...newSlot(), hours: [{ days: all, from: '09:00', to: '12:00' }], holidays: false, notice: 0, step: 30, ...o });
const day = (n: number) => addDays(ourToday(), n);

before(async () => {
  t = await testApp();
  one = await t.user({ roles: ['lead'], name: 'Мастер Один' });
  two = await t.user({ roles: ['lead'], name: 'Мастер Два' });
  services = await makeBase(t, { Имя: { type: 'text' }, Минуты: { type: 'number' }, Мастера: { type: 'user' }, Цена: { type: 'money' } });
  const add = async (key: string, data: object) => { S[key] = await services.add(data as never); };
  await add('cut', { Имя: 'Стрижка', Минуты: 30 });
  await add('paint', { Имя: 'Окрашивание', Минуты: 120, Мастера: two.id });
  await add('talk', { Имя: 'Беседа' });
  await add('odd', { Имя: 'Странная', Минуты: -5 });
  const made = await ok(t.admin.post('/bases', { name: 'Визиты' }));
  visits = made.id;
  F.name = (await ok(t.admin.get(`/bases/${visits}`))).fields[0].id;
  const field = async (key: string, body: object) => { F[key] = (await ok(t.admin.post(`/bases/${visits}/fields`, body))).id; };
  await field('who', { name: 'Мастер', type: 'user' });
  await field('what', { name: 'Услуга', type: 'link', linkBaseId: services.id });
  await field('at', { name: 'Время', type: 'datetime', slot: daily({ by: F.who, roles: [await t.id('roles', 'lead')], service: F.what, serviceMinutes: services.f.Минуты, serviceWho: [services.f.Мастера] }) });
});
beforeEach(() => forgetLimits());
after(() => t.close());

const row = (name: string, who: string | null, at: string, what: string[] = []) => t.admin.post(`/bases/${visits}/rows`, { data: { [F.name]: name, [F.who]: who, [F.at]: at, [F.what]: what } });
const free = (q: Record<string, string>) => ok(t.admin.get(`/slots?${new URLSearchParams({ field: F.at, ...q })}`));
const clock = (times: string[], zone: string) => times.map((x) => new Date(x).toLocaleTimeString('ru', { timeZone: zone, hour: '2-digit', minute: '2-digit' }));
const booked = async (id: string) => (await t.sql<{ minutes: number; long: number }[]>`select minutes, extract(epoch from ends_at - starts_at)::int / 60 as long from slot_bookings where row_id = ${id}`)[0];

test('Свободное время считается по длительности выбранной услуги, а без неё по обычной', async () => {
  const usual = await free({ who: one.id, from: day(2) });
  assert.equal(usual.minutes, 60);
  assert.deepEqual(clock(usual.days[0].times, usual.timezone), ['09:00', '09:30', '10:00', '10:30', '11:00']);
  const cut = await free({ who: one.id, from: day(2), service: S.cut });
  assert.equal(cut.minutes, 30);
  assert.equal(cut.days[0].times.length, 6);
  const paint = await free({ who: two.id, from: day(2), service: S.paint });
  assert.deepEqual(clock(paint.days[0].times, paint.timezone), ['09:00', '09:30', '10:00']);
  // Пустое и негодное число: обычная длительность. Несколько услуг складываются.
  assert.equal((await free({ service: S.talk })).minutes, 60);
  assert.equal((await free({ service: S.odd })).minutes, 60);
  assert.equal((await free({ service: `${S.cut},${S.talk}` })).minutes, 90);
  const long = await free({ service: [S.paint, ...Array(3).fill(S.cut)].join(','), who: two.id });
  assert.equal(long.minutes, 150, 'одна и та же услуга дважды не считается');
  // Мусор вместо услуг ничего не ломает.
  assert.equal((await free({ service: 'что-то,не-id' })).minutes, 60);
});

test('Записи разной длины не пересекаются, перерыв и перенос считаются по своей длине', async () => {
  const [{ times }] = (await free({ who: two.id, from: day(3), service: S.paint })).days;
  const paint = await ok(row('Окрашивание', two.id, times[1], [S.paint]));
  assert.deepEqual({ ...(await booked(paint.row.id)) }, { minutes: 120, long: 120 });
  const at = (m: number) => new Date(Date.parse(times[1]) + m * 60_000).toISOString();
  // С 09:30 до 11:30 занято: ни начать внутри, ни закончить внутри нельзя.
  for (const m of [0, 30, 90, -30]) assert.equal((await row('Мешает', two.id, at(m), m === -30 ? [] : [S.cut])).body.error?.code, 'taken', String(m));
  assert.equal((await row('До', two.id, at(-30), [S.cut])).status, 200);
  assert.equal((await row('После', two.id, at(120), [S.cut])).status, 200);
  assert.equal((await free({ who: two.id, from: day(3), service: S.cut })).days[0].date, day(4), 'в этот день места не осталось');
  // Услугу в записи сменили на короткую: освободилось то, что было лишним.
  await ok(t.admin.patch(`/rows/${paint.row.id}`, { data: { [F.what]: [S.cut] }, version: 1 }));
  assert.equal((await booked(paint.row.id)).minutes, 30);
  assert.equal((await row('Влезло', two.id, at(30), [S.cut])).status, 200);
  const back = await t.admin.patch(`/rows/${paint.row.id}`, { data: { [F.what]: [S.paint] }, version: 2 });
  assert.equal(back.body.error?.code, 'taken', 'обратно на длинную места уже нет');
  assert.match(back.body.error.message, /120 минут/);
});

test('Двое одновременно на пересекающееся время разной длины: записан один', async () => {
  for (let round = 0; round < 6; round++) {
    const from = day(5 + round);
    const start = Date.parse((await free({ who: two.id, from, service: S.paint })).days[0].times[0]);
    const at = (m: number) => new Date(start + m * 60_000).toISOString();
    const list = await Promise.all([row('Длинная', two.id, at(0), [S.paint]), row('Короткая', two.id, at(30), [S.cut]), row('Обычная', two.id, at(60)), row('Ещё длинная', two.id, at(60), [S.paint])]);
    const done = await t.sql<{ a: Date; b: Date }[]>`select starts_at as a, ends_at as b from slot_bookings where spot = ${`user:${two.id}`} and starts_at >= ${at(0)} and starts_at < ${at(180)} order by starts_at`;
    for (const [i, x] of done.entries()) if (i) assert.ok(x.a >= done[i - 1].b, 'пересеклись');
    assert.equal(list.filter((r) => r.status === 200).length, done.length);
    assert.ok(done.length >= 1 && done.length < 4);
    assert.ok(list.filter((r) => r.status !== 200).every((r) => r.body.error.code === 'taken'));
  }
  // Даже мимо проверок кода пересечение в базу не ляжет.
  const [b] = await t.sql`select spot, starts_at, ends_at from slot_bookings where firm limit 1`;
  await assert.rejects(t.sql`insert into slot_bookings ${t.sql({ spot: b.spot, starts_at: new Date(b.starts_at.getTime() + 60_000), ends_at: new Date(b.ends_at.getTime() + 60_000), minutes: 30, firm: true } as never)}`, /slot_bookings_apart/);
});

test('Минуты услуги поправили: будущие записи меняют длину, а занятое место соседа не трогают', async () => {
  const from = day(14);
  const wash = await services.add({ Имя: 'Мойка', Минуты: 30 } as never);
  const start = Date.parse((await free({ who: one.id, from, service: wash })).days[0].times[0]);
  const at = (m: number) => new Date(start + m * 60_000).toISOString();
  const [a, b] = [await ok(row('Первая', one.id, at(0), [wash])), await ok(row('Вторая', one.id, at(90), [wash]))];
  const near = await ok(row('Сосед', one.id, at(120), [S.cut]));
  await ok(t.admin.patch(`/rows/${wash}`, { data: { [services.f.Минуты]: 60 }, version: 1 }));
  await t.settle();
  assert.equal((await booked(a.row.id)).minutes, 60);
  assert.equal((await booked(b.row.id)).minutes, 30, 'рядом сосед: запись осталась прежней длины');
  assert.equal((await booked(near.row.id)).minutes, 30);
  assert.equal((await row('Поверх', one.id, at(30), [S.cut])).body.error?.code, 'taken');
  await ok(t.admin.patch(`/rows/${wash}`, { data: { [services.f.Минуты]: 30 }, version: 2 }));
  await t.settle();
  assert.equal((await booked(a.row.id)).minutes, 30);
  assert.equal((await row('Теперь можно', one.id, at(30), [S.cut])).status, 200);
});

test('Предлагаются только те, кто делает услугу. У кого исполнитель не указан, подходят все', async () => {
  const from = day(20);
  const [{ times }] = (await free({ from, service: S.paint })).days;
  const no = await row('Не умеет', one.id, times[0], [S.paint]);
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /Это делают: Мастер Два/);
  assert.ok((await free({ from, who: one.id, service: S.paint })).why);
  assert.equal((await row('Умеет', two.id, times[0], [S.paint])).status, 200);
  // Кто умеет, занят: значит, времени нет, хотя другой мастер свободен.
  const left = (await free({ from, service: S.paint })).days[0];
  assert.ok(left.date > from || !left.times.includes(times[0]));
  assert.equal((await row('Стрижку делают оба', one.id, times[0], [S.cut])).status, 200);
  // Не выбрали к кому: запись достаётся тому, кто делает.
  const next = (await free({ from: day(21), service: S.paint })).days[0].times[0];
  const made = await ok(row('Любой', null, next, [S.paint]));
  assert.equal(made.row.data[F.who], two.id);
});

test('Старые настройки без услуги работают как раньше, а негодные правила сервер не принимает', async () => {
  const plain = await ok(t.admin.post(`/bases/${visits}/fields`, { name: 'Простое время', type: 'datetime', slot: { minutes: 45, gap: 15, hours: [{ days: all, from: '09:00', to: '12:00' }], holidays: false } }));
  assert.equal(plain.slot.service, undefined);
  const times = (await free({ field: plain.id, from: day(2) })).days[0].times;
  assert.equal(times.length, 3, 'шаг прежний: запись и перерыв');
  const set = (slot: object) => t.admin.patch(`/fields/${plain.id}`, { slot: { ...plain.slot, ...slot } });
  for (const [slot, why] of [
    [{ service: F.who, serviceMinutes: services.f.Минуты }, /услугу/], [{ service: F.what, serviceMinutes: services.f.Имя }, /минуты/], [{ service: F.what, serviceMinutes: 'нет_такого' }, /минуты/],
    [{ service: F.what, serviceWho: [services.f.Мастера] }, /к кому запись/], [{ service: F.what, by: F.who, serviceWho: [services.f.Цена] }, /кто её делает/], [{ step: 1 }, /./],
  ] as const) {
    const r = await set(slot);
    assert.equal(r.status, 400, JSON.stringify(slot));
    assert.match(JSON.stringify(r.body), why);
  }
  // Поля, от которых зависит запись, удалить нельзя, и текст говорит почему.
  assert.match((await t.admin.del(`/fields/${F.what}`)).body.error.message, /услугу/);
  assert.match((await t.admin.del(`/fields/${services.f.Минуты}`)).body.error.message, /длительность/);
  assert.match((await t.admin.del(`/fields/${services.f.Мастера}`)).body.error.message, /принимает/);
  await ok(t.admin.del(`/fields/${plain.id}`));
});

test('Настройка записи с услугой уходит в документ и возвращается той же', async () => {
  const read = async () => ok(t.admin.post('/config/export', {}));
  const { parts, ...head } = await read();
  const named = (list: Record<string, any>, name: string) => Object.entries(list).find(([, x]) => x.name === name)!;
  const [key, base] = named(parts.bases, 'Визиты');
  const [at, field] = named(base.fields, 'Время');
  const there = parts.bases[Object.entries<any>(parts.bases).find(([, b]) => Object.values<any>(b.fields).some((f) => f.name === 'Мастера'))![0]].fields;
  assert.equal(base.fields[field.slot.service].name, 'Услуга');
  assert.equal(there[field.slot.serviceMinutes].name, 'Минуты');
  assert.deepEqual(field.slot.serviceWho.map((k: string) => there[k].name), ['Мастера']);
  const save = async (slot: object | null) => {
    const doc = { ...head, parts: { bases: { [key]: { ...base, fields: { ...base.fields, [at]: { ...field, slot } } } } } };
    const plan = await ok(t.admin.post('/config/plan', { doc }));
    assert.deepEqual(plan.problems ?? [], []);
    await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
    return (await read()).parts.bases[key].fields[at].slot;
  };
  const { service: _, serviceMinutes: _m, serviceWho: _w, ...plain } = field.slot;
  // Чего в документе нет, то остаётся. Убирают словом null.
  assert.deepEqual(await save(plain), field.slot);
  assert.deepEqual(await save({ ...plain, service: null, serviceMinutes: null, serviceWho: null }), plain);
  assert.deepEqual(await save(field.slot), field.slot);
});

test('По ссылке: услуга из начального значения, длительность берётся из неё, чужая услуга из адреса не действует', async () => {
  const id = await publish(t, {
    start: { kind: 'link' }, title: 'Запись', teams: null,
    form: [
      { id: 'what', name: 'Услуга', type: 'link', linkBaseId: services.id, default: { value: [S.paint] } }, { id: 'who', name: 'Мастер', type: 'user' },
      { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...daily(), same: `${visits}.${F.at}`, by: 'who', service: 'what' } },
    ],
    steps: [step('task', { id: 's', title: 'Принять', who: { kind: 'user', userId: one.id }, action: 'принимает', form: [] })],
  } as never);
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
  const at = (q = '') => t.app.inject({ url: `/api/start/${token}/slots?field=at&from=${day(25)}${q}`, remoteAddress: nextIp() });
  const times = (await at()).json();
  assert.equal(times.minutes, 120);
  assert.deepEqual(times.spots.map((s: { name: string }) => s.name), ['Мастер Два']);
  assert.equal((await at(`&service=${S.cut}`)).json().minutes, 120);
  const page = (await t.app.inject({ url: `/api/start/${token}`, remoteAddress: nextIp() })).json();
  assert.ok(!JSON.stringify(page).includes(S.paint) && !JSON.stringify(page).includes(services.id), 'внутреннее наружу не ушло');
  const send = (v: string) => t.app.inject({ method: 'POST', url: `/api/start/${token}`, remoteAddress: nextIp(), payload: { data: { at: v } } });
  const when = times.days[0].times[0];
  assert.equal((await send(`${when}|${one.id}`)).json().error.code, 'taken', 'тот, кто этого не делает, не подставляется');
  assert.equal((await send(when)).statusCode, 200);
  const [r] = await t.sql`select data from requests where process_id = ${id}`;
  assert.equal(r.data.who, two.id);
  assert.equal((await send(when)).json().error.code, 'taken');
});

test('Человек по ссылке сам выбирает услуги: длительность и мастера считаются по ним, а скрытую услугу подставить нельзя', async () => {
  await ok(t.admin.patch(`/fields/${services.f.Имя}`, { hint: 'Название в каталоге' }));
  const secret = await services.add({ Имя: 'Секретная', Минуты: 15 } as never);
  const id = await publish(t, {
    start: { kind: 'link' }, title: 'Запись', teams: null, steps: [step('task', { id: 's', title: 'Принять', who: { kind: 'user', userId: one.id }, action: 'принимает', form: [] })],
    form: [
      { id: 'what', name: 'Услуги', type: 'link', linkBaseId: services.id, required: true, where: { match: 'all', items: [{ id: 'w', field: services.f.Имя, op: 'ne', value: 'Секретная' }] }, outside: { show: [services.f.Цена, services.f.Минуты], many: true } }, { id: 'who', name: 'Мастер', type: 'user' },
      { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...daily(), same: `${visits}.${F.at}`, by: 'who', service: 'what' } },
    ],
  } as never);
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
  const page = (await t.app.inject({ url: `/api/start/${token}`, remoteAddress: nextIp() })).json();
  assert.deepEqual(page.form.map((f: any) => [f.id, f.slot?.service, f.slot?.by]), [['what', undefined, undefined], ['at', 'what', undefined]], 'мастер выбирается вместе со временем');
  const at = async (service: string[], q = '') => (await t.app.inject({ url: `/api/start/${token}/slots?field=at&from=${day(27)}&service=${service.join()}${q}`, remoteAddress: nextIp() })).json();
  assert.equal((await at([])).minutes, 60);
  assert.equal((await at([S.cut, S.paint])).minutes, 150);
  assert.equal((await at([secret])).minutes, 60, 'о строке не из списка ничего не узнать');
  const both = await at([S.cut, S.paint]);
  assert.deepEqual(both.spots.map((x: any) => x.name), ['Мастер Два']);
  const send = (what: string[], v: string) => t.app.inject({ method: 'POST', url: `/api/start/${token}`, remoteAddress: nextIp(), payload: { data: { what, at: v } } });
  const when = both.days[0].times[0];
  assert.equal((await send([secret], when)).statusCode, 400);
  // Десять человек сразу, у всех разные услуги и начала: пересечений не бывает.
  const many = await Promise.all(Array.from({ length: 10 }, (_, i) => send(i % 2 ? [S.cut, S.paint] : [S.paint], new Date(Date.parse(when) + (i % 3) * 30 * 60_000).toISOString())));
  assert.equal(many.filter((r) => r.statusCode === 200).length, 1, many.map((r) => r.body).join('\n').slice(0, 600));
  const list = await t.sql<{ minutes: number; spot: string }[]>`select b.minutes, b.spot from slot_bookings b join requests r on r.id = b.request_id where r.process_id = ${id}`;
  assert.equal(list.length, 1);
  assert.equal(list[0].spot, `user:${two.id}`);
});

test('Кому база услуг закрыта, тот по её строке ничего не узнает, а без доступа к записям нет и свободного времени', async () => {
  const [role] = await t.sql<{ id: string; key: string }[]>`insert into roles (key, name) values ('desk', 'Стойка') returning id, key`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${role.id}, 'base', ${visits}, ${t.sql.json({ ...NOBODY, view: 'all', create: true, edit: 'all' } as never)})`;
  const [desk, nobody] = [await t.user({ roles: ['desk'] }), await t.user({ roles: [] })];
  const url = `/slots?${new URLSearchParams({ field: F.at, from: day(35), service: S.paint })}`;
  assert.equal((await ok(desk.get(url))).minutes, 60, 'услуги ему не видны: ни минут, ни исполнителей');
  assert.equal((await ok(t.admin.get(url))).minutes, 120);
  assert.ok([403, 404].includes((await nobody.get(url)).status));
  assert.equal((await t.app.inject({ url: `/api${url}` })).statusCode, 401);
  // Услуга уже стоит в строке, которую он правит: её длительность учитывается.
  const from = Date.parse((await free({ from: day(35), service: S.paint })).days[0].times[0]);
  const made = await ok(row('Уже записан', two.id, new Date(from).toISOString(), [S.paint]));
  assert.equal((await ok(desk.get(`${url}&row=${made.row.id}`))).minutes, 120);
});

test('ИИ-агент собирает запись на услугу, называя поля словами', async () => {
  const a = await agent(t, t.admin, { scopes: all_('write', 'config', 'bases', 'processes') });
  const [{ name: kind }] = await t.sql<{ name: string }[]>`select name from process_kinds order by position limit 1`;
  const [{ name: lead }] = await t.sql<{ name: string }[]>`select name from roles where key = 'lead'`;
  const [{ name: list }] = await t.sql<{ name: string }[]>`select name from bases where id = ${services.id}`;
  await a.ok('create_process', {
    name: 'Запись от агента', kind, def: { start: 'link', steps: [{ kind: 'task', id: 'meet', who: lead, action: 'принимает' }], form: [
      { name: 'Что сделать', type: 'link', base: list, outside: true }, { name: 'Мастер', type: 'user' },
      { name: 'Когда', type: 'datetime', required: true, slot: { by: 'Мастер', roles: [lead], minutes: 45, step: 15, service: 'Что сделать', serviceMinutes: 'Минуты', serviceWho: 'Мастера' } },
    ] },
  });
  const [{ draft }] = await t.sql<{ draft: any }[]>`select draft from processes where name = 'Запись от агента'`;
  const [what, who, at] = draft.form;
  assert.deepEqual(what.outside, { show: [] });
  assert.deepEqual([at.slot.service, at.slot.by, at.slot.serviceMinutes, at.slot.serviceWho, at.slot.step], [what.id, who.id, services.f.Минуты, [services.f.Мастера], 15]);
  const free = await a.ok('read', { operation: 'slots.free', input: { base: 'Визиты', field: 'Время', who: 'Мастер Два', service: [S.paint], from: day(30) } });
  assert.match(JSON.stringify(free), /"minutes":120/);
});
