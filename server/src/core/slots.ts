// Запись на время: что свободно, кто занял и как двое не займут одно и то же.
// Занятость лежит в slot_bookings. Само время хранится в поле как обычные дата и время, поэтому календарь, отчёты и старт по дате о записи ничего не знают.
import { limitsPeople } from '@crm/shared/choose';
import { coverValue, isDyn, isEmpty, isGroup, toHuman, type Condition, type FieldDef, type Filter, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { byShift, isSlot, sameSlot, slotPick, slotProblem, type FreeTimes, type SlotRules, type Spot } from '@crm/shared/slots';
import type { Db } from '../db.ts';
import { instant, loadWorkdays, minutesOf, momentText, nextDate, weekday, zoned, type Span, type Workdays } from '../modules/engine/time.ts';
import { shiftsOf } from '../modules/shifts/duty.ts';
import { loadFields } from './base-fields.ts';
import { boundWhere, rowLooks, strangers } from './choose.ts';
import { AppError, bad } from './errors.ts';
import { whereSql } from './filter-sql.ts';

const MINUTE = 60_000;
/** За один ответ смотрим столько дней вперёд. */
const WINDOW = 31;
/** Своим людям смотреть дальше незачем. */
const FAR = 366;
const MAX_SPOTS = 500;
/** Очередь к людям на смене: одна на все поля. */
const CREW = 'slots:crew';

interface Ready {
  rules: SlotRules;
  /** Чья это общая очередь, если поля «к кому» нет. */
  queue: string;
  by: FieldDef | undefined;
}
/** Правила поля. same: правила и очередь поля базы, а «к кому» своё. */
async function readyRules(db: Db, f: FieldDef, near: FieldDef[]): Promise<Ready> {
  const problem = slotProblem(f, near);
  if (problem) throw bad(problem);
  const own = f.slot!;
  const by = near.find((x) => x.id === own.by);
  if (!own.same) return { rules: own, queue: f.id, by };
  const { fieldId } = sameSlot(own.same);
  const [base] = await db<{ config: { slot?: SlotRules } }[]>`select config from fields where id = ${fieldId} and type = 'datetime' and archived_at is null`;
  if (!base?.config.slot) throw bad(tr('Поле «{name}» берёт свободное время из поля базы, а его больше нет', { name: f.name }));
  return { rules: { ...base.config.slot, by: own.by }, queue: fieldId, by };
}

interface Place {
  /** id сотрудника или строки. '': общая очередь. */
  id: string;
  spot: Spot;
  name: string;
  /** Отпуск сотрудника: с какого по какой день включительно. */
  away: [string, string] | null;
}
/** Запись к любому, кто на смене: место держит сам человек, поэтому мест столько, сколько людей, а в другом поле его в это время уже не займут. */
const toCrew = (r: Ready): boolean => byShift(r.rules) && !r.by;
const spotOf = (r: Ready, id: string): Spot => (r.by ? (r.by.type === 'user' ? `user:${id}` : `row:${id}`) : `field:${r.queue}`);

/** Кто принимает: люди нужных ролей и, если часы берутся из смен, нужной команды. */
async function hosts(db: Db, { rules, by }: Ready): Promise<Place[]> {
  const roles = rules.roles?.length ? rules.roles : null;
  const team = (byShift(rules) && by?.type !== 'user' && rules.team) || null;
  const list = await db<{ id: string; name: string; away_from: string | null; away_until: string | null }[]>`with recursive inside as (select id from teams where id::text = ${team} union select t.id from teams t join inside i on t.parent_id = i.id)
    select u.id, u.name, u.away_from, u.away_until from users u where u.status = 'active' and u.kind = 'person' and (${team}::text is null or u.team_id in (select id from inside))
      and (${roles}::uuid[] is null or exists (select 1 from user_roles x where x.user_id = u.id and x.role_id = any(${roles}::uuid[]))) order by u.name, u.id limit ${MAX_SPOTS}`;
  return list.map((u) => ({ id: u.id, spot: `user:${u.id}`, name: u.name, away: u.away_from ? [u.away_from, u.away_until ?? '9999-12-31'] : null }));
}
/** Та часть отбора, которую можно проверить сразу. Условие, которое смотрит на другие ответы, проверит сохранение: здесь их ещё нет. */
function sureOf(filter: Filter | null | undefined): Filter | null {
  if (!filter) return null;
  const items = filter.items.flatMap<Condition | Filter>((x) => (isGroup(x) ? (sureOf(x) ?? []) : isDyn(x.value) && !['today', 'now'].includes(x.value.ref) ? [] : [x]));
  return filter.match === 'all' || items.length === filter.items.length ? { ...filter, items } : null;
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
  const baseId = r.by.linkBaseId!;
  const [base] = await db<{ title_field: string | null }[]>`select title_field from bases where id = ${baseId} and archived_at is null`;
  if (!base) throw bad(tr('Поле «{name}»: базы, к строкам которой записывают, больше нет', { name: r.by.name }));
  const fields = await loadFields(db, baseId);
  const title = fields.find((f) => f.id === base.title_field) ?? fields[0];
  const [look] = await rowLooks(db, [], [{ data: {} }], { id: null });
  const own = boundWhere({ ...r.by, where: sureOf(r.by.where) ?? undefined }, fields, look);
  const list = await db<{ id: string; no: number; data: RowData }[]>`select r.id, r.no, r.data from rows r where r.base_id = ${baseId} and r.deleted_at is null and ${whereSql(db, fields, r.rules.where)} and ${whereSql(db, fields, own)} order by r.no limit ${MAX_SPOTS}`;
  return list.map((x) => {
    const name = title && toHuman(title, coverValue(title, x.data[title.id]), x.data);
    return { id: x.id, spot: spotOf(r, x.id), name: isEmpty(name ?? undefined) ? tr('№ {no}', { no: x.no }) : String(name), away: null };
  });
}

const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const closed = (rules: SlotRules, date: string, w: Workdays): boolean => rules.off.includes(date) || (rules.holidays && w.holidays.includes(date));
/** Все времена одного дня по часам компании. Час, которого нет из-за перевода часов, пропускается. */
export function timesOf(rules: SlotRules, date: string, w: Workdays): Date[] {
  if (closed(rules, date, w)) return [];
  const out = new Map<number, Date>();
  for (const h of rules.hours) {
    if (!h.days.includes(weekday(date))) continue;
    const [open, close] = [minutesOf(h.from), h.to === '24:00' ? 1440 : minutesOf(h.to)];
    const end = close === 1440 ? instant(nextDate(date), '00:00', w.timezone) : instant(date, h.to, w.timezone);
    for (let m = open; m + rules.minutes <= close; m += rules.minutes + rules.gap) {
      const at = instant(date, clock(m), w.timezone);
      const seen = zoned(at, w.timezone);
      if (seen.date !== date || Math.round(seen.minutes) !== m) continue;
      if (at.getTime() + rules.minutes * MINUTE <= end.getTime()) out.set(at.getTime(), at);
    }
  }
  return [...out.values()].sort((a, b) => a.getTime() - b.getTime());
}

/** Можно ли человеку снаружи выбрать это время по срокам записи. */
const inTime = (rules: SlotRules, at: Date, now: number) => at.getTime() >= now + rules.notice * 60 * MINUTE && at.getTime() <= now + rules.ahead * 1440 * MINUTE;
const isAway = (p: Place, date: string) => !!p.away && date >= p.away[0] && date <= p.away[1];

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
function startsOf(rules: SlotRules, crew: Crew, w: Workdays): Map<string, Date[]> {
  const all = new Set<number>();
  for (const spans of crew.spans.values()) for (const s of spans) for (let at = s.from; at + rules.minutes * MINUTE <= s.to; at += (rules.minutes + rules.gap) * MINUTE) all.add(at);
  const days = Map.groupBy([...all].sort((a, b) => a - b).map((at) => new Date(at)), (at) => zoned(at, w.timezone).date);
  for (const date of days.keys()) if (closed(rules, date, w)) days.delete(date);
  return days;
}
interface Busy {
  starts_at: Date;
  ends_at: Date;
}
/** Сколько записей идёт одновременно в самую загруженную минуту промежутка. */
function peak(list: Busy[], from: number, to: number): number {
  const near = list.filter((b) => b.starts_at.getTime() < to && b.ends_at.getTime() > from);
  return Math.max(0, ...[from, ...near.map((b) => b.starts_at.getTime()).filter((x) => x > from)].map((at) => near.filter((b) => b.starts_at.getTime() <= at && b.ends_at.getTime() > at).length));
}

export interface FreeAsk {
  /** Только у этого человека или строки. */
  who?: string | null;
  /** С какого дня, ГГГГ-ММ-ДД. */
  from?: string | null;
  /** Спрашивает человек без входа в CRM: действуют сроки записи и настройка «выбирает сам». */
  outside: boolean;
  /** Имена сотрудников этому человеку не показывают. */
  nameless?: boolean;
  /** К кому запись, уже решили раньше: сотрудник на прошлом шаге или начальное значение поля. */
  fixed?: string | null;
  /** Запись, которую переносят: её прежнее время тоже свободно. */
  rowId?: string | null;
  requestId?: string | null;
}
export async function freeTimes(db: Db, f: FieldDef, near: FieldDef[], ask: FreeAsk): Promise<FreeTimes> {
  const ready = await readyRules(db, f, near);
  const { rules } = ready;
  const w = await loadWorkdays(db);
  const now = Date.now();
  const today = zoned(new Date(now), w.timezone).date;
  const last = nextDate(today, ask.outside ? rules.ahead : FAR);
  const all = await placesOf(db, ready);
  const choose = !!ready.by && (!ask.outside || (rules.choose && !(ask.nameless && ready.by.type === 'user')));
  // Свои люди пишут, к кому запись, в соседнее поле: там видно только открытое им.
  const spots = choose && ask.outside ? all.map((p) => ({ id: p.id, name: p.name })) : [];
  const alone = (id: string): Place[] => [all.find((p) => p.id === id) ?? { id, spot: spotOf(ready, id), name: '', away: null }];
  let places = all;
  if (ask.who && choose) places = ask.outside ? all.filter((p) => p.id === ask.who) : alone(ask.who);
  else if (ask.fixed && ready.by) places = alone(ask.fixed);
  const who = places.length === 1 && places !== all ? places[0].id : null;
  // Дальше последнего дня записи смотреть нечего: 9999 год из адреса не должен попасть в расчёт.
  const first = [ask.from && ask.from > today ? ask.from : today, nextDate(last)].sort()[0];
  const until = [nextDate(first, WINDOW - 1), last].sort()[0];
  const range = [instant(first, '00:00', w.timezone), instant(nextDate(until), '00:00', w.timezone)];
  const crew = await crewOf(db, ready, ready.by?.type === 'link' ? null : places, range[0], range[1]);
  const starts = crew && startsOf(rules, crew, w);
  // Строк хватает, а людей на смене меньше: тогда важны записи ко всем строкам сразу.
  const spread = !!crew && ready.by?.type === 'link' && !rules.crowd;
  const busy = Map.groupBy(await db<({ spot: string } & Busy)[]>`select spot, starts_at, ends_at from slot_bookings where spot = any(${[...new Set([...places, ...(spread ? all : [])].map((p) => p.spot))]}) and starts_at < ${new Date(range[1].getTime() + 1440 * MINUTE)} and ends_at > ${range[0]}
    and not (${ask.rowId ?? null}::uuid is not null and row_id is not distinct from ${ask.rowId ?? null}::uuid) and not (${ask.requestId ?? null}::uuid is not null and request_id is not distinct from ${ask.requestId ?? null}::uuid)`, (b) => b.spot);
  const length = (rules.minutes + rules.gap) * MINUTE;
  const together = spread ? [...busy.values()].flat() : [];
  const days: FreeTimes['days'] = [];
  for (let date = first; date <= until; date = nextDate(date)) {
    const here = places.filter((p) => !isAway(p, date));
    const times = here.length ? (starts ? (starts.get(date) ?? []) : timesOf(rules, date, w)).filter((at) => {
      const t = at.getTime();
      if (ask.outside ? !inTime(rules, at, now) : t <= now) return false;
      const duty = crew && onDuty(crew, t, rules.minutes, date);
      if (duty && (!duty.length || (spread && peak(together, t, t + length) >= duty.length))) return false;
      return (duty && ready.by?.type !== 'link' ? duty : here).some((p) => !peak(busy.get(p.spot) ?? [], t, t + length));
    }) : [];
    if (times.length) days.push({ date, times: times.map((x) => x.toISOString()) });
  }
  return { timezone: w.timezone, minutes: rules.minutes, spots, who: choose || !ask.outside ? who : null, days, next: until < last ? nextDate(until) : null };
}

// ——— Занять время ———

/** Кто держит время: заявка, строка базы или строка, которую записала заявка. */
export interface SlotOwner {
  requestId?: string | null;
  rowId?: string | null;
  /** Создаётся строка, id у неё ещё нет. Без пометки время считалось бы ответом в форме заявки. */
  newRow?: boolean;
}
interface Claim {
  field: FieldDef;
  spot: Spot;
  at: Date;
  minutes: number;
  ends: Date;
  /** Это же время уже держит заявка, которая пишет строку: второй раз его не занимаем. */
  adopt: string | null;
  /** Запись держится на том, что кто-то в это время на смене. */
  shift: boolean;
}
const idOf = (v: unknown): string | null => (Array.isArray(v) ? (v.length ? String(v[0]) : null) : typeof v === 'string' && v ? v : null);
/** Дальше не считаются соседние дни: после 9999 года дата уже не помещается в свой вид. */
const LAST_DAY = Date.UTC(9990, 0);
const taken = (f: FieldDef, text: string) => new AppError(400, 'taken', text, { [f.id]: tr('Выберите другое время') });

/** Эта заявка и те, что её запустили: время мог занять клиент в основной, а строку пишет вложенная. */
async function chainOf(db: Db, requestId: string | null | undefined): Promise<string[]> {
  if (!requestId) return [];
  return (await db<{ id: string }[]>`with recursive up as (select id, parent_id from requests where id = ${requestId} union select r.id, r.parent_id from requests r join up on r.id = up.parent_id) select id from up`).map((r) => r.id);
}

/**
 * Проверяет выбранное время и берёт замок на место до конца транзакции. Само время запишет keepSlots, когда известна строка.
 * raw: то, что прислал человек снаружи, вместе с его выбором «к кому». Если «к кому» не выбрано, запись достаётся самому свободному в этот день.
 */
export async function claimSlots(db: Db, o: { fields: FieldDef[]; before: RowData; data: RowData; raw?: RowData; outside: boolean; nameless?: boolean; owner: SlotOwner }): Promise<{ data: RowData; claims: Claim[] }> {
  const claims: Claim[] = [];
  let { data } = o;
  let w: Workdays | null = null;
  let chain: string[] | null = null;
  for (const f of o.fields.filter(isSlot)) {
    const value = data[f.id];
    if (isEmpty(value)) continue;
    const by = o.fields.find((x) => x.id === f.slot!.by);
    const moved = String(value) !== String(o.before[f.id] ?? '') || (!!by && idOf(data[by.id]) !== idOf(o.before[by.id]));
    // Старую запись правка соседних полей не проверяет заново.
    if (!moved) continue;
    const at = new Date(String(value));
    const ready = await readyRules(db, f, o.fields);
    const { rules } = ready;
    w ??= await loadWorkdays(db);
    const { date } = zoned(at, w.timezone);
    if (at.getTime() > LAST_DAY) throw taken(f, tr('На это время записаться нельзя. Выберите другое из списка'));
    // Человек снаружи поля «к кому» не видит: там стоит только то, что решили раньше. Свой выбор он присылает вместе со временем.
    const pick = by && o.outside && rules.choose && !(o.nameless && by.type === 'user') ? slotPick(o.raw?.[f.id]) : null;
    const wanted = pick ?? (by ? idOf(data[by.id]) : toCrew(ready) ? null : '');
    const ends = new Date(at.getTime() + (rules.minutes + rules.gap) * MINUTE);
    const crew = await crewOf(db, ready, null, at, ends);
    if (crew && by?.type === 'user' && wanted) crew.people = crew.people.filter((p) => p.id === wanted);
    if (o.outside && (!inTime(rules, at, Date.now()) || !(crew ? (startsOf(rules, crew, w).get(date) ?? []) : timesOf(rules, date, w)).some((t) => t.getTime() === at.getTime()))) throw taken(f, tr('На это время записаться нельзя. Выберите другое из списка'));
    // Прошедшее записывают для истории: занимать его уже незачем.
    if (at.getTime() + rules.minutes * MINUTE <= Date.now()) continue;
    const duty = crew && onDuty(crew, at.getTime(), rules.minutes, date);
    if (duty && !duty.length && o.outside) throw taken(f, tr('На это время записаться нельзя. Выберите другое из списка'));
    chain ??= await chainOf(db, o.owner.requestId);
    const mine = o.owner.rowId ? db`(row_id is not distinct from ${o.owner.rowId}::uuid and row_field is not distinct from ${f.id}::text)`
      : o.owner.requestId && !o.owner.newRow ? db`(request_id is not distinct from ${o.owner.requestId}::uuid and request_field is not distinct from ${f.id}::text)`
      : db`false`;
    // Одна очередь на всех, кому «всё равно к кому»: иначе двое держали бы замки друг друга. Люди на смене общие для всех полей, поэтому и очередь к ним одна.
    if (wanted === null || (duty && by?.type === 'link')) await db`select pg_advisory_xact_lock(hashtextextended(${duty ? CREW : `slots:${ready.queue}`}, 940))`;
    let places: Place[];
    if (duty && wanted === null && by?.type !== 'link' && !duty.length) {
      // Своим людям можно записать и вне графика, но не наугад: к кому, решают они. Общая очередь примет одного.
      if (by) throw taken(f, tr('На {time} никого нет на смене. Выберите другое время или того, к кому запись', { time: momentText(at, w.timezone) }));
      places = [{ id: '', spot: `field:${ready.queue}`, name: '', away: null }];
    } else if (wanted === null || pick) {
      const all = (duty && by?.type !== 'link' ? duty : await placesOf(db, ready)).filter((p) => !isAway(p, date) && (wanted === null || p.id === wanted));
      const load = new Map((await db<{ spot: string; n: number }[]>`select spot, count(*)::int as n from slot_bookings where spot = any(${all.map((p) => p.spot)}) and starts_at >= ${instant(date, '00:00', w.timezone)} and starts_at < ${instant(nextDate(date), '00:00', w.timezone)} group by spot`).map((x) => [x.spot, x.n]));
      places = all.sort((a, b) => (load.get(a.spot) ?? 0) - (load.get(b.spot) ?? 0) || (a.id < b.id ? -1 : 1));
    } else places = [{ id: wanted, spot: spotOf(ready, wanted), name: '', away: null }];
    if (duty?.length && by?.type === 'link' && !rules.crowd) {
      const others = await db<Busy[]>`select starts_at, ends_at from slot_bookings where spot = any(${(await placesOf(db, ready)).map((p) => p.spot)}) and starts_at < ${ends} and ends_at > ${at} and not ${mine}
        and not (row_id is null and request_id is not null and request_id = any(${chain}::uuid[]) and starts_at = ${at})`;
      if (peak(others, at.getTime(), ends.getTime()) >= duty.length) throw taken(f, o.outside ? tr('Это время только что заняли. Выберите другое') : tr('На {time} записей уже столько, сколько людей на смене. Выберите другое время', { time: momentText(at, w.timezone) }));
    }
    if (duty && wanted === null && by?.type !== 'link' && (o.owner.rowId || o.owner.newRow) && chain.length) {
      // Время уже держит заявка, которая пишет эту строку: запись остаётся за тем же человеком.
      const [held] = await db<{ spot: Spot }[]>`select spot from slot_bookings where request_id = any(${chain}::uuid[]) and row_id is null and starts_at = ${at} and spot like 'user:%' limit 1`;
      if (held) places = [{ id: held.spot.slice('user:'.length), spot: held.spot, name: '', away: null }, ...places.filter((p) => p.spot !== held.spot)];
    }
    let found: { place: Place; adopt: string | null } | null = null;
    for (const place of places) {
      await db`select pg_advisory_xact_lock(hashtextextended(${place.spot}, 941))`;
      const near = await db<{ id: string; starts_at: Date; row_id: string | null; request_id: string | null }[]>`select id, starts_at, row_id, request_id from slot_bookings where spot = ${place.spot} and starts_at < ${ends} and ends_at > ${at} and not ${mine}`;
      const same = near.find((b) => o.owner.requestId && b.starts_at.getTime() === at.getTime() && !b.row_id && b.request_id && chain!.includes(b.request_id));
      if (near.length > (same ? 1 : 0)) continue;
      found = { place, adopt: same?.id ?? null };
      break;
    }
    if (!found) throw taken(f, o.outside ? tr('Это время только что заняли. Выберите другое') : tr('{time} уже занято. Выберите другое время', { time: momentText(at, w.timezone) }));
    if (by && idOf(data[by.id]) !== found.place.id) data = { ...data, [by.id]: by.type === 'link' ? [found.place.id] : found.place.id };
    const { spot } = found.place;
    claims.push({ field: f, spot, at, minutes: rules.minutes, ends, adopt: found.adopt, shift: !!duty && (by?.type === 'link' ? duty.length > 0 : duty.some((p) => p.spot === spot)) });
  }
  return { data, claims };
}

/** Записывает занятое время и отпускает прежнее. Вызывать в той же транзакции, что и claimSlots. */
export async function keepSlots(db: Db, o: { fields: FieldDef[]; before: RowData; data: RowData; owner: SlotOwner }, claims: Claim[]): Promise<void> {
  const { rowId, requestId } = o.owner;
  for (const f of o.fields.filter(isSlot)) {
    const claim = claims.find((c) => c.field === f);
    if (!claim && !isEmpty(o.data[f.id]) && String(o.data[f.id]) === String(o.before[f.id] ?? '')) continue;
    // Строку переносят, а заявка, из которой она появилась, продолжает знать свою запись: клиент видит её новое время.
    let from: { request_id: string | null; request_field: string | null } | undefined;
    if (rowId) [from] = await db<{ request_id: string | null; request_field: string | null }[]>`delete from slot_bookings where row_id = ${rowId} and row_field = ${f.id} returning request_id, request_field`;
    else if (requestId) {
      // Строка базы ещё держит прежнее время: его отпустит она сама, когда процесс её поправит.
      await db`delete from slot_bookings where request_id = ${requestId} and request_field = ${f.id} and row_id is null`;
      await db`update slot_bookings set request_id = null, request_field = null where request_id = ${requestId} and request_field = ${f.id}`;
    }
    if (!claim) continue;
    if (claim.adopt) await db`update slot_bookings set row_id = ${rowId ?? null}, row_field = ${rowId ? f.id : null} where id = ${claim.adopt}`;
    else {
      await db`insert into slot_bookings ${db({
        spot: claim.spot, starts_at: claim.at, ends_at: claim.ends, minutes: claim.minutes, shift: claim.shift, ...(rowId ? { row_id: rowId, row_field: f.id, ...(from?.request_id ? from : {}) } : { request_id: requestId ?? null, request_field: f.id }),
      })}`;
    }
  }
}
// ——— Смены изменились ———

/** Запись, к которой после правки графика некому прийти на смену. Время она держит по-прежнему. */
export interface LostSlot {
  at: Date;
  requestId: string | null;
  rowId: string | null;
  /** К кому записывались. null: к любому, кто на смене, или к строке базы. */
  userId: string | null;
}
type Kept = { id: string; spot: Spot; minutes: number; request_id: string | null; request_field: string | null; row_id: string | null; row_field: string | null; lost_at: Date | null; base_id: string | null; process_id: string | null; version: number | null } & Busy;

/**
 * Сверяет записи по сменам с опубликованным графиком. Записанные к любому переходят к тому, кто на смене и свободен.
 * Остальные, у кого сотрудника не стало, возвращаются один раз: о них нужно сказать людям. formOf: поля заявки, среди которых записано время.
 */
export async function recheckSlots(db: Db, formOf: (processId: string, version: number) => Promise<FieldDef[]>): Promise<LostSlot[]> {
  if (!(await db`select 1 from slot_bookings where shift and starts_at > now() limit 1`).length) return [];
  await db`select pg_advisory_xact_lock(hashtextextended(${CREW}, 940))`;
  const w = await loadWorkdays(db);
  const list = await db<Kept[]>`select b.id, b.spot, b.starts_at, b.ends_at, b.minutes, b.request_id, b.request_field, b.row_id, b.row_field, b.lost_at, r.base_id, q.process_id, q.version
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
        const busy = new Set((await db<{ spot: string }[]>`select spot from slot_bookings where spot = any(${duty.map((p) => p.spot)}) and starts_at < ${b.ends_at} and ends_at > ${b.starts_at}`).map((x) => x.spot));
        const next = duty.find((p) => !busy.has(p.spot));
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
  if (owner.baseId) await db`delete from slot_bookings b using rows r where r.id = b.row_id and r.base_id = ${owner.baseId} and b.starts_at > now()`;
  else if (owner.rowId) await db`delete from slot_bookings where row_id = ${owner.rowId}`;
  else if (owner.requestId) await db`delete from slot_bookings where request_id = ${owner.requestId} and row_id is null`;
}

/** У поля базы сменились правила: занятость будущих записей считается заново. Если две старые записи теперь пересекаются, время остаётся за той, что раньше. */
export async function rebuildSlots(db: Db, baseId: string, fieldId: string): Promise<void> {
  const fields = await loadFields(db, baseId);
  const f = fields.find((x) => x.id === fieldId);
  const known = new Map((await db<{ row_id: string; request_id: string; request_field: string }[]>`delete from slot_bookings where row_field = ${fieldId} and starts_at > now() returning row_id, request_id, request_field`).filter((x) => x.request_id).map((x) => [x.row_id, x]));
  if (!f || !isSlot(f)) return;
  const rows = await db<{ id: string; data: RowData }[]>`select id, data from rows where base_id = ${baseId} and deleted_at is null and data ->> ${fieldId} > ${new Date().toISOString()} order by created_at, id`;
  const by = fields.find((x) => x.id === f.slot!.by);
  for (const r of rows) {
    if (by && isEmpty(r.data[by.id])) continue;
    const o = { fields: by ? [f, by] : [f], before: {}, data: r.data, owner: { rowId: r.id } };
    try {
      await keepSlots(db, o, (await claimSlots(db, { ...o, outside: false })).claims);
      const from = known.get(r.id);
      if (from) await db`update slot_bookings set request_id = ${from.request_id}, request_field = ${from.request_field} where row_id = ${r.id} and row_field = ${fieldId}`;
    } catch (e) {
      if (!(e instanceof AppError && e.code === 'taken')) throw e;
    }
  }
}
