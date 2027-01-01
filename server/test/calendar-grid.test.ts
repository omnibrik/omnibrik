// Сетка календаря с настоящей базой: кто принимает и когда, сколько длятся записи, и что из этого видит человек без прав.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { clockOf, type Agenda, type Held } from '@crm/shared/agenda';
import type { ConfigDoc } from '@crm/shared/config/doc';
import { addDays } from '@crm/shared/report';
import { newSlot, newStay } from '@crm/shared/slots';
import { instant, zoned } from '@crm/shared/zone';
import { kit, ok, where, type Made } from './bases2-kit.ts';
import { publish } from './bricks-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { body, put, rules, workdays } from './shifts-kit.ts';

/** Пояс компании не тот, в котором идёт тест. */
const ZONE = 'America/New_York';
let t: TestApp;
let k: ReturnType<typeof kit>;
let services: Made;
let visits: Made;
let one: Client;
let two: Client;
const S: Record<string, string> = {};
/** Рабочий день через две недели: вторник. */
let DAY: string;
const day = (n: number) => addDays(DAY, n);
const at = (n: number, time: string) => instant(day(n), time, ZONE).toISOString();
const grid = async (c: Client, field = visits.f['Время'], from = day(0), until = from, base = visits.id) => ok(await c.get<Agenda>(`/bases/${base}/calendar?${new URLSearchParams({ field, from, until })}`)) as Agenda;
/** Длина приходит вместе со строками этих дней. */
const lengths = async (c: Client, from = 0, days = 1, more: object[] = []): Promise<Record<string, number>> => ok(await c.post(`/bases/${visits.id}/query`, { limit: 500, lengths: visits.f['Время'], sort: [{ field: visits.f['Время'] }],
  filter: { match: 'all', items: [{ id: 'a', field: visits.f['Время'], op: 'gte', value: at(from, '00:00') }, { id: 'b', field: visits.f['Время'], op: 'lt', value: at(from + days, '00:00') }, ...more] } })).lengths;
/** Занятое без имён: «чч:мм-чч:мм», со звёздочкой, если строка человеку видна. */
const held = (list: Held[] | undefined) => list?.map((h) => `${clockOf(h.from)}-${clockOf(h.to)}${h.row ? '*' : ''}`).sort();
const place = (a: Agenda, name: string) => a.places.find((p) => p.name === name)!;
const names = (a: Agenda) => a.places.map((p) => p.name);
const all = { view: 'all', create: true, edit: 'all', remove: 'all' };

before(async () => {
  t = await testApp();
  k = kit(t);
  await workdays(t, ZONE);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: ZONE });
  DAY = addDays(today, 16 - (new Date(`${today}T00:00:00Z`).getUTCDay() || 7));
  one = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна' });
  two = await t.user({ roles: ['lead'], team: 'Команда 2', name: 'Борис' });
  await t.user({ roles: ['junior'], name: 'Не принимает' });
  services = await k.base('Услуги', [{ name: 'Минуты', type: 'number' }]);
  for (const [name, n] of [['Стрижка', 30], ['Окрашивание', 150], ['Ночная съёмка', 240]] as const) S[name] = (await k.add(t.admin, services, { Название: name, Минуты: n })).id;
  visits = await k.base('Записи', [{ name: 'К кому', type: 'user', owner: true }, { name: 'Услуга', type: 'link', linkBaseId: services.id }]);
  await k.addField(visits, { name: 'Время', type: 'datetime', slot: { ...newSlot(), by: visits.f['К кому'], roles: [await t.id('roles', 'lead')], service: visits.f['Услуга'], serviceMinutes: services.f['Минуты'], hours: [{ days: [1, 2, 3, 4, 5], from: '10:00', to: '13:00' }, { days: [1, 2, 3, 4, 5], from: '14:00', to: '24:00' }] } });
});
after(() => t.close());

test('Столбцы это те, кто принимает, даже если у них пусто. Часы и длина записей считаются по поясу компании', async () => {
  const cut = await k.add(t.admin, visits, { Название: 'Короткая', 'К кому': one.id, Услуга: [S['Стрижка']], Время: at(0, '10:00') });
  const long = await k.add(t.admin, visits, { Название: 'Длинная', 'К кому': one.id, Услуга: [S['Окрашивание']], Время: at(0, '15:00') });
  const usual = await k.add(t.admin, visits, { Название: 'Без услуги', 'К кому': one.id, Время: at(0, '11:00') });
  const a = await grid(t.admin);
  assert.deepEqual([a.timezone, a.minutes, names(a), a.since], [ZONE, 60, ['Анна', 'Борис'], null]);
  assert.deepEqual(a.open, { [DAY]: [[600, 780], [840, 1440]] });
  assert.deepEqual(await lengths(t.admin), { [cut.id]: 30, [long.id]: 150, [usual.id]: 60 });
  // Прошедшая запись времени уже не держит, но длину берёт у услуги.
  const old = await k.add(t.admin, visits, { Название: 'Давно', 'К кому': one.id, Услуга: [S['Окрашивание']], Время: at(-40, '12:00') });
  assert.equal((await lengths(t.admin, -40))[old.id], 150);
  // В выходной часов нет, а люди есть.
  const week = await grid(t.admin, undefined, day(-1), day(5));
  assert.equal(Object.keys(week.open).length, 5);
  assert.equal(names(await grid(t.admin, undefined, day(4))).length, 2);
});

test('Запись, начатая вчера, говорит, с какого момента взять строки. Закончилась до полуночи: молчит', async () => {
  const night = await k.add(t.admin, visits, { Название: 'Ночная', 'К кому': two.id, Услуга: [S['Ночная съёмка']], Время: at(1, '22:00') });
  const next = await grid(t.admin, undefined, day(2));
  assert.equal(next.since, at(1, '22:00'));
  assert.deepEqual(held(place(next, 'Борис').held), ['00:00-02:00*'], 'после полуночи мастер ещё занят');
  assert.equal((await grid(t.admin, undefined, day(1))).since, null);
  // Услуги короче: до утра запись уже не доживает.
  await k.edit(t.admin, visits, night.id, { Услуга: [S['Стрижка']] });
  assert.equal((await grid(t.admin, undefined, day(2))).since, null);
  await k.edit(t.admin, visits, night.id, { Время: at(1, '23:30'), Услуга: [] });
  assert.equal((await grid(t.admin, undefined, day(2))).since, at(1, '23:30'), 'обычный час тоже переходит через полночь');
});

test('Отпуск убирает часы только у того, кто в отпуске, и только в эти дни', async () => {
  await t.sql`update users set away_from = ${day(7)}, away_until = ${day(8)} where id = ${two.id}`;
  const a = await grid(t.admin, undefined, day(6), day(9));
  const [free, away] = [a.places.find((p) => p.name === 'Анна')!, a.places.find((p) => p.name === 'Борис')!];
  assert.equal(free.open, undefined);
  assert.deepEqual(Object.keys(away.open!), [day(6), day(9)]);
  await t.sql`update users set away_from = null, away_until = null where id = ${two.id}`;
});

test('Закрытое поле не выдаёт себя ни столбцом, ни длиной, а закрытая строка ничем', async () => {
  const lead = one;
  const seen = (rights: object) => k.grant('lead', visits.id, rights);
  await k.grant('lead', services.id, all);
  await seen(all);
  assert.deepEqual(names(await grid(lead)), ['Анна', 'Борис']);
  assert.equal(Object.keys(await lengths(lead)).length, 3);
  // Видит только своё: столбец у него один, иначе чужой всегда казался бы свободным. О чужих записях не узнаёт и по номерам.
  await seen({ view: 'own', create: false, edit: 'own', remove: 'none' });
  assert.deepEqual([names(await grid(lead)), Object.keys(await lengths(lead)).length], [['Анна'], 3]);
  assert.deepEqual([names(await grid(two)), await lengths(two)], [['Борис'], {}]);
  await seen({ view: 'team', create: false, edit: 'own', remove: 'none' });
  assert.deepEqual(names(await grid(two)), ['Борис'], 'команда у каждого своя');
  // Услуга закрыта: по высоте карточки её не угадать.
  await seen({ ...all, hidden: [visits.f['Услуга']] });
  assert.deepEqual(await lengths(lead), {});
  await seen({ ...all, hidden: [visits.f['К кому']] });
  const blind = await grid(lead);
  assert.deepEqual([blind.places, blind.held], [[], undefined], 'к кому, не видно: и о занятости ни слова');
  await seen({ ...all, hidden: [visits.f['Время']] });
  const gone = await lead.get(`/bases/${visits.id}/calendar?${new URLSearchParams({ field: visits.f['Время'], from: DAY, until: DAY })}`);
  const wrong = await lead.get(`/bases/${visits.id}/calendar?${new URLSearchParams({ field: 'нет-такого', from: DAY, until: DAY })}`);
  assert.deepEqual([gone.status, gone.body], [404, wrong.body], 'скрытое поле неотличимо от несуществующего');
  await seen({});
  assert.equal((await lead.get(`/bases/${visits.id}/calendar?${new URLSearchParams({ field: visits.f['Время'], from: DAY, until: DAY })}`)).status, 403);
  await seen(all);
});

test('Занятое видно и тогда, когда сама запись закрыта, стоит в другой базе или держится заявкой', async () => {
  // «К кому» не назначает ответственного: столбцы видны все, а строки только свои.
  const talks = await k.base('Консультации', [{ name: 'Кто', type: 'user' }]);
  await k.addField(talks, { name: 'Когда', type: 'datetime', slot: { ...newSlot(), by: talks.f['Кто'], roles: [await t.id('roles', 'lead')], gap: 30, hours: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '20:00' }] } });
  await k.grant('lead', talks.id, { view: 'own', create: true, edit: 'own' });
  const mine = await k.add(one, talks, { Название: 'Моя', Кто: one.id, Когда: at(8, '12:00') });
  await k.add(t.admin, talks, { Название: 'Чужая', Кто: two.id, Когда: at(8, '15:00') });
  await k.add(t.admin, talks, { Название: 'Чужая следом', Кто: two.id, Когда: at(8, '16:30') });
  await k.add(t.admin, visits, { Название: 'Выезд', 'К кому': two.id, Время: at(8, '10:00') });
  const look = (c: Client, from = day(8), until = from) => grid(c, talks.f['Когда'], from, until, talks.id);
  const a = await look(one);
  assert.equal(a.gap, 30);
  assert.deepEqual(held(place(a, 'Анна').held), ['12:00-13:30*'], 'вместе с перерывом');
  assert.equal(place(a, 'Анна').held![0].row, mine.id);
  assert.deepEqual(held(place(a, 'Борис').held), ['10:00-11:00', '15:00-18:00'], 'чужое без номеров и не говорит, сколько там записей');
  assert.deepEqual(held(place(await look(t.admin), 'Борис').held), ['10:00-11:00', '15:00-16:30*', '16:30-18:00*'], 'кто видит строки, узнаёт и какая где; другая база и ему без имени');
  // То, что сетка зовёт свободным, сервер отдаёт, а занятое нет.
  const ask = (time: string) => one.post(`/bases/${talks.id}/rows`, { data: { [talks.f['Название']]: 'Проба', [talks.f['Кто']]: one.id, [talks.f['Когда']]: at(8, time) } });
  const refused = await ask('13:00');
  assert.equal(refused.status, 400);
  assert.match(refused.body.error.fields[talks.f['Когда']], /13:00 уже занято/, 'в форме видно, какое время занято');
  assert.equal((await ask('10:45')).status, 400, 'перерыв нужен и перед следующей записью');
  assert.deepEqual([(await ask('13:30')).status, (await ask('10:30')).status], [200, 200]);
  // Заявка ещё не записала строку, а время уже держит.
  const form = [{ id: 'who', name: 'К кому', type: 'user' }, { id: 'when', name: 'Когда', type: 'datetime', required: true, slot: { ...newSlot(), same: `${talks.id}.${talks.f['Когда']}`, by: 'who' } }];
  const process = await publish(t, { form: form as never, title: 'Ждёт', steps: [{ id: 'call', kind: 'task', who: { kind: 'starter' }, action: 'звонит', form: [], due: null, late: 'remind', watchers: [] } as never, { id: 'end', kind: 'end', label: 'Готово', outcome: 'ok' } as never] });
  ok(await t.admin.post(`/processes/${process}/start`, { data: { who: two.id, when: at(8, '19:00') } }));
  assert.deepEqual(held(place(await look(one), 'Борис').held), ['10:00-11:00', '15:00-18:00', '19:00-20:30']);
  // О прошлом список свободного молчит, поэтому молчит и сетка.
  await t.sql`update slot_bookings set starts_at = starts_at - interval '60 days', ends_at = ends_at - interval '60 days' where spot = ${`user:${two.id}`}`;
  assert.deepEqual(held(place(await look(one, day(8 - 60)), 'Борис').held), []);
  // И о том, когда началась запись, которая ещё идёт.
  await t.sql`update slot_bookings set starts_at = now() - interval '3 hours', ends_at = now() + interval '2 hours' where id = (select id from slot_bookings where spot = ${`user:${two.id}`} limit 1)`;
  const now = zoned(new Date(), ZONE);
  const [going] = place(await look(one, now.date), 'Борис').held!;
  assert.ok(going.from >= now.minutes - 1, `идёт с ${clockOf(going.from)}, сейчас ${clockOf(now.minutes)}`);
  await t.sql`delete from slot_bookings where spot = ${`user:${two.id}`}`;
});

test('Одна очередь на всех и запись к любому на смене: видно, когда мест больше нет', async () => {
  const hall = await k.base('Зал', [{ name: 'Время', type: 'datetime', slot: { ...newSlot(), hours: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }] } }]);
  await k.add(t.admin, hall, { Название: 'Репетиция', Время: at(9, '12:00') });
  await k.grant('lead', hall.id, { view: 'own', create: true });
  const closed = await grid(one, hall.f['Время'], day(9), day(9), hall.id);
  assert.deepEqual([closed.places, held(closed.held)], [[], ['12:00-13:00']]);
  const crew = await k.base('Мойка', [{ name: 'Время', type: 'datetime', slot: { ...newSlot(), when: 'shift', roles: [await t.id('roles', 'lead')] } }]);
  await put(t.admin, body(one.id, day(9), '09:00', '18:00'), body(two.id, day(9), '12:00', '18:00'));
  for (const time of ['10:00', '13:00', '15:00', '15:00']) await k.add(t.admin, crew, { Название: 'Машина', Время: at(9, time) });
  const a = await grid(t.admin, crew.f['Время'], day(9), day(9), crew.id);
  assert.deepEqual([a.open, held(a.held)], [{ [day(9)]: [[540, 1080]] }, ['10:00-11:00', '15:00-16:00']], 'в час дня свободен второй');
});

test('Записей за неделю больше тысячи: у последней длина всё равно верная, и ночная не теряется', async () => {
  const [first] = await t.sql`select * from rows where base_id = ${visits.id} limit 1`;
  const from = instant(day(13), '00:00', ZONE);
  await t.sql`insert into rows (base_id, no, data) select ${visits.id}, 100000 + n, jsonb_build_object(${visits.f['Название']}::text, 'Поток ' || n, ${visits.f['К кому']}::text, ${two.id}::text, ${visits.f['Услуга']}::text, jsonb_build_array(${S['Стрижка']}::text), ${visits.f['Время']}::text,
    to_char((${from}::timestamptz + n * interval '4 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) from generate_series(1, 1100) n`;
  assert.ok(first);
  const late = await k.add(t.admin, visits, { Название: 'Пятничная', 'К кому': one.id, Услуга: [S['Окрашивание']], Время: at(17, '15:00') });
  const who = { id: 'w', field: visits.f['К кому'], op: 'eq', value: one.id };
  assert.deepEqual(await lengths(t.admin, 13, 7, [who]), { [late.id]: 150 });
  // Вчера записей столько, что по одной их не проверить: календарь берёт весь прошлый день.
  await t.sql`update rows set data = jsonb_set(data, array[${visits.f['Время']}::text], to_jsonb(to_char((${from}::timestamptz + (no - 100000) * interval '1 minute') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) where base_id = ${visits.id} and no > 100000`;
  assert.equal((await grid(t.admin, undefined, day(14))).since, new Date(instant(day(14), '00:00', ZONE).getTime() - 86_400_000).toISOString());
  await t.sql`delete from rows where base_id = ${visits.id} and no > 100000`;
});

test('Негодные промежутки и поля отвечают понятно', async () => {
  const ask = (q: object) => t.admin.get(`/bases/${visits.id}/calendar?${new URLSearchParams({ field: visits.f['Время'], from: DAY, until: DAY, ...q })}`);
  assert.deepEqual([(await ask({ until: day(100) })).status, (await ask({ until: day(-1) })).status, (await ask({ from: '0001-01-01', until: '0001-01-02' })).status, (await ask({ from: '9999-12-30', until: '9999-12-31' })).status, (await ask({ from: 'вчера' })).status], [400, 400, 400, 400, 400]);
  assert.equal((await ask({ field: visits.f['Услуга'] })).status, 404);
  assert.equal((await ask({ until: day(61) })).status, 200);
});

test('Часы из графика: у каждого своя смена, вместе они открывают день', async () => {
  await rules(t);
  const duty = await k.base('Приём по сменам', [{ name: 'Врач', type: 'user' }]);
  await k.addField(duty, { name: 'Когда', type: 'datetime', slot: { ...newSlot(), when: 'shift', by: duty.f['Врач'], roles: [await t.id('roles', 'lead')] } });
  await put(t.admin, body(one.id, DAY, '08:00', '14:00'), body(two.id, DAY, '20:00', '04:00'));
  const a = await grid(t.admin, duty.f['Когда'], DAY, day(1), duty.id);
  const of = (name: string) => a.places.find((p) => p.name === name)!.open;
  assert.deepEqual([of('Анна'), of('Борис')], [{ [DAY]: [[480, 840]] }, { [DAY]: [[1200, 1440]], [day(1)]: [[0, 240]] }]);
  assert.deepEqual(a.open, { [DAY]: [[480, 840], [1200, 1440]], [day(1)]: [[0, 240]] });
});

test('Когда работал другой, календарь говорит только тому, кому открыт его график', async () => {
  const duty = await k.base('Смены в прошлом', [{ name: 'Врач', type: 'user' }]);
  await k.addField(duty, { name: 'Когда', type: 'datetime', slot: { ...newSlot(), when: 'shift', by: duty.f['Врач'], roles: [await t.id('roles', 'lead')] } });
  /** Три недели назад: день проверки стоит не дальше чем через две. */
  const was = day(-21);
  await t.sql`insert into shifts (user_id, day, from_at, to_at) values (${one.id}, ${was}, '08:00', '14:00'), (${two.id}, ${was}, '11:00', '19:00')`;
  await k.grant('lead', duty.id, { view: 'all' });
  const see = async (see: string) => { await rules(t, { see }); const a = await grid(one, duty.f['Когда'], was, was, duty.id); return [place(a, 'Анна').open, place(a, 'Борис').open, a.open]; };
  const [own, work] = [{ [was]: [[480, 840]] }, { [was]: [[540, 1080]] }];
  assert.deepEqual(await see('own'), [own, work, { [was]: [[480, 1080]] }], 'у чужого обычные часы компании, и общие часы его тоже не выдают');
  assert.deepEqual(await see('all'), [own, { [was]: [[660, 1140]] }, { [was]: [[480, 1140]] }]);
  await rules(t);
  // Прошлый отпуск тоже часть графика, а будущий виден всем, кто записывает: там закрыто.
  await t.sql`update users set away_from = ${day(-21)}, away_until = ${day(7)} where id = ${two.id}`;
  assert.equal(place(await grid(one, undefined, was), 'Борис').open, undefined);
  assert.deepEqual(place(await grid(one, undefined, day(7)), 'Борис').open, {});
  await t.sql`update users set away_from = null, away_until = null where id = ${two.id}`;
});

test('Поле без правил берёт рабочие часы компании и не называет людей', async () => {
  const plain = await k.base('Звонки', [{ name: 'Перезвонить', type: 'datetime' }, { name: 'День', type: 'date' }]);
  const a = await grid(t.admin, plain.f['Перезвонить'], DAY, day(4), plain.id);
  assert.deepEqual([a.minutes, a.places, a.held, a.open[DAY], a.open[day(4)]], [30, [], undefined, [[540, 1080]], undefined]);
  assert.equal((await t.admin.get(`/bases/${plain.id}/calendar?${new URLSearchParams({ field: plain.f['День'], from: DAY, until: DAY })}`)).status, 404, 'у обычной даты сетки нет');
});

test('Шахматка: видны все подходящие места. Условие по закрытому полю о себе не рассказывает, а чужая база не открывается', async () => {
  const rooms = await k.base('Номера', [{ name: 'Сдаём', type: 'bool' }]);
  for (const [name, on] of [['Первый', true], ['Второй', true], ['Ремонт', false]] as const) await k.add(t.admin, rooms, { Название: name, Сдаём: on });
  const stays = await k.base('Брони', [{ name: 'Номер', type: 'link', linkBaseId: rooms.id }, { name: 'Выезд', type: 'date' }]);
  await k.addField(stays, { name: 'Заезд', type: 'date', stay: { ...newStay(stays.f['Выезд']), by: stays.f['Номер'], where: where(rooms.f['Сдаём'], 'eq', true) } });
  const ask = (c: Client) => grid(c, stays.f['Заезд'], DAY, day(13), stays.id);
  assert.deepEqual(names(await ask(t.admin)), ['Первый', 'Второй']);
  await k.grant('lead', stays.id, all);
  assert.deepEqual(names(await ask(one)), [], 'базы номеров он не видит: их названий тоже');
  await k.grant('lead', rooms.id, { view: 'all' });
  assert.deepEqual(names(await ask(one)), ['Первый', 'Второй']);
  await k.grant('lead', rooms.id, { view: 'all', hidden: [rooms.f['Сдаём']] });
  assert.deepEqual(names(await ask(one)), ['Первый', 'Второй', 'Ремонт'], 'по списку нельзя узнать, что в закрытом поле');
  await k.grant('lead', rooms.id, { view: 'all', hidden: [rooms.f['Название']] });
  assert.ok(names(await ask(one)).every((x) => /^№ \d+$/.test(x)));
});

test('Шахматка: занятое видно и без строки, а о том, что мест показано не всё, она говорит сама', async () => {
  const rooms = await k.base('Много номеров', []);
  await t.sql`insert into rows (base_id, no, data) select ${rooms.id}, n, jsonb_build_object(${rooms.f['Название']}::text, 'Номер ' || n) from generate_series(1, 502) n`;
  const room = async (n: number) => (await t.sql`select id from rows where base_id = ${rooms.id} and no = ${n}`)[0].id as string;
  const stays = await k.base('Брони номеров', [{ name: 'Номер', type: 'link', linkBaseId: rooms.id }, { name: 'Выезд', type: 'date' }]);
  await k.addField(stays, { name: 'Заезд', type: 'date', stay: { ...newStay(stays.f['Выезд']), by: stays.f['Номер'] } });
  const ask = (c: Client) => grid(c, stays.f['Заезд'], DAY, day(13), stays.id);
  await k.add(t.admin, stays, { Название: 'Ким', Номер: [await room(2)], Заезд: day(3), Выезд: day(5) });
  const a = await ask(t.admin);
  assert.deepEqual([a.places.length, a.limit], [500, 'Показаны первые 500 строк базы «Много номеров»: остальные в календарь не поместились']);
  await k.grant('lead', stays.id, { view: 'own' });
  await k.grant('lead', rooms.id, { view: 'all' });
  const [free, busy] = (await ask(one)).places;
  assert.deepEqual([free.held, busy.held], [[], [{ day: DAY, from: 7, to: 11 }]], 'половины дня: с полудня третьего до полудня пятого');
  // Предел просмотров роли: что не поместилось, названо его словами.
  await k.grant('lead', rooms.id, { view: 'all', limits: { list: { day: 3 } } });
  await t.sql`delete from view_seen where user_id = ${one.id}`;
  await t.sql`delete from view_counts where user_id = ${one.id}`;
  const few = await ask(one);
  assert.equal(few.places.length, 3);
  assert.match(few.limit ?? '', /3/);
  // Бронь без последнего дня перенос сам не дописывает: сервер просит его у человека.
  const [loose] = await t.sql`insert into rows (base_id, no, data) values (${stays.id}, 900, ${t.sql.json({ [stays.f['Название']]: 'Из файла', [stays.f['Номер']]: [await room(5)], [stays.f['Заезд']]: day(3) })}) returning id, version`;
  const moved = await t.admin.patch(`/rows/${loose.id}`, { version: loose.version, data: { [stays.f['Заезд']]: day(4) } });
  assert.equal(moved.status, 400);
  assert.match(moved.body.error.fields[stays.f['Выезд']], /Укажите, до какого дня/);
});

test('Блок раздела: процесс видит тот, кому он открыт. Новые ключи переезжают в документе, а без них блок прежний', async () => {
  const form = [{ id: 'who', name: 'К кому', type: 'user' }, { id: 'when', name: 'Когда', type: 'datetime', required: true, slot: { ...newSlot(), same: `${visits.id}.${visits.f['Время']}`, by: 'who' } }];
  const process = await publish(t, { form: form as never, title: 'Запись', steps: [{ id: 'end', kind: 'end', label: 'Готово', outcome: 'ok' } as never] });
  const block = { id: 'day', kind: 'base', baseId: visits.id, view: 'calendar', field: visits.f['Время'] };
  const { id } = ok(await t.admin.post('/sections', { name: 'Стойка', blocks: [{ ...block, calendar: 'day', processId: process }, { ...block, id: 'old' }] }));
  const role = await t.id('roles', 'lead');
  ok(await t.admin.put('/grants', { roleId: role, object: 'section', objectId: id, rights: { view: true } }));
  const starts = async (start: boolean) => ok(await t.admin.put('/grants', { roleId: role, object: 'process', objectId: process, rights: { start, watch: 'own', edit: false } }));
  const mine = async () => ok(await one.get(`/sections/${id}`)).blocks[0];
  await starts(false);
  assert.deepEqual([(await mine()).calendar, (await mine()).processId], ['day', null]);
  await starts(true);
  assert.equal((await mine()).processId, process);
  assert.equal(ok(await one.get('/directory')).processes.find((p: { id: string }) => p.id === process).form[1].slot.same, `${visits.id}.${visits.f['Время']}`, 'по форме видно, куда встанет время');
  const made = (wrong: object) => t.admin.post('/sections', { name: 'Мимо', blocks: [{ ...block, ...wrong }] });
  for (const wrong of [{ calendar: 'год' }, { processId: 'не номер' }]) assert.equal((await made(wrong)).status, 400);
  // Негодное не сохраняется молча: иначе человек увидел бы месяц и форму строки, а настроивший думал бы, что всё готово.
  const refused = async (wrong: object) => (await made(wrong)).body.error?.message;
  assert.match(await refused({ calendar: 'plan' }), /Вид «Шахматка» полю «Время» не подходит. Для него есть: Месяц, Неделя, День/);
  assert.match(await refused({ processId: '00000000-0000-0000-0000-000000000000' }), /Процесса, который открывает свободное место, нет/);
  const byLink = await publish(t, { form: form as never, title: 'По ссылке', start: { kind: 'link' }, steps: [{ id: 'end', kind: 'end', label: 'Готово', outcome: 'ok' } as never] } as never);
  assert.match(await refused({ processId: byLink }), /запускают не кнопкой/);
  for (const empty of [{ calendar: null }, { processId: null }]) ok(await made({ ...empty, id: 'none' }));
  for (const x of ok(await t.admin.get('/sections')).filter((x: { name: string }) => x.name === 'Мимо')) ok(await t.admin.del(`/sections/${x.id}`));
  // Вид базы хранит тот же ключ.
  const view = ok(await t.admin.post(`/bases/${visits.id}/views`, { name: 'По часам', type: 'calendar', shared: true, config: { dateField: visits.f['Время'], calendar: 'week' } }));
  assert.equal(view.config.calendar, 'week');
  assert.equal((await t.admin.patch(`/views/${view.id}`, { config: { calendar: 'век' } })).status, 400);
  const doc: ConfigDoc = ok(await t.admin.post('/config/export', {}));
  const [, section] = Object.entries(doc.parts.sections as Record<string, any>).find(([, x]) => x.name === 'Стойка')!;
  assert.match(section.blocks[0].processId, /^processes\./);
  assert.equal(section.blocks[0].calendar, 'day');
  assert.ok(!('calendar' in section.blocks[1]) && !('processId' in section.blocks[1]), 'у прежнего блока новых ключей нет');
  const plan = ok(await t.admin.post('/config/plan', { doc, publish: true }));
  assert.deepEqual([plan.problems, plan.changes?.length ?? 0], [[], 0], 'выгрузка равна тому, что стоит');
});
