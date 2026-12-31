// Бронь по дням: квартира, вещь напрокат, гостиница для животных. Занятость лежит там же, где запись на время (slot_bookings), от полуночи до полуночи по часам компании,
// поэтому одну строку не займут одновременно и на день, и на час. Сами даты хранятся в двух обычных полях «Дата».
import { isOpenLink } from '@crm/shared/choose';
import { isEmpty, type FieldDef, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { sameSlot, slotPick, stayLength, stayProblem, stayText, type FreeTimes, type StayRules } from '@crm/shared/slots';
import type { Db } from '../db.ts';
import { instant, nextDate, zoned, type Workdays } from '../modules/engine/time.ts';
import { bad } from './errors.ts';
import { busyAt, idOf, MINUTE, rowPlaces, taken, type FreeAsk, type Place } from './spots.ts';

/** За один ответ смотрим два месяца: столько видно в календаре вместе с хвостом следующего. */
const WINDOW = 62;
/** Своим людям показываем столько дней вперёд и не длиннее. Дальше даты вписывают руками. */
const FAR = 731;
const LONG = 366;
/** Бронь длиннее десяти лет это опечатка в годе. */
const MOST = 3660;

interface Ready {
  rules: StayRules;
  /** Чья это общая очередь, если поля с местом нет. */
  queue: string;
  by: FieldDef | undefined;
  until: FieldDef;
}
/** Правила поля. same: правила и очередь поля базы, а соседние поля свои. */
async function readyStay(db: Db, f: FieldDef, near: FieldDef[]): Promise<Ready> {
  const problem = stayProblem(f, near);
  if (problem) throw bad(problem);
  const own = f.stay!;
  const [by, until] = [near.find((x) => x.id === own.by), near.find((x) => x.id === own.until)!];
  if (!own.same) return { rules: own, queue: f.id, by, until };
  const { fieldId } = sameSlot(own.same);
  const [base] = await db<{ config: { stay?: StayRules } }[]>`select config from fields where id = ${fieldId} and type = 'date' and archived_at is null`;
  if (!base?.config.stay) throw bad(tr('Поле «{name}» берёт свободные дни из поля базы, а его больше нет', { name: f.name }));
  return { rules: { ...base.config.stay, by: own.by, until: own.until }, queue: fieldId, by, until };
}
const placesOf = async (db: Db, r: Ready): Promise<Place[]> => (r.by ? rowPlaces(db, r.by, r.rules.where) : [{ id: '', spot: `field:${r.queue}`, name: '', away: null }]);
/** Первый день, который бронь уже не держит. */
const freeAfter = (rules: StayRules, until: string): string => (rules.turn ? until : nextDate(until));

/** С каких дней можно начать и до какого дня место свободно. */
export async function freeDays(db: Db, f: FieldDef, near: FieldDef[], ask: FreeAsk, w: Workdays): Promise<FreeTimes> {
  const ready = await readyStay(db, f, near);
  const { rules, by } = ready;
  const today = zoned(new Date(), w.timezone).date;
  const soonest = ask.outside ? nextDate(today, rules.notice) : today;
  const last = nextDate(today, ask.outside ? rules.ahead : FAR);
  const all = await placesOf(db, ready);
  const open = !!by && ask.outside && isOpenLink(by);
  const choose = !!by && !open && (!ask.outside || rules.choose);
  const alone = (id: string): Place[] => [all.find((p) => p.id === id) ?? { id, spot: `row:${id}`, name: '', away: null }];
  let places = all;
  if (ask.who && (choose || open)) places = ask.outside ? all.filter((p) => p.id === ask.who) : alone(ask.who);
  else if (ask.fixed && by) places = alone(ask.fixed);
  // Дальше последнего дня смотреть нечего: 9999 год из адреса не должен попасть в расчёт.
  const first = [ask.from && ask.from > soonest ? ask.from : soonest, nextDate(last)].sort()[0];
  const until = [nextDate(first, WINDOW - 1), last].sort()[0];
  const [min, max] = ask.outside ? [rules.min, rules.max] : [1, LONG];
  const at = (day: string) => instant(day, '00:00', w.timezone);
  const busy = await busyAt(db, places.map((p) => p.spot), at(first), at(nextDate(last, max + 1)), ask);
  const off = ask.outside ? rules.off.map((d): [string, string] => [d, nextDate(d)]) : [];
  const held = places.map((p) => [...off, ...(busy.get(p.spot) ?? []).map((b): [string, string] => [zoned(b.starts_at, w.timezone).date, nextDate(zoned(new Date(b.ends_at.getTime() - 1), w.timezone).date)])]);
  const days: FreeTimes['days'] = [];
  for (let date = first; date <= until; date = nextDate(date)) {
    // Одно и то же место на весь срок: дни, свободные у разных мест, в одну бронь не складываются.
    const ends = held.flatMap((list) => {
      if (list.some(([from, free]) => from <= date && date < free)) return [];
      const end = [nextDate(date, max), ...list.map(([from]) => from).filter((from) => from > date)].sort()[0];
      const day = rules.turn ? end : nextDate(end, -1);
      return stayLength(rules.turn, date, day) >= min ? [day] : [];
    });
    if (ends.length) days.push({ date, times: [], until: ends.sort().at(-1)! });
  }
  return {
    timezone: w.timezone, minutes: 0, spots: choose && ask.outside ? all.map((p) => ({ id: p.id, name: p.name })) : [], who: (choose || !ask.outside) && places !== all && places.length === 1 ? places[0].id : null,
    days, next: until < last ? nextDate(until) : null, stay: { turn: rules.turn, min, max },
  };
}

export interface StayPlan {
  by: FieldDef | undefined;
  places: Place[];
  at: Date;
  ends: Date;
  minutes: number;
  about: { from_day: string; free_day: string };
  /** Что сказать, когда все эти места заняты. */
  busy: string;
}
/**
 * Проверяет дни и называет места, которые подойдут, по порядку. null: держать нечего, потому что бронь уже прошла.
 * settled: строка уже записана такой, какая есть. Негодные даты в ней просто ничего не занимают.
 */
export async function planStay(db: Db, f: FieldDef, near: FieldDef[], o: { before: RowData; data: RowData; raw?: RowData; outside: boolean; settled?: boolean }, w: Workdays): Promise<StayPlan | null> {
  const ready = await readyStay(db, f, near);
  const { rules, by, until: end } = ready;
  const [from, until] = [String(o.data[f.id]), o.data[end.id]];
  const wrong = (id: string, text: string) => {
    if (!o.settled) throw bad(text, { [id]: text });
    return null;
  };
  if (isEmpty(until)) return wrong(end.id, tr('Укажите, до какого дня: заполните «{until}»', { until: end.name }));
  const length = stayLength(rules.turn, from, String(until));
  if (!(length >= 1)) {
    const text = rules.turn ? tr('«{until}» должен быть позже, чем «{from}»', { until: end.name, from: f.name }) : tr('«{until}» не может быть раньше, чем «{from}»', { until: end.name, from: f.name });
    // Бронь переносят, а прислали один день из двух: так меняют ячейку таблицы и так пишут программы.
    const half = !o.outside && !isEmpty(o.before[f.id]) && (o.before[f.id] === from) !== (o.before[end.id] === until);
    return wrong(end.id, half ? tr('{text}. Переносите оба дня вместе', { text }) : text);
  }
  if (length > MOST || from > '9980') return wrong(end.id, tr('Проверьте год: бронь длиннее десяти лет'));
  const free = freeAfter(rules, String(until));
  const today = zoned(new Date(), w.timezone).date;
  const other = tr('Выберите другие дни');
  if (o.outside) {
    if (from < nextDate(today, rules.notice) || from > nextDate(today, rules.ahead) || rules.off.some((d) => d >= from && d < free)) throw taken(f, tr('На эти дни забронировать нельзя. Выберите другие из календаря'), other);
    if (length < rules.min) throw taken(f, tr('Самая короткая бронь: {n}. Выберите больше дней', { n: stayText(rules.turn, rules.min) }), other);
    if (length > rules.max) throw taken(f, tr('Самая длинная бронь: {n}. Выберите меньше дней', { n: stayText(rules.turn, rules.max) }), other);
  }
  // Прошедшее записывают для истории: занимать его уже незачем.
  if (free <= today) return null;
  const now = by ? idOf(o.data[by.id]) : '';
  // Свой выбор человек снаружи присылает вместе с первым днём, а если место открыто ему отдельным полем, то в этом поле.
  const pick = by && o.outside ? (isOpenLink(by) ? (now !== idOf(o.before[by.id]) ? now : null) : rules.choose ? slotPick(o.raw?.[f.id]) : null) : null;
  const wanted = pick ?? now;
  // Одна очередь на всех, кому «всё равно какое»: иначе двое держали бы замки друг друга.
  if (wanted === null) await db`select pg_advisory_xact_lock(hashtextextended(${`slots:${ready.queue}`}, 940))`;
  const places = wanted === null || pick ? (await placesOf(db, ready)).filter((p) => wanted === null || p.id === wanted) : [{ id: wanted, spot: by ? (`row:${wanted}` as const) : (`field:${ready.queue}` as const), name: '', away: null }];
  const [at, ends] = [instant(from, '00:00', w.timezone), instant(free, '00:00', w.timezone)];
  return {
    by, places, at, ends, minutes: Math.round((ends.getTime() - at.getTime()) / MINUTE), about: { from_day: from, free_day: free },
    busy: wanted === null ? tr('На эти дни одного свободного места нет. Выберите другие') : o.outside ? tr('Эти дни только что заняли. Выберите другие') : tr('Эти дни уже заняты. Выберите другие'),
  };
}

/** Сменили часовой пояс компании: день в нём начинается в другой момент, а сами дни брони прежние. */
export async function moveStays(db: Db, w: Workdays): Promise<void> {
  const list = await db<{ id: string; from_day: string; free_day: string; starts_at: Date; ends_at: Date }[]>`select id, from_day, free_day, starts_at, ends_at from slot_bookings where from_day is not null and ends_at > now() - interval '1 day' order by starts_at, id`;
  for (const b of list) {
    const [at, ends] = [instant(b.from_day, '00:00', w.timezone), instant(b.free_day, '00:00', w.timezone)];
    if (at.getTime() === b.starts_at.getTime() && ends.getTime() === b.ends_at.getTime()) continue;
    // Пока сдвинуты не все, соседние брони на миг пересекаются, поэтому последняя защита базы с них снята: дальше за ними следит код.
    await db`update slot_bookings b set starts_at = ${at}, ends_at = ${ends}, firm = false where id = ${b.id} and not exists (select 1 from slot_bookings x where x.spot = b.spot and x.starts_at = ${at} and x.id <> b.id)`;
  }
}
