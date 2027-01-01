// Запись на время: что свободно, кто занял и как двое не займут одно и то же.
// Занятость лежит в slot_bookings. Само время хранится в поле как обычные дата и время, поэтому календарь, отчёты и старт по дате о записи ничего не знают.
// Бронь по дням устроена так же, её правила в stays.ts, а занимает и отпускает её этот файл.
import { isOpenLink, limitsPeople } from '@crm/shared/choose';
import { isEmpty, kindOf, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { byDays, joined, spansOf, type Agenda, type DayHours } from '@crm/shared/agenda';
import { bookedWith, byShift, isBooked, isSlot, isStay, sameSlot, slotPick, slotProblem, stayProblem, type FreeTimes, type SlotHours, type SlotRules, type Spot } from '@crm/shared/slots';
import type { Db } from '../db.ts';
import { dateText, instant, loadWorkdays, minutesOf, momentText, nextDate, weekday, zoned, type Span, type Workdays } from '../modules/engine/time.ts';
import { shiftsOf } from '../modules/shifts/duty.ts';
import { moreAway, type AwayRow } from './away.ts';
import { loadFields } from './base-fields.ts';
import { strangers } from './choose.ts';
import { AppError, bad, conflict } from './errors.ts';
import { emit, on } from './events.ts';
import { busyAt, idOf, idsOf, MAX_SPOTS, MINUTE, rowPlaces, taken, type Busy, type FreeAsk, type Place } from './spots.ts';
import { freeDays, planStay } from './stays.ts';

/** За один ответ смотрим столько дней вперёд. */
const WINDOW = 31;
/** Своим людям смотреть дальше незачем. */
const FAR = 366;
/** Очередь к людям на смене: одна на все поля. */
const CREW = 'slots:crew';
/** Запись длиннее суток это уже бронь по дням. */
const DAY = 1440;

interface Ready {
  /** Как называется само поле. */
  name: string;
  rules: SlotRules;
  /** Чья это общая очередь, если поля «к кому» нет. */
  queue: string;
  by: FieldDef | undefined;
  /** Соседнее поле, в котором выбирают услугу. */
  service: FieldDef | undefined;
}
/** Правила поля. same: правила и очередь поля базы, а «к кому» и «какая услуга» свои. */
async function readyRules(db: Db, f: FieldDef, near: FieldDef[]): Promise<Ready> {
  const problem = slotProblem(f, near);
  if (problem) throw bad(problem);
  const own = f.slot!;
  const [by, service] = [near.find((x) => x.id === own.by), near.find((x) => x.id === own.service)];
  if (!own.same) return { name: f.name, rules: own, queue: f.id, by, service };
  const { fieldId } = sameSlot(own.same);
  const [base] = await db<{ config: { slot?: SlotRules } }[]>`select config from fields where id = ${fieldId} and type = 'datetime' and archived_at is null`;
  if (!base?.config.slot) throw bad(tr('Поле «{name}» берёт свободное время из поля базы, а его больше нет', { name: f.name }));
  return { name: f.name, rules: { ...base.config.slot, by: own.by, service: own.service }, queue: fieldId, by, service };
}

/** Запись к любому, кто на смене: место держит сам человек, поэтому мест столько, сколько людей, а в другом поле его в это время уже не займут. */
const toCrew = (r: Ready): boolean => byShift(r.rules) && !r.by;
const spotOf = (r: Ready, id: string): Spot => (r.by ? (r.by.type === 'user' ? `user:${id}` : `row:${id}`) : `field:${r.queue}`);

/** Кто принимает: люди нужных ролей и, если часы берутся из смен, нужной команды. */
async function hosts(db: Db, { rules, by }: Ready): Promise<Place[]> {
  const roles = rules.roles?.length ? rules.roles : null;
  const team = (byShift(rules) && by?.type !== 'user' && rules.team) || null;
  const list = await db<({ id: string; name: string } & AwayRow)[]>`with recursive inside as (select id from teams where id::text = ${team} union select t.id from teams t join inside i on t.parent_id = i.id)
    select u.id, u.name, u.away_from, u.away_until, ${moreAway(db)} from users u where u.status = 'active' and u.kind = 'person' and (${team}::text is null or u.team_id in (select id from inside))
      and (${roles}::uuid[] is null or exists (select 1 from user_roles x where x.user_id = u.id and x.role_id = any(${roles}::uuid[]))) order by u.name, u.id limit ${MAX_SPOTS}`;
  return list.map((u) => ({ id: u.id, spot: `user:${u.id}`, name: u.name, away: [...(u.away_from ? [[u.away_from, u.away_until ?? '9999-12-31']] : []), ...u.away_more] as [string, string][] }));
}
async function placesOf(db: Db, r: Ready): Promise<Place[]> {
  if (toCrew(r) || r.by?.type === 'user') {
    const list = await hosts(db, r);
    // У поля «к кому» свой отбор. Команду того, кто заполняет, отсюда не узнать: её проверит сохранение.
    if (!r.by || !limitsPeople(r.by.people)) return list;
    const [others] = await strangers(db, [{ rule: r.by.people, ids: list.map((x) => x.id), who: { id: null } }]);
    return list.filter((x) => !others.includes(x.id));
  }
  if (!r.by) return [{ id: '', spot: spotOf(r, ''), name: '', away: null }];
  return rowPlaces(db, r.by, r.rules.where);
}

// ——— Услуга: сколько длится и кто делает ———

/** Услуги записи, как они лежат в slot_bookings. */
interface Ordered {
  service_rows: string[] | null;
  /** Поле базы услуг с минутами. null: от услуги зависит только то, кто её делает. */
  service_field: string | null;
  usual: number | null;
}
interface Service {
  /** Сколько минут занимает всё выбранное вместе. */
  minutes: number;
  /** Кто это делает: id сотрудников или строк. null: подходят все. */
  who: Set<string> | null;
  about: Ordered;
}
const NO_SERVICE: Ordered = { service_rows: null, service_field: null, usual: null };
/** Ноль это тоже ответ: скидка и подарочная упаковка времени не занимают. null: числа нет или оно негодное. */
const lasts = (v: unknown): number | null => (typeof v === 'number' && v >= 0 && v <= DAY ? Math.ceil(v) : null);
const together = (rows: { id: string; long: unknown }[], ids: string[], usual: number): number => ids.reduce((sum, id) => sum + (lasts(rows.find((r) => r.id === id)?.long) ?? usual), 0) || usual;
/** Сколько эти же услуги занимают сейчас. */
const lastsNow = async (db: Db, b: Ordered & { minutes: number }): Promise<number> =>
  b.service_field && b.service_rows ? together(await db<{ id: string; long: Json }[]>`select id, data -> ${b.service_field} as long from rows where id = any(${b.service_rows}::uuid[])`, b.service_rows, b.usual!) : b.minutes;
/** Сотрудники, которых называют эти строки: например, выбранные карточки базы «Сотрудники». */
async function peopleIn(db: Db, baseId: string, ids: string[]): Promise<string[]> {
  const user = (await loadFields(db, baseId)).find((f) => f.type === 'user');
  return user && ids.length ? idsOf((await db<{ id: string | null }[]>`select data ->> ${user.id} as id from rows where id = any(${ids}::uuid[]) and base_id = ${baseId} and deleted_at is null`).map((x) => x.id)) : [];
}
/**
 * hold: услугу до конца транзакции никто не поправит, и занятость не разойдётся с её минутами. Записываться на неё это другим не мешает.
 * strict: поля, по которому считают, больше нет, и об этом говорят сразу. Иначе трёхчасовая услуга молча заняла бы час, а делал бы её кто угодно.
 */
async function serviceOf(db: Db, { rules, by, service, name }: Ready, value: Json | undefined, { hold = false, strict = false } = {}): Promise<Service> {
  const ids = service && (rules.serviceMinutes || rules.serviceWho?.length) ? idsOf(value) : [];
  if (!ids.length) return { minutes: rules.minutes, who: null, about: NO_SERVICE };
  const rows = await db<{ id: string; data: RowData }[]>`select id, data from rows where id = any(${ids}::uuid[]) and base_id = ${service!.linkBaseId!} and deleted_at is null order by id ${hold ? db`for key share` : db``}`;
  const fields = await loadFields(db, service!.linkBaseId!);
  const long = fields.find((f) => f.id === rules.serviceMinutes && kindOf(f) === 'number');
  if (strict && rules.serviceMinutes && !long) throw bad(tr('Поле «{name}»: числового поля, в котором указаны минуты услуги, больше нет', { name }));
  if (strict && rules.serviceWho?.some((id) => !fields.some((f) => f.id === id))) throw bad(tr('Поле «{name}»: поля, в котором указано, кто делает услугу, больше нет', { name }));
  let who: Set<string> | null = null;
  for (const r of rows) {
    const able: string[] = [];
    for (const f of fields.filter((x) => rules.serviceWho?.includes(x.id))) {
      const ids = idsOf(r.data[f.id]);
      if (by?.type === 'link' ? f.type === 'link' && f.linkBaseId === by.linkBaseId : kindOf(f) === 'user') able.push(...ids);
      else if (by?.type !== 'link' && f.type === 'link') able.push(...(await peopleIn(db, f.linkBaseId!, ids)));
    }
    // Несколько услуг за один раз делает тот, кто умеет каждую.
    if (able.length) who = new Set(who ? able.filter((x) => who!.has(x)) : able);
  }
  return { minutes: long ? together(rows.map((r) => ({ id: r.id, long: r.data[long.id] })), ids, rules.minutes) : rules.minutes, who, about: { service_rows: ids, service_field: long?.id ?? null, usual: rules.minutes } };
}
const TOO_LONG = () => tr('Вместе выбранное длится больше суток. Выберите меньше');
const NOBODY = (s: Service, outside: boolean) => ((s.about.service_rows?.length ?? 0) > 1 ? tr('Всё выбранное сразу никто не делает. Выберите меньше или запишитесь на каждое отдельно')
  : outside ? tr('Сейчас эту услугу никто не делает. Выберите другую или свяжитесь с нами') : tr('Сейчас эту услугу никто не делает. Выберите другую или проверьте, кто у неё указан'));

const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const closed = (rules: SlotRules, date: string, w: Workdays): boolean => rules.off.includes(date) || (rules.holidays && w.holidays.includes(date));
/** Через сколько минут начинается следующая возможная запись. От услуги это не зависит, иначе короткие и длинные записи не вставали бы друг за другом. */
const stepOf = (rules: SlotRules): number => rules.step ?? rules.minutes + rules.gap;
/** Все времена одного дня по часам компании. Час, которого нет из-за перевода часов, пропускается. */
export function timesOf(rules: SlotRules, date: string, w: Workdays, minutes = rules.minutes): Date[] {
  if (closed(rules, date, w)) return [];
  const out = new Map<number, Date>();
  for (const h of rules.hours) {
    if (!h.days.includes(weekday(date))) continue;
    const [open, close] = [minutesOf(h.from), h.to === '24:00' ? 1440 : minutesOf(h.to)];
    const end = close === 1440 ? instant(nextDate(date), '00:00', w.timezone) : instant(date, h.to, w.timezone);
    for (let m = open; m + minutes <= close; m += stepOf(rules)) {
      const at = instant(date, clock(m), w.timezone);
      const seen = zoned(at, w.timezone);
      if (seen.date !== date || Math.round(seen.minutes) !== m) continue;
      if (at.getTime() + minutes * MINUTE <= end.getTime()) out.set(at.getTime(), at);
    }
  }
  return [...out.values()].sort((a, b) => a.getTime() - b.getTime());
}

/** Можно ли человеку снаружи выбрать это время по срокам записи. */
const inTime = (rules: SlotRules, at: Date, now: number) => at.getTime() >= now + rules.notice * 60 * MINUTE && at.getTime() <= now + rules.ahead * 1440 * MINUTE;
const isAway = (p: Place, date: string) => !!p.away?.some(([from, until]) => date >= from && date <= until);

// ——— Часы из графика смен ———

interface Crew {
  people: Place[];
  /** Рабочее время каждого по опубликованному графику. */
  spans: Map<string, Span[]>;
}
/** Чьи смены открывают запись. people: только эти люди. null: часы записаны в правилах. */
async function crewOf(db: Db, r: Ready, people: Place[] | null, from: Date, to: Date): Promise<Crew | null> {
  if (!byShift(r.rules)) return null;
  const list = people ?? (await hosts(db, r));
  return { people: list, spans: await shiftsOf(db, list.map((p) => p.id), from, to, r.rules.roles?.length ? r.rules.roles : null) };
}
/** Кто на смене всю запись, с начала и до конца. */
const onDuty = (crew: Crew, at: number, minutes: number, date: string): Place[] =>
  crew.people.filter((p) => !isAway(p, date) && !!crew.spans.get(p.id)?.some((s) => s.from <= at && s.to >= at + minutes * MINUTE));
/** Начала записей по дням: от начала каждой смены, одна за другой. */
function startsOf(rules: SlotRules, crew: Crew, w: Workdays, minutes: number): Map<string, Date[]> {
  const all = new Set<number>();
  for (const spans of crew.spans.values()) for (const s of spans) for (let at = s.from; at + minutes * MINUTE <= s.to; at += stepOf(rules) * MINUTE) all.add(at);
  const days = Map.groupBy([...all].sort((a, b) => a - b).map((at) => new Date(at)), (at) => zoned(at, w.timezone).date);
  for (const date of days.keys()) if (closed(rules, date, w)) days.delete(date);
  return days;
}
/** Сколько записей идёт одновременно в самую загруженную минуту промежутка. */
function peak(list: Busy[], from: number, to: number): number {
  const near = list.filter((b) => b.starts_at.getTime() < to && b.ends_at.getTime() > from);
  return Math.max(0, ...[from, ...near.map((b) => b.starts_at.getTime()).filter((x) => x > from)].map((at) => near.filter((b) => b.starts_at.getTime() <= at && b.ends_at.getTime() > at).length));
}

export async function freeTimes(db: Db, f: FieldDef, near: FieldDef[], ask: FreeAsk): Promise<FreeTimes> {
  const w = await loadWorkdays(db);
  if (isStay(f)) return freeDays(db, f, near, ask, w);
  const ready = await readyRules(db, f, near);
  const { rules, by } = ready;
  const now = Date.now();
  const today = zoned(new Date(now), w.timezone).date;
  const last = nextDate(today, ask.outside ? rules.ahead : FAR);
  const service = await serviceOf(db, ready, ask.service, { strict: true });
  const { minutes, who: doers } = service;
  const able = (p: { id: string }) => !doers || doers.has(p.id);
  const everyone = await placesOf(db, ready);
  const all = everyone.filter(able);
  const open = !!by && ask.outside && isOpenLink(by);
  const choose = !!by && !open && (!ask.outside || (rules.choose && !(ask.nameless && by.type === 'user')));
  // Свои люди пишут, к кому запись, в соседнее поле: там видно только открытое им.
  const spots = choose && ask.outside ? all.map((p) => ({ id: p.id, name: p.name })) : [];
  const alone = (id: string): Place[] => [all.find((p) => p.id === id) ?? { id, spot: spotOf(ready, id), name: '', away: null }].filter(able);
  let places = all;
  if (ask.who && (choose || open)) places = ask.outside ? all.filter((p) => p.id === ask.who) : alone(ask.who);
  else if (ask.fixed && by) places = alone(ask.fixed);
  const who = places.length === 1 && places !== all ? places[0].id : null;
  const reply = { timezone: w.timezone, minutes, spots, who: choose || !ask.outside ? who : null };
  const why = minutes > DAY ? TOO_LONG() : ask.outside && !everyone.length ? tr('Сейчас записаться нельзя. Позвоните или напишите нам') : !doers ? null : !all.length ? NOBODY(service, ask.outside) : !places.length ? tr('В поле «{name}» выбран тот, кто этого не делает. Выберите другого', { name: by!.name }) : null;
  if (why) return { ...reply, days: [], next: null, why };
  // Дальше последнего дня записи смотреть нечего: 9999 год из адреса не должен попасть в расчёт.
  const first = [ask.from && ask.from > today ? ask.from : today, nextDate(last)].sort()[0];
  const until = [nextDate(first, WINDOW - 1), last].sort()[0];
  const range = [instant(first, '00:00', w.timezone), instant(nextDate(until), '00:00', w.timezone)];
  const crew = await crewOf(db, ready, by?.type === 'link' ? null : places, range[0], range[1]);
  const starts = crew && startsOf(rules, crew, w, minutes);
  // Строк хватает, а людей на смене меньше: тогда важны записи ко всем строкам сразу.
  const spread = !!crew && by?.type === 'link' && !rules.crowd;
  const length = (minutes + rules.gap) * MINUTE;
  const busy = await busyAt(db, [...places, ...(spread ? everyone : [])].map((p) => p.spot), range[0], new Date(range[1].getTime() + length), ask);
  const together = spread ? [...busy.values()].flat() : [];
  const days: FreeTimes['days'] = [];
  for (let date = first; date <= until; date = nextDate(date)) {
    const here = places.filter((p) => !isAway(p, date));
    const times = here.length ? (starts ? (starts.get(date) ?? []) : timesOf(rules, date, w, minutes)).filter((at) => {
      const t = at.getTime();
      if (ask.outside ? !inTime(rules, at, now) : t <= now) return false;
      const duty = crew && onDuty(crew, t, minutes, date);
      if (duty && (!duty.length || (spread && peak(together, t, t + length) >= duty.length))) return false;
      return (duty && by?.type !== 'link' ? duty : here).some((p) => !peak(busy.get(p.spot) ?? [], t, t + length));
    }) : [];
    if (times.length) days.push({ date, times: times.map((x) => x.toISOString()) });
  }
  return { ...reply, days, next: until < last ? nextDate(until) : null };
}

// ——— Сетка календаря ———

const USUAL = 30;
export interface Opening extends Pick<Agenda, 'timezone' | 'minutes' | 'gap' | 'open'> {
  /** null: записывают к строкам базы. Какие из них человеку открыты, знает тот, кто спрашивает. */
  places: Agenda['places'] | null;
  /** Место одно на всех. */
  queue: Spot | null;
  /** Записей сразу не больше, чем людей на смене: чьи это записи и часы каждого. */
  crew: { spots: Spot[]; duty: DayHours[] } | null;
}
/**
 * Часы приёма по дням и люди, которые принимают: те же, из кого выбирают свободное время. У поля без правил это рабочие часы компании.
 * sees: чей график человеку открыт. На будущее часы нужны каждому, кто записывает, а когда работал другой, он из календаря не узнает.
 */
export async function opening(db: Db, f: FieldDef, near: FieldDef[], from: string, until: string, sees: (ids: string[]) => Promise<Set<string>>): Promise<Opening> {
  const w = await loadWorkdays(db);
  const { timezone } = w;
  const today = zoned(new Date(), timezone).date;
  // Сломанные правила календарю не мешают: записи в нём стоят и без них.
  const ready = f.slot && !slotProblem(f, near) ? await readyRules(db, f, near) : null;
  const rules = ready?.rules;
  const days: string[] = [];
  for (let d = from; d <= until; d = nextDate(d)) if (!(rules ? closed(rules, d, w) : w.holidays.includes(d))) days.push(d);
  const byDay = (spans: Span[]): DayHours => {
    const out: DayHours = {};
    for (const p of spans.flatMap((s) => byDays(s.from, s.to, timezone))) if (days.includes(p.day)) (out[p.day] ??= []).push([p.from, p.to]);
    return out;
  };
  const moment = (d: string, time: string) => (time === '24:00' ? instant(nextDate(d), '00:00', timezone) : instant(d, time, timezone)).getTime();
  const byHours = (hours: Pick<SlotHours, 'days' | 'from' | 'to'>[]) => byDay(days.flatMap((d) => hours.filter((h) => h.days.includes(weekday(d))).map((h) => ({ from: moment(d, h.from), to: moment(d, h.to) }))));
  const work = byHours([w]);
  const usual = rules ? byHours(rules.hours) : work;
  const toPeople = !!ready && (toCrew(ready) || ready.by?.type === 'user');
  const people = toPeople ? await placesOf(db, ready) : [];
  const crew = ready && (await crewOf(db, ready, toPeople ? people : null, instant(from, '00:00', timezone), instant(nextDate(until), '00:00', timezone)));
  const open = from < today ? await sees((crew?.people ?? people).map((p) => p.id)) : null;
  const own = (p: Place): DayHours => {
    const mine = crew ? byDay(crew.spans.get(p.id) ?? []) : usual;
    return Object.fromEntries(days.flatMap((d) => { const on = d < today && !open?.has(p.id) ? (crew ? work : usual)[d] : isAway(p, d) ? undefined : mine[d]; return on ? [[d, on]] : []; }));
  };
  const duty = crew?.people.map(own) ?? [];
  const anyone = (): DayHours => Object.fromEntries(days.flatMap((d) => { const on = joined(duty.flatMap((x) => spansOf(x, d))); return on.length ? [[d, on.map((s): [number, number] => [s.from, s.to])]] : []; }));
  const plain = JSON.stringify(usual);
  const toRows = ready?.by?.type === 'link';
  return {
    timezone, minutes: rules?.minutes ?? USUAL, gap: rules?.gap ?? 0, open: crew ? anyone() : usual,
    places: toRows ? null : ready?.by ? people.map((p) => { const on = own(p); return { id: p.id, name: p.name, ...(crew || JSON.stringify(on) !== plain ? { open: on } : {}) }; }) : [],
    queue: ready && !ready.by && !crew ? spotOf(ready, '') : null,
    crew: crew && ready.by?.type !== 'user' && !rules!.crowd && until >= today ? { spots: (toRows ? await placesOf(db, ready) : crew.people).map((p) => p.spot), duty } : null,
  };
}
/** Сколько минут длятся записи этих строк. Занятость помнит настоящую длину, а прошедшей записи, которая время уже не держит, она считается по услуге. */
export async function lengthsOf(db: Db, f: FieldDef, near: FieldDef[], rows: { id: string; data: RowData }[]): Promise<Map<string, number>> {
  if (!rows.length || !f.slot || slotProblem(f, near)) return new Map();
  const { rules, service } = await readyRules(db, f, near);
  const held = new Map((await db<{ row_id: string; minutes: number }[]>`select row_id, minutes from slot_bookings where row_field = ${f.id} and row_id = any(${rows.map((r) => r.id)}::uuid[])`).map((x) => [x.row_id, x.minutes]));
  const chosen = (r: { data: RowData }) => (service && rules.serviceMinutes ? idsOf(r.data[service.id]) : []);
  const ids = [...new Set(rows.filter((r) => !held.has(r.id)).flatMap(chosen))];
  const long = ids.length ? await db<{ id: string; long: Json }[]>`select id, data -> ${rules.serviceMinutes!} as long from rows where id = any(${ids}::uuid[])` : [];
  return new Map(rows.map((r) => [r.id, held.get(r.id) ?? Math.min(together(long, chosen(r), rules.minutes), DAY)]));
}

// ——— Занять время ———

/** Кто держит время: заявка, строка базы или строка, которую записала заявка. */
export interface SlotOwner {
  requestId?: string | null;
  rowId?: string | null;
  /** Создаётся строка, id у неё ещё нет. Без пометки время считалось бы ответом в форме заявки. */
  newRow?: boolean;
}
/** Что занять и где. */
interface Plan {
  by: FieldDef | undefined;
  /** Подходящие места по порядку: достанется первое свободное. */
  places: Place[];
  at: Date;
  /** Когда место снова свободно, вместе с перерывом. */
  ends: Date;
  /** Сама запись, без перерыва. */
  minutes: number;
  /** Остальные колонки slot_bookings: по ним занятость считают заново, когда меняются смены, услуга или часовой пояс. */
  about: Partial<Ordered> & { shift?: boolean; from_day?: string; free_day?: string };
  /** Чья запись держится на графике смен. */
  duty?: (spot: Spot) => boolean;
  /** Что сказать, когда всё занято. */
  busy: string;
}
interface Claim extends Omit<Plan, 'by' | 'places' | 'busy' | 'duty'> {
  field: FieldDef;
  spot: Spot;
  /** Это же время уже держит заявка, которая пишет строку: второй раз его не занимаем. */
  adopt: string | null;
}
type ClaimAsk = {
  fields: FieldDef[]; before: RowData; data: RowData; raw?: RowData; outside: boolean; nameless?: boolean; owner: SlotOwner;
  /** Строка уже записана такой, какая есть: импорт, возврат из корзины, новые правила поля. Кто делает услугу, в ней не проверяется. */
  settled?: boolean;
  /** Занятость считают заново по новым правилам. Прежняя запись этой строки. null: раньше строка ничего не занимала. */
  was?: Held | null;
};
/** Запись, которая уже стоит. */
interface Held extends Busy, Ordered {
  spot: Spot;
  minutes: number;
  row_id: string | null;
}
/** Дальше не считаются соседние дни: после 9999 года дата уже не помещается в свой вид. */
const LAST_DAY = Date.UTC(9990, 0);
const alike = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Запись осталась прежней: ни она сама, ни то, от чего она зависит, не менялось. */
const untouched = (f: FieldDef, fields: FieldDef[], before: RowData, data: RowData): boolean => [f.id, ...bookedWith(f).filter((id) => fields.some((x) => x.id === id))].every((id) => alike(before[id], data[id]));
/** Есть ли в строке всё, без чего занимать нечего. */
export const bookable = (f: FieldDef, data: RowData): boolean => [f.id, f.slot?.by, f.stay?.by, f.stay?.until].every((id) => !id || !isEmpty(data[id]));

/** Эта заявка и те, что её запустили: время мог занять клиент в основной, а строку пишет вложенная. */
async function chainOf(db: Db, requestId: string | null | undefined): Promise<string[]> {
  if (!requestId) return [];
  return (await db<{ id: string }[]>`with recursive up as (select id, parent_id from requests where id = ${requestId} union select r.id, r.parent_id from requests r join up on r.id = up.parent_id) select id from up`).map((r) => r.id);
}

/**
 * Сколько длится запись в строке. Заявка уже держит это время, а строку пишет процесс: строка получает его целиком, даже если услугу в неё не перенесли.
 * И дальше, пока услуга в строке не названа, её помнит занятость: запись, которую переносят, короче от этого не станет. until: до какого времени место уже занято этой же записью.
 */
async function orderOf(db: Db, f: FieldDef, ready: Ready, o: ClaimAsk, at: Date, chain: string[]): Promise<Service & { named: boolean; held?: Held; until?: Date }> {
  const { service, by } = ready;
  const value = service && o.data[service.id];
  const own = await serviceOf(db, ready, value, { hold: true, strict: !o.settled });
  const rows = own.about.service_rows ?? [];
  const named = rows.length > 0;
  if (!o.owner.rowId && !(o.owner.newRow && chain.length)) return { ...own, named };
  const spot = by && !isEmpty(o.data[by.id]) ? spotOf(ready, idOf(o.data[by.id])!) : null;
  const [held] = o.was !== undefined ? [o.was] : await db<Held[]>`select spot, starts_at, ends_at, minutes, service_rows, service_field, usual, row_id from slot_bookings
    where (row_id is null and request_id = any(${chain}::uuid[]) and starts_at = ${at}) or (row_id = ${o.owner.rowId ?? null} and row_field = ${f.id}) order by row_id nulls first, (spot is not distinct from ${spot}) desc limit 1`;
  if (!held) return { ...own, named };
  const [before, asked] = [held.service_rows ?? [], !held.row_id];
  const same = rows.length === before.length && rows.every((id) => before.includes(id));
  // Услугу убрали из строки, или по новым правилам она ни на что не влияет, хотя в строке стоит.
  const dropped = !named && !asked && ((!!service && !alike(o.before[service.id], value) && o.was === undefined) || !before.length || before.some((id) => Object.values(o.data).flat().includes(id)));
  if (dropped || (named && !(asked && same))) return { ...own, named, held };
  const still = held.starts_at.getTime() === at.getTime();
  const { who } = named ? own : await serviceOf(db, ready, before);
  return { who, about: { service_rows: held.service_rows, service_field: held.service_field, usual: held.usual }, minutes: still ? held.minutes : await lastsNow(db, held), named, held, ...(asked ? { until: held.ends_at } : {}) };
}

/** Время с длительностью выбранной услуги и те, кто в это время принимает. null: держать нечего. */
async function planTime(db: Db, f: FieldDef, o: ClaimAsk, w: Workdays, chain: string[], mine: ReturnType<Db>): Promise<Plan | null> {
  const at = new Date(String(o.data[f.id]));
  const ready = await readyRules(db, f, o.fields);
  const { rules, by } = ready;
  const { date } = zoned(at, w.timezone);
  const never = () => taken(f, tr('На это время записаться нельзя. Выберите другое из списка'));
  if (at.getTime() > LAST_DAY) throw never();
  const moved = (x: FieldDef | undefined) => !!x && !alike(o.before[x.id], o.data[x.id]);
  const service = await orderOf(db, f, ready, o, at, chain);
  const { who: doers, held } = service;
  const again = o.was !== undefined;
  if (service.minutes > DAY && !again) throw taken(f, TOO_LONG());
  const minutes = Math.min(service.minutes, DAY);
  const able = (p: { id: string }) => !doers || (o.settled && !again) || doers.has(p.id);
  // Человек снаружи поля «к кому» обычно не видит: там стоит только то, что решили раньше. Свой выбор он присылает вместе со временем, а если поле ему открыто, то в нём.
  const now = by ? idOf(o.data[by.id]) : null;
  const pick = !by || !o.outside ? null : isOpenLink(by) ? (moved(by) ? now : null) : rules.choose && !(o.nameless && by.type === 'user') ? slotPick(o.raw?.[f.id]) : null;
  const wanted = pick ?? (by ? now : toCrew(ready) ? null : '');
  if (doers && !o.settled && service.named && wanted && !able({ id: wanted }) && (pick || moved(by) || moved(ready.service))) {
    const names = o.outside || by!.type !== 'user' ? '' : (await placesOf(db, ready)).filter(able).map((p) => p.name).join(', ');
    const text = names ? tr('В поле «{name}» выбран тот, кто этого не делает. Это делают: {list}', { name: by!.name, list: names }) : tr('В поле «{name}» выбран тот, кто этого не делает. Выберите другого', { name: by!.name });
    throw new AppError(400, 'taken', text, { [o.outside && !isOpenLink(by!) ? f.id : by!.id]: tr('Выберите другого') });
  }
  const ends = service.until ?? new Date(at.getTime() + (minutes + rules.gap) * MINUTE);
  const crew = await crewOf(db, ready, null, at, ends);
  if (crew && by?.type !== 'link') crew.people = crew.people.filter((p) => ((!!wanted && !service.named) || able(p)) && (!wanted || p.id === wanted));
  if (o.outside && (!inTime(rules, at, Date.now()) || !(crew ? (startsOf(rules, crew, w, minutes).get(date) ?? []) : timesOf(rules, date, w, minutes)).some((t) => t.getTime() === at.getTime()))) throw never();
  // Прошедшее записывают для истории: занимать его уже незачем.
  if (at.getTime() + minutes * MINUTE <= Date.now()) return null;
  const duty = crew && onDuty(crew, at.getTime(), minutes, date);
  if (duty && !duty.length && o.outside) throw never();
  const time = momentText(at, w.timezone);
  // Одна очередь на всех, кому «всё равно к кому»: иначе двое держали бы замки друг друга. Люди на смене общие для всех полей, поэтому и очередь к ним одна.
  if (wanted === null || (duty && by?.type === 'link')) await db`select pg_advisory_xact_lock(hashtextextended(${duty ? CREW : `slots:${ready.queue}`}, 940))`;
  let places: Place[];
  if (duty && wanted === null && by?.type !== 'link' && !duty.length) {
    // Своим людям можно записать и вне графика, но не наугад: к кому, решают они. Общая очередь примет одного.
    if (by) throw taken(f, tr('На {time} никого нет на смене. Выберите другое время или того, к кому запись', { time }));
    places = [{ id: '', spot: `field:${ready.queue}`, name: '', away: null }];
  } else if (wanted === null || pick) {
    const all = (duty && by?.type !== 'link' ? duty : await placesOf(db, ready)).filter((p) => able(p) && !isAway(p, date) && (wanted === null || p.id === wanted));
    if (doers && wanted === null && !all.length && !again) throw taken(f, NOBODY(service, o.outside));
    const load = new Map((await db<{ spot: string; n: number }[]>`select spot, count(*)::int as n from slot_bookings where spot = any(${all.map((p) => p.spot)}) and starts_at >= ${instant(date, '00:00', w.timezone)} and starts_at < ${instant(nextDate(date), '00:00', w.timezone)} group by spot`).map((x) => [x.spot, x.n]));
    places = all.sort((a, b) => (load.get(a.spot) ?? 0) - (load.get(b.spot) ?? 0) || (a.id < b.id ? -1 : 1));
  } else places = [{ id: wanted, spot: spotOf(ready, wanted), name: '', away: null }];
  if (duty?.length && by?.type === 'link' && !rules.crowd && !again) {
    const others = await db<Busy[]>`select starts_at, ends_at from slot_bookings where spot = any(${(await placesOf(db, ready)).map((p) => p.spot)}) and starts_at < ${ends} and ends_at > ${at} and not ${mine}
      and not (row_id is null and request_id is not null and request_id = any(${chain}::uuid[]) and starts_at = ${at})`;
    if (peak(others, at.getTime(), ends.getTime()) >= duty.length) throw taken(f, o.outside ? tr('Это время только что заняли. Выберите другое') : tr('На {time} записей уже столько, сколько людей на смене. Выберите другое время', { time }));
  }
  if (wanted === null && held && (again || !held.row_id) && held.spot.startsWith(by?.type === 'link' ? 'row:' : 'user:')) {
    // Время уже держит эта же запись или заявка, которая пишет строку: оно остаётся за тем же человеком или местом. По новым правилам он может и не подойти, тогда сначала ищут другого.
    const [here, others]: Place[][] = [[{ id: held.spot.slice(held.spot.indexOf(':') + 1), spot: held.spot, name: '', away: null }], places.filter((p) => p.spot !== held.spot)];
    places = again && others.length === places.length ? [...others, ...here] : [...here, ...others];
  }
  const same = alike(o.before[f.id], o.data[f.id]);
  return {
    by, places, at, ends, minutes, about: service.about,
    duty: (spot) => !!duty && (by?.type === 'link' ? duty.length > 0 : duty.some((p) => p.spot === spot)),
    // Время не трогали, а выбрали услугу подлиннее: дело не в начале, а в том, что рядом уже кто-то записан.
    busy: o.outside ? tr('Это время только что заняли. Выберите другое') : same && moved(ready.service) ? tr('Теперь запись длится {n} {n|минуту|минуты|минут}, а рядом с {time} столько свободного времени нет. Выберите другое', { n: minutes, time }) : tr('{time} уже занято. Выберите другое время', { time }),
  };
}

/** Запись, которая мешает новой. */
interface Near {
  id: string;
  starts_at: Date;
  row_id: string | null;
  row_field: string | null;
  request_id: string | null;
  request_field: string | null;
}
/** Одна запись держит одно место. Выбрали два, а занялось бы только первое, и второе тут же записали бы другому. */
function needOne(f: FieldDef, o: ClaimAsk): void {
  const by = o.fields.find((x) => x.id === (f.slot?.by ?? f.stay?.by));
  if (o.settled || by?.type !== 'link' || idsOf(o.data[by.id]).length < 2) return;
  // Процесс, который сам пишет такие строки, работал и раньше: занято в них первое место, и останавливать его из-за этого нельзя.
  if (isSlot(f) && o.owner.requestId && (o.owner.rowId || o.owner.newRow)) return;
  throw bad(isStay(f) ? tr('В поле «{name}» выбрано несколько, а одна бронь держит что-то одно. Оставьте одно, а для остальных сделайте отдельные брони', { name: by.name })
    : tr('В поле «{name}» выбрано несколько, а одна запись держит что-то одно. Оставьте одно, а для остальных сделайте отдельные записи', { name: by.name }), { [by.id]: tr('Оставьте что-то одно') });
}

/**
 * Проверяет выбранное время или дни и берёт замок на место до конца транзакции. Сами они запишутся в keepSlots, когда известна строка.
 * raw: то, что прислал человек снаружи, вместе с его выбором «к кому». Если «к кому» не выбрано, запись достаётся самому свободному в этот день.
 */
export async function claimSlots(db: Db, o: ClaimAsk): Promise<{ data: RowData; claims: Claim[] }> {
  const claims: Claim[] = [];
  let { data } = o;
  const booked = o.fields.filter(isBooked);
  // Старую запись правка соседних полей не проверяет заново.
  if (!booked.some((f) => !isEmpty(data[f.id]) && !untouched(f, o.fields, o.before, data))) return { data, claims };
  const w = await loadWorkdays(db);
  const chain = await chainOf(db, o.owner.requestId);
  for (const f of booked) {
    if (isEmpty(data[f.id]) || untouched(f, o.fields, o.before, data)) continue;
    needOne(f, { ...o, data });
    const mine = o.owner.rowId ? db`(row_id is not distinct from ${o.owner.rowId}::uuid and row_field is not distinct from ${f.id}::text)`
      : o.owner.requestId && !o.owner.newRow ? db`(request_id is not distinct from ${o.owner.requestId}::uuid and request_field is not distinct from ${f.id}::text)`
      : db`false`;
    /** Это время отпускает то же самое сохранение: соседнее поле строки или формы переносят вместе с этим. */
    const leaves = (b: Near) => {
      const id = o.owner.rowId ? b.row_id === o.owner.rowId && b.row_field : !o.owner.newRow && !b.row_id && b.request_id === o.owner.requestId && b.request_field;
      const x = booked.find((y) => y.id === id);
      return !!x && (isEmpty(data[x.id]) || !untouched(x, o.fields, o.before, data));
    };
    const plan: Plan | null = isStay(f) ? await planStay(db, f, o.fields, { ...o, data }, w) : await planTime(db, f, { ...o, data }, w, chain, mine as never);
    if (!plan) continue;
    const { by, places: all, busy, duty, ...rest } = plan;
    let places = all;
    if (plan.places.length > 1 && isStay(f) && chain.length && (o.owner.rowId || o.owner.newRow)) {
      // Место в строку не перенесли, а заявка его уже держит: строке достаётся оно, а не первое свободное.
      const [held] = await db<{ spot: Spot }[]>`select spot from slot_bookings where request_id = any(${chain}::uuid[]) and row_id is null and starts_at = ${plan.at} and ends_at = ${plan.ends} limit 1`;
      places = places.toSorted((a, b) => Number(b.spot === held?.spot) - Number(a.spot === held?.spot));
    }
    let found: { place: Place; adopt: string | null } | null = null;
    /** Место занимает другое поле этой же строки или формы: никто ничего не перехватил. */
    let own: FieldDef | undefined;
    for (const place of places) {
      const twin = claims.find((c) => c.spot === place.spot && c.at < plan.ends && c.ends > plan.at);
      if (twin) {
        own = twin.field;
        continue;
      }
      await db`select pg_advisory_xact_lock(hashtextextended(${place.spot}, 941))`;
      const near = (await db<Near[]>`select id, starts_at, row_id, row_field, request_id, request_field from slot_bookings where spot = ${place.spot} and starts_at < ${plan.ends} and ends_at > ${plan.at} and not ${mine}`).filter((b) => !leaves(b));
      const same = near.find((b) => o.owner.requestId && b.starts_at.getTime() === plan.at.getTime() && !b.row_id && b.request_id && chain.includes(b.request_id));
      if (near.length > (same ? 1 : 0)) {
        const beside = o.owner.rowId && near.find((b) => b.row_id === o.owner.rowId)?.row_field;
        own = o.fields.find((x) => x.id === beside) ?? own;
        continue;
      }
      found = { place, adopt: same?.id ?? null };
      break;
    }
    if (!found && own) throw taken(f, tr('«{name}» пересекается с «{other}» в этой же записи. Выберите для них разное время', { name: f.name, other: own.name }));
    if (!found) throw taken(f, busy);
    if (by && idOf(data[by.id]) !== found.place.id) data = { ...data, [by.id]: by.type === 'link' ? [found.place.id] : found.place.id };
    const { spot } = found.place;
    claims.push({ field: f, spot, adopt: found.adopt, ...rest, about: { ...rest.about, shift: !!duty?.(spot) } });
  }
  return { data, claims };
}

/** Записывает занятое время и отпускает прежнее. Вызывать в той же транзакции, что и claimSlots. */
export async function keepSlots(db: Db, o: { fields: FieldDef[]; before: RowData; data: RowData; owner: SlotOwner }, claims: Claim[]): Promise<void> {
  const { rowId, requestId } = o.owner;
  const ready: { claim: Claim; from?: { request_id: string | null; request_field: string | null } }[] = [];
  // Сначала отпускаем всё прежнее: два поля одной строки могли поменяться временем.
  for (const f of o.fields.filter(isBooked)) {
    const claim = claims.find((c) => c.field === f);
    if (!claim && !isEmpty(o.data[f.id]) && untouched(f, o.fields, o.before, o.data)) continue;
    // Строку переносят, а заявка, из которой она появилась, продолжает знать свою запись: клиент видит её новое время.
    let from: { request_id: string | null; request_field: string | null } | undefined;
    if (rowId) [from] = await db<{ request_id: string | null; request_field: string | null }[]>`delete from slot_bookings where row_id = ${rowId} and row_field = ${f.id} returning request_id, request_field`;
    else if (requestId) {
      // Строка базы ещё держит прежнее время: его отпустит она сама, когда процесс её поправит.
      await db`delete from slot_bookings where request_id = ${requestId} and request_field = ${f.id} and row_id is null`;
      await db`update slot_bookings set request_id = null, request_field = null where request_id = ${requestId} and request_field = ${f.id}`;
    }
    if (claim) ready.push({ claim, from });
  }
  for (const { claim, from } of ready) {
    const { field: f, at: starts_at, ends: ends_at, minutes, about } = claim;
    // Строка могла уточнить услугу: занятость берётся её, а не та, что была в форме.
    if (claim.adopt) await db`update slot_bookings set ${db({ row_id: rowId ?? null, row_field: rowId ? f.id : null, ends_at, minutes, ...about })} where id = ${claim.adopt}`;
    else {
      await db`insert into slot_bookings ${db({
        spot: claim.spot, starts_at, ends_at, minutes, ...about, firm: true, ...(rowId ? { row_id: rowId, row_field: f.id, ...(from?.request_id ? from : {}) } : { request_id: requestId ?? null, request_field: f.id }),
      })}`;
    }
  }
}

// ——— Услугу поправили ———

/** У этих строк поменялись значения. Если от их минут зависят будущие записи, занятость посчитается заново отдельной транзакцией: своя держит замок на строку, а ждать ещё и места ей нельзя. */
export async function serviceChanged(db: Db, rowIds: string[]): Promise<void> {
  if (rowIds.length && (await db`select 1 from slot_bookings where service_rows && ${rowIds}::uuid[] and service_field is not null and ends_at > now() limit 1`).length) await emit(db, 'slots_service', { rowIds });
}
/** Будущие записи становятся длиннее или короче вместе с услугой. Если рядом уже кто-то записан, запись остаётся прежней длины: второго человека из-за этого не двигают. */
on('slots_service', async (tx, e: { rowIds: string[] }) => {
  const list = await tx<(Held & { id: string })[]>`select id, spot, starts_at, ends_at, minutes, service_rows, service_field, usual from slot_bookings where service_rows && ${e.rowIds}::uuid[] and service_field is not null and ends_at > now() order by spot, starts_at, id`;
  for (const b of list) {
    await tx`select pg_advisory_xact_lock(hashtextextended(${b.spot}, 941))`;
    const minutes = await lastsNow(tx, b);
    if (minutes === b.minutes || minutes > DAY) continue;
    const ends = new Date(b.ends_at.getTime() + (minutes - b.minutes) * MINUTE);
    if (minutes > b.minutes && (await tx`select 1 from slot_bookings where spot = ${b.spot} and id <> ${b.id} and starts_at < ${ends} and ends_at > ${b.starts_at} limit 1`).length) continue;
    // Пока ждали замок, запись могли перенести или отменить.
    await tx`update slot_bookings set ends_at = ${ends}, minutes = ${minutes} where id = ${b.id} and spot = ${b.spot} and starts_at = ${b.starts_at} and ends_at = ${b.ends_at}`;
  }
});

// ——— Смены изменились ———

/** Запись, к которой после правки графика некому прийти на смену. Время она держит по-прежнему. */
export interface LostSlot {
  at: Date;
  requestId: string | null;
  rowId: string | null;
  /** К кому записывались. null: к любому, кто на смене, или к строке базы. */
  userId: string | null;
}
type Kept = Held & { id: string; request_id: string | null; request_field: string | null; row_field: string | null; lost_at: Date | null; base_id: string | null; process_id: string | null; version: number | null };

/** Услуга, которую занятость не помнит: записались раньше, чем в правилах спросили, кто её делает. */
async function chosenIn(db: Db, b: Kept, service: FieldDef | undefined): Promise<Json | undefined> {
  if (!service) return undefined;
  const [r] = b.row_id ? await db<{ v: Json }[]>`select data -> ${service.id} as v from rows where id = ${b.row_id}` : await db<{ v: Json }[]>`select data -> ${service.id} as v from requests where id = ${b.request_id}`;
  return r?.v;
}
/**
 * Сверяет записи по сменам с опубликованным графиком. Записанные к любому переходят к тому, кто на смене и свободен.
 * Остальные, у кого сотрудника не стало, возвращаются один раз: о них нужно сказать людям. formOf: поля заявки, среди которых записано время.
 */
export async function recheckSlots(db: Db, formOf: (processId: string, version: number) => Promise<FieldDef[]>): Promise<LostSlot[]> {
  if (!(await db`select 1 from slot_bookings where shift and starts_at > now() limit 1`).length) return [];
  await db`select pg_advisory_xact_lock(hashtextextended(${CREW}, 940))`;
  const w = await loadWorkdays(db);
  const list = await db<Kept[]>`select b.id, b.spot, b.starts_at, b.ends_at, b.minutes, b.service_rows, b.request_id, b.request_field, b.row_id, b.row_field, b.lost_at, r.base_id, q.process_id, q.version
    from slot_bookings b left join rows r on r.id = b.row_id left join requests q on q.id = b.request_id where b.shift and b.starts_at > now() order by b.starts_at, b.created_at, b.id`;
  const out: LostSlot[] = [];
  const set = (b: Kept, values: { spot?: Spot; lost_at?: Date | null; shift?: boolean }) => db`update slot_bookings set ${db(values)} where id = ${b.id}`;
  for (const group of Map.groupBy(list, (b) => (b.row_field ? `${b.base_id}:${b.row_field}` : `${b.process_id}:${b.version}:${b.request_field}`)).values()) {
    const [first] = group;
    const near = first.row_field ? await loadFields(db, first.base_id!) : await formOf(first.process_id!, first.version!);
    const field = near.find((x) => x.id === (first.row_field ?? first.request_field));
    // Правила поля успели поменять: на графике эти записи больше не держатся.
    const ready = field && isSlot(field) && !slotProblem(field, near) ? await readyRules(db, field, near).catch(() => null) : null;
    const crew = ready && (await crewOf(db, ready, null, first.starts_at, group.at(-1)!.ends_at));
    if (!ready || !crew) {
      for (const b of group) await set(b, { shift: false, lost_at: null });
      continue;
    }
    const toRow = ready.by?.type === 'link';
    const kept: Busy[] = [];
    for (const b of group) {
      const duty = onDuty(crew, b.starts_at.getTime(), b.minutes, zoned(b.starts_at, w.timezone).date);
      let fine = toRow ? duty.length > 0 && (!!ready.rules.crowd || peak(kept, b.starts_at.getTime(), b.ends_at.getTime()) < duty.length) : duty.some((p) => p.spot === b.spot);
      if (!fine && toCrew(ready) && duty.length) {
        const { who } = await serviceOf(db, ready, b.service_rows ?? (await chosenIn(db, b, ready.service)));
        let next: Place | undefined;
        for (const p of duty.filter((x) => !who || who.has(x.id))) {
          await db`select pg_advisory_xact_lock(hashtextextended(${p.spot}, 941))`;
          if ((await db`select 1 from slot_bookings where spot = ${p.spot} and starts_at < ${b.ends_at} and ends_at > ${b.starts_at} limit 1`).length) continue;
          next = p;
          break;
        }
        if (next) await set(b, { spot: next.spot, lost_at: null });
        fine = !!next;
      } else if (fine && b.lost_at) await set(b, { lost_at: null });
      if (fine) kept.push(b);
      else if (!b.lost_at) {
        await set(b, { lost_at: new Date() });
        out.push({ at: b.starts_at, requestId: b.request_id, rowId: b.row_id, userId: ready.by?.type === 'user' ? b.spot.slice('user:'.length) : null });
      }
    }
  }
  return out;
}

/** Строку удалили или заявка не состоялась: время снова свободно. Время, которое держит ещё и строка базы, заявка не отпускает. */
export async function dropSlots(db: Db, owner: SlotOwner & { baseId?: string }): Promise<void> {
  if (owner.baseId) await db`delete from slot_bookings b using rows r where r.id = b.row_id and r.base_id = ${owner.baseId} and (b.starts_at > now() or (b.from_day is not null and b.ends_at > now()))`;
  else if (owner.rowId) await db`delete from slot_bookings where row_id = ${owner.rowId}`;
  else if (owner.requestId) await db`delete from slot_bookings where request_id = ${owner.requestId} and row_id is null`;
}

// ——— Карточки места или услуги объединили ———

/** Что переехало к главной карточке. both: в записи стояли обе услуги. */
export interface MovedSlots {
  spots: string[];
  services: { id: string; both: boolean }[];
}
const holdSpots = async (db: Db, ...ids: string[]) => {
  for (const id of ids.sort()) await db`select pg_advisory_xact_lock(hashtextextended(${`row:${id}`}, 941))`;
};
/** Занятость второй карточки переходит к главной: иначе ссылки в записях вели бы на главную, а дни у неё были бы свободны. Обе заняты на одно время: кому уступать, решает человек. */
export async function joinSlots(db: Db, from: { id: string; no: number }, to: { id: string; no: number }): Promise<MovedSlots> {
  await holdSpots(db, from.id, to.id);
  const [a, b] = [`row:${from.id}`, `row:${to.id}`];
  const [clash] = await db<{ starts_at: Date; from_day: string | null }[]>`select x.starts_at, x.from_day::text from slot_bookings x join slot_bookings y on y.spot = ${b} and y.starts_at < x.ends_at and y.ends_at > x.starts_at where x.spot = ${a} and least(x.ends_at, y.ends_at) > now() order by x.starts_at limit 1`;
  if (clash) {
    const time = clash.from_day ? dateText(clash.from_day) : momentText(clash.starts_at, (await loadWorkdays(db)).timezone);
    throw conflict(tr('К строкам № {a} и № {b} записаны на одни и те же дни или часы: {time}. Сначала перенесите или отмените одну из записей', { a: String(to.no), b: String(from.no), time }));
  }
  // Прошедшие записи могли и пересечься: такие остаются на прежнем месте, они уже никому не мешают.
  const spots = await db<{ id: string }[]>`update slot_bookings x set spot = ${b} where spot = ${a} and not exists (select 1 from slot_bookings y where y.spot = ${b} and y.starts_at < x.ends_at and y.ends_at > x.starts_at) returning id`;
  const found = await db<{ id: string; both: boolean }[]>`select id, ${to.id}::uuid = any(service_rows) as both from slot_bookings where service_rows && ${[from.id]}::uuid[] order by id for update`;
  const services = found.map(({ id, both }) => ({ id, both }));
  for (const x of services) await db`update slot_bookings set service_rows = ${x.both ? db`array_remove(service_rows, ${from.id}::uuid)` : db`array_replace(service_rows, ${from.id}::uuid, ${to.id}::uuid)`} where id = ${x.id}`;
  await serviceChanged(db, [to.id]);
  return { spots: spots.map((x) => x.id), services };
}
/** Объединение отменили. Запись, которую с тех пор перенесли, уже другая: она остаётся где стоит. */
export async function splitSlots(db: Db, fromId: string, toId: string, moved: MovedSlots | undefined): Promise<void> {
  if (!moved) return;
  await holdSpots(db, fromId, toId);
  const [a, b] = [`row:${fromId}`, `row:${toId}`];
  await db`update slot_bookings x set spot = ${a} where id = any(${moved.spots}::uuid[]) and spot = ${b} and not exists (select 1 from slot_bookings y where y.spot = ${a} and y.starts_at < x.ends_at and y.ends_at > x.starts_at)`;
  for (const x of moved.services) await db`update slot_bookings set service_rows = ${x.both ? db`array_append(service_rows, ${fromId}::uuid)` : db`array_replace(service_rows, ${toId}::uuid, ${fromId}::uuid)`} where id = ${x.id} and ${toId}::uuid = any(service_rows)`;
  await serviceChanged(db, [fromId, toId]);
}

// ——— Правила поля изменились ———

/** Правила, от которых зависит, что уже занято. Часы, сроки, отмена и выбор касаются только новых записей: стоящие из-за них не пересчитываются. */
export const holding = ({ slot: s, stay }: FieldDef): string =>
  JSON.stringify([s && [s.by, s.roles, s.service, s.serviceMinutes, s.serviceWho, s.minutes, s.gap, byShift(s), s.team], stay && [stay.by, stay.until, stay.turn]]);

/**
 * У поля базы сменились правила: занятость будущих записей считается заново. Стоящая запись времени не теряет: не помещается по новым правилам, значит остаётся прежней длины,
 * а если мешает и она, держит всё до соседа. Двое на одну минуту к одному человеку: время за тем, кто занимал его раньше. Возвращает, скольким записям места не хватило.
 */
export async function rebuildSlots(db: Db, baseId: string, fieldId: string): Promise<number> {
  type Known = Held & { id: string; row_id: string; request_id: string | null; request_field: string | null; lost_at: Date | null; created_at: Date };
  const fields = await loadFields(db, baseId);
  const f = fields.find((x) => x.id === fieldId);
  // Бронь, которая уже идёт, держит место и дальше, поэтому считается заново вместе с будущими.
  const known = new Map((await db<Known[]>`delete from slot_bookings where row_field = ${fieldId} and (starts_at > now() or (from_day is not null and ends_at > now())) returning *`).map((x) => [x.row_id, x]));
  if (!f || !isBooked(f) || (f.slot ? slotProblem(f, fields) : stayProblem(f, fields))) return 0;
  const w = await loadWorkdays(db);
  const ahead = f.stay ? db`data ->> ${f.stay.until} >= ${zoned(new Date(), w.timezone).date}` : db`data ->> ${fieldId} > ${new Date().toISOString()}`;
  const rows = await db<{ id: string; data: RowData }[]>`select id, data from rows where base_id = ${baseId} and deleted_at is null and ${ahead} order by created_at, id`;
  const near = fields.filter((x) => x === f || bookedWith(f).includes(x.id)).map((x) => (x === f ? x : { ...x, slot: undefined, stay: undefined }));
  const list: { rowId: string; was: Known | null; plan: Plan }[] = [];
  for (const r of rows) {
    if (!bookable(f, r.data)) continue;
    const was = known.get(r.id) ?? null;
    const o: ClaimAsk = { fields: near, before: {}, data: r.data, outside: false, owner: { rowId: r.id }, settled: true, was };
    const plan: Plan | null = await (isStay(f) ? planStay(db, f, near, o, w) : planTime(db, f, o, w, [], db`false` as never)).catch((e) => {
      if (e instanceof AppError && e.code === 'taken') return null;
      throw e;
    });
    if (plan) list.push({ rowId: r.id, was, plan });
  }
  if (!list.length) return 0;
  const spots = [...new Set(list.flatMap((x) => x.plan.places.map((p) => p.spot)))].sort();
  for (const spot of spots) await db`select pg_advisory_xact_lock(hashtextextended(${spot}, 941))`;
  /** Чужие записи на тех же местах: из других полей, процессов и те, что уже начались. */
  const others = Map.groupBy(await db<(Busy & { spot: Spot })[]>`select spot, starts_at, ends_at from slot_bookings where spot = any(${spots}) and ends_at > now()`, (b) => b.spot);
  const kept = new Map<Spot, typeof list>();
  let tight = 0;
  for (const x of list.toSorted((a, b) => Number(!a.was) - Number(!b.was))) {
    const { at, ends, places } = x.plan;
    const mine = (spot: Spot) => kept.get(spot) ?? [];
    const free = (spot: Spot) => !(others.get(spot) ?? []).some((b) => b.starts_at <= at && b.ends_at > at) && !mine(spot).some((y) => y.plan.at.getTime() === at.getTime());
    const roomy = (spot: Spot) => !(others.get(spot) ?? []).some((b) => b.starts_at < ends && b.ends_at > at) && !mine(spot).some((y) => y.plan.at < ends && y.plan.ends > at);
    const place = places.slice(0, 1).find((p) => p.spot === x.was?.spot && free(p.spot)) ?? places.find((p) => roomy(p.spot)) ?? places.find((p) => free(p.spot));
    if (place) kept.set(place.spot, [...mine(place.spot), x]);
    else tight++;
  }
  // Дни самой брони остаются настоящими, даже если место она держит не до конца: их видит клиент.
  for (const [spot, here] of kept) {
    const starts = [...(others.get(spot) ?? []).map((b) => b.starts_at.getTime()), ...here.map((x) => x.plan.at.getTime())].sort((a, b) => a - b);
    for (const { rowId, was, plan } of here) {
      const { at, about } = plan;
      let { ends, minutes } = plan;
      const next = starts.find((x) => x > at.getTime());
      if (next && ends.getTime() > next) {
        tight++;
        const old = was && was.ends_at > at ? was : null;
        ends = new Date(Math.min(next, ends.getTime(), old?.ends_at.getTime() ?? Infinity));
        minutes = Math.max(1, Math.min(minutes, old?.minutes ?? Infinity, Math.floor((ends.getTime() - at.getTime()) / MINUTE)));
      }
      const shift = !!plan.duty?.(spot);
      await db`insert into slot_bookings ${db({
        ...(was ? { id: was.id, created_at: was.created_at, request_id: was.request_id, request_field: was.request_field } : {}), spot, starts_at: at, ends_at: ends, minutes, ...NO_SERVICE, ...about,
        shift, lost_at: (shift && was?.lost_at) || null, row_id: rowId, row_field: fieldId, firm: true,
      })}`;
    }
  }
  return tight;
}
