// График смен: кто и когда работает, чего не хватает и как план сходится с настоящим временем.
import { locale, mark, tr } from './i18n.ts';
import { addDays, type Range } from './report.ts';

/** ЧЧ:ММ по часам компании. Конец не позже начала: смена кончается на следующий день, «с 8 до 8» длится сутки. */
export interface Hours {
  from: string;
  to: string;
}
/** Вид смены: заготовка с временем и цветом. Поставленные смены хранят своё время и от правки вида не меняются. */
export interface ShiftKind extends Hours {
  id: string;
  name: string;
  /** Имя цвета из COLORS. */
  color: string;
  /** Перерыв, минут. */
  rest: number;
}
/** Сколько людей нужно в эти часы. */
export interface ShiftNeed extends Hours {
  id: string;
  name: string;
  /** null: считаются люди всех команд. Иначе эта команда вместе с вложенными. */
  teamId: string | null;
  roleId: string;
  /** Дни недели 1–7. */
  days: number[];
  people: number;
}
/** Что делать с неудобной сменой: не обращать внимания, предупредить или не пускать в график. */
export type Check = 'off' | 'warn' | 'deny';
export const CHECKS: Record<Check, string> = { off: mark('Не проверять'), warn: mark('Предупреждать'), deny: mark('Запрещать') };
export type CheckKind = 'overlap' | 'rest' | 'away' | 'cant';
/** Чей график видит сотрудник, который его не ведёт. */
export type ShiftSight = 'own' | 'team' | 'all';
export const SIGHTS: Record<ShiftSight, string> = { own: mark('Только свой'), team: mark('Своей команды'), all: mark('Всей компании') };
/** Кому видно, кто сейчас на смене: отметка в «Кто есть кто» и блок на странице раздела. lead: только тем, кто ведёт график. */
export type NowSight = 'all' | 'team' | 'lead';
export const NOW_SIGHTS: Record<NowSight, string> = { all: mark('Всем сотрудникам'), team: mark('Своей команде'), lead: mark('Только тем, кто ведёт график') };
export type SelfMode = 'free' | 'lead' | 'off';
export const SWAP_MODES: Record<SelfMode, string> = { lead: mark('С решением руководителя'), free: mark('Достаточно согласия коллеги'), off: mark('Нельзя') };
export const TAKE_MODES: Record<SelfMode, string> = { free: mark('Сразу, кто первый'), lead: mark('С решением руководителя'), off: mark('Нельзя') };
export type Approver = 'lead' | 'planner';
export const APPROVERS: Record<Approver, string> = { lead: mark('Руководитель команды или отдела над ней'), planner: mark('Только тот, у кого есть право вести график всех') };
/** Кого считать на смене там, где её отмечают кнопкой. */
export type DutyBy = 'button' | 'plan';
export const DUTY_BY: Record<DutyBy, string> = { button: mark('Кто нажал «Начать смену»'), plan: mark('Кто стоит в графике') };

export interface ShiftRules {
  /** Сколько часов отдыха нужно между сменами. */
  minRest: number;
  /** Что делать, если смена чем-то плоха. */
  checks: Record<CheckKind, Check>;
  /** Сколько минут после конца смены начатая задача ещё остаётся за человеком. */
  keep: number;
  /** На сколько минут прийти позже или уйти раньше не считается. */
  late: number;
  /** Сколько минут сверх плана уже считаются переработкой. */
  over: number;
  /** На сколько дней назад можно менять график. */
  back: number;
  see: ShiftSight;
  now: NowSight;
  /** «Поменяться» и «Отдать смену». */
  swaps: SelfMode;
  /** «Взять свободную смену». */
  take: SelfMode;
  /** Кто решает обмены и просьбы взять смену. */
  approver: Approver;
  /** Могут ли люди отмечать «не могу в этот день». */
  wishes: boolean;
  duty: DutyBy;
}
export const RULES: ShiftRules = {
  minRest: 11, checks: { overlap: 'warn', rest: 'warn', away: 'warn', cant: 'warn' }, keep: 30, late: 5, over: 15, back: 31, see: 'team', now: 'all', swaps: 'lead', take: 'free', approver: 'lead', wishes: true, duty: 'button',
};

/** Кому достаётся шаг «только кто сейчас на смене», когда на смене никого нет. */
export type ShiftEmpty = 'wait' | 'lead' | 'usual';
export const SHIFT_EMPTY: Record<ShiftEmpty, string> = { wait: mark('Ждать ближайшей смены'), lead: mark('Отдать руководителю команды'), usual: mark('Назначить как обычно') };

export interface ShiftBody extends Hours {
  /** null: свободная смена. */
  userId: string | null;
  /** У свободной смены: чья она. null: взять может человек из любой команды. */
  teamId: string | null;
  /** В какой роли работают. У свободной смены ещё и кто может её взять. */
  roleId: string | null;
  kindId: string | null;
  /** День, когда смена начинается, ГГГГ-ММ-ДД. */
  day: string;
  rest: number;
  note: string;
}
export type DraftState = 'new' | 'changed' | 'gone';
export interface ShiftView extends ShiftBody {
  id: string;
  startsAt: string;
  endsAt: string;
  /** Рабочих минут, без перерыва. В ночь перевода часов смена бывает на час короче или длиннее. */
  minutes: number;
  /** Чем смена отличается от опубликованной. null: ничем. */
  draft: DraftState | null;
  /** Какой она опубликована, если черновик её меняет. */
  was: ShiftBody | null;
}

/** Повтор: по дням недели или по кругу. slots: какая из смен стоит в этот день круга, null выходной. «2/2» это [0, 0, null, null]. */
export type Repeat = { by: 'week'; days: number[] } | { by: 'cycle'; slots: (number | null)[] };
export const weekdayOf = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
export function repeatDays(r: Repeat, range: Range): { day: string; slot: number }[] {
  const out: { day: string; slot: number }[] = [];
  for (let day = range.from, i = 0; day <= range.to && i < 400; day = addDays(day, 1), i++) {
    const slot = r.by === 'week' ? (r.days.includes(weekdayOf(day)) ? 0 : null) : (r.slots[i % r.slots.length] ?? null);
    if (slot !== null) out.push({ day, slot });
    // Дня после 31.12.9999 нет, и спрашивать его нельзя.
    if (day === range.to) break;
  }
  return out;
}

// ——— Предупреждения ———

export type ProblemKind = 'overlap' | 'rest' | 'away' | 'cant' | 'gone';
export interface Problem {
  kind: ProblemKind;
  userId: string;
  shiftId: string;
  day: string;
  /** У «мало отдыха»: сколько минут отдыха выходит. */
  minutes?: number;
  /** Что написал человек, отмечая «не могу». */
  note?: string;
  /** По правилам компании такую смену опубликовать нельзя. */
  deny?: true;
}
/** Смена с настоящими моментами: их считает сервер по часовому поясу компании. */
export interface Placed {
  id: string;
  userId: string | null;
  roleId: string | null;
  day: string;
  start: number;
  end: number;
}
export interface Worker {
  id: string;
  active: boolean;
  roleIds: string[];
  /** Своя команда и все отделы над ней. */
  teams: string[];
  away: Away | null;
  cant: Record<string, string>;
}
/** Отпуск. more: остальные отпуска этого человека, прошедшие и следующие. */
export interface Away { from: string; until: string | null; more?: { from: string; until: string }[] }
export const isAwayOn = (away: Away | null, day: string): boolean => !!away && [away, ...(away.more ?? [])].some((x) => x.from <= day && (!x.until || day <= x.until));

/** Map.groupBy есть не во всех телефонах, на которых открывают график. */
export function groupBy<T, K>(list: T[], key: (x: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const x of list) {
    const k = key(x);
    const old = out.get(k);
    if (old) old.push(x);
    else out.set(k, [x]);
  }
  return out;
}
const HOUR = 3_600_000;
/** Две смены сразу, мало отдыха, смена в отпуск, в день «не могу» и у того, кто уже не работает. */
export function problemsOf(shifts: Placed[], workers: Map<string, Worker>, rules: Pick<ShiftRules, 'minRest' | 'checks'>): Problem[] {
  const out: Problem[] = [];
  const add = (p: Problem) => {
    const check = p.kind === 'gone' ? 'warn' : rules.checks[p.kind];
    if (check !== 'off') out.push(check === 'deny' ? { ...p, deny: true } : p);
  };
  for (const [userId, list] of groupBy(shifts.filter((s) => s.userId), (s) => s.userId!)) {
    const own = list.toSorted((a, b) => a.start - b.start || a.end - b.end);
    const w = workers.get(userId);
    let last: Placed | null = null;
    for (const s of own) {
      const at = { userId, shiftId: s.id, day: s.day };
      if (w && !w.active) add({ kind: 'gone', ...at });
      if (w && isAwayOn(w.away, s.day)) add({ kind: 'away', ...at });
      if (w && s.day in w.cant) add({ kind: 'cant', ...at, ...(w.cant[s.day] ? { note: w.cant[s.day] } : {}) });
      if (last && s.start < last.end) add({ kind: 'overlap', ...at });
      // Две части одного рабочего дня это разорванная смена, а не короткий отдых.
      else if (last && last.day !== s.day && s.start - last.end < rules.minRest * HOUR) add({ kind: 'rest', ...at, minutes: Math.round((s.start - last.end) / 60_000) });
      if (!last || s.end > last.end) last = s;
    }
  }
  return out;
}

export interface PlacedNeed {
  need: ShiftNeed;
  day: string;
  start: number;
  end: number;
}
export interface Gap {
  needId: string;
  day: string;
  start: number;
  end: number;
  have: number;
}
/** Часы, в которые людей меньше, чем нужно. Соседние промежутки с одинаковой нехваткой склеены. */
export function gapsOf(shifts: Placed[], workers: Map<string, Worker>, needs: PlacedNeed[]): Gap[] {
  const out: Gap[] = [];
  for (const { need, day, start, end } of needs) {
    const fit = shifts.filter((s) => {
      const w = s.userId ? workers.get(s.userId) : undefined;
      if (!w?.active || s.end <= start || s.start >= end || isAwayOn(w.away, s.day)) return false;
      // Человек с двумя ролями закрывает ту, на которую его поставили.
      return (s.roleId ? s.roleId === need.roleId : w.roleIds.includes(need.roleId)) && (!need.teamId || w.teams.includes(need.teamId));
    });
    const edges = [...new Set([start, end, ...fit.flatMap((s) => [s.start, s.end])].filter((x) => x >= start && x <= end))].sort((a, b) => a - b);
    let open: Gap | null = null;
    for (let i = 0; i + 1 < edges.length; i++) {
      const have = new Set(fit.filter((s) => s.start <= edges[i] && s.end > edges[i]).map((s) => s.userId)).size;
      if (have >= need.people) open = null;
      else if (open && open.have === have) open.end = edges[i + 1];
      else out.push((open = { needId: need.id, day, start: edges[i], end: edges[i + 1], have }));
    }
  }
  return out;
}

// ——— План и факт ———

/** late опоздал, early ушёл раньше, absent не вышел, waiting смена началась, а человека ещё нет, over переработал, extra работал вне графика. */
export type FactKind = 'late' | 'early' | 'absent' | 'waiting' | 'over' | 'extra';
export interface FactMark {
  kind: FactKind;
  minutes: number;
}
interface Stretch {
  start: number;
  /** null: ещё работает. */
  end: number | null;
  minutes: number;
  /** Время отметили кнопкой. По активности переработку не считаем: это не часы присутствия. */
  byShift: boolean;
}
const minutes = (ms: number) => Math.round(ms / 60_000);
export function marksOf(plan: { start: number; end: number; minutes: number } | null, fact: Stretch | null, now: number, rules: Pick<ShiftRules, 'late' | 'over'>): FactMark[] {
  if (!plan) return fact && fact.minutes >= Math.max(1, rules.over) ? [{ kind: 'extra', minutes: fact.minutes }] : [];
  if (!fact) {
    if (now >= plan.end) return [{ kind: 'absent', minutes: plan.minutes }];
    return minutes(now - plan.start) > rules.late ? [{ kind: 'waiting', minutes: minutes(now - plan.start) }] : [];
  }
  const out: FactMark[] = [];
  const late = minutes(fact.start - plan.start);
  if (late > rules.late) out.push({ kind: 'late', minutes: late });
  // По активности «ушёл раньше» известно, только когда смена кончилась: до этого человек просто отвлёкся.
  const early = fact.end === null || (!fact.byShift && now < plan.end) ? 0 : minutes(plan.end - fact.end);
  if (early > rules.late) out.push({ kind: 'early', minutes: early });
  if (fact.byShift && fact.minutes - plan.minutes >= Math.max(1, rules.over)) out.push({ kind: 'over', minutes: fact.minutes - plan.minutes });
  return out;
}

// ——— Ответы сервера ———

export interface ShiftFact {
  /** null: работал вне графика. */
  shiftId: string | null;
  userId: string;
  day: string;
  /** ЧЧ:ММ по часам компании. null: не выходил или ещё работает. */
  from: string | null;
  to: string | null;
  minutes: number;
  marks: FactMark[];
}
export interface BoardPerson {
  id: string;
  name: string;
  photo: string | null;
  teamId: string | null;
  roleIds: string[];
  /** Уже не работает, но смены у него ещё стоят. */
  active: boolean;
  away: Away | null;
  /** Дни «не могу» и что человек об этом написал. Видит он сам и тот, кто ведёт его график. */
  cant: Record<string, string>;
  /** Может ли смотрящий менять график этого человека. */
  manage: boolean;
}
export interface ShiftSetup {
  kinds: ShiftKind[];
  needs: ShiftNeed[];
  rules: ShiftRules;
}
/** GET /api/shifts?from=&to=&team= */
export interface ShiftBoard extends ShiftSetup {
  range: Range;
  today: string;
  now: string;
  timezone: string;
  /** Выходные и праздники компании. */
  off: string[];
  people: BoardPerson[];
  shifts: ShiftView[];
  problems: Problem[];
  /** Нехватка людей: часы ЧЧ:ММ. */
  gaps: { needId: string; day: string; from: string; to: string; have: number }[];
  /** null: учёт времени не ведётся или закрыт смотрящему. */
  facts: ShiftFact[] | null;
  /** Сколько смен черновика в этом периоде ждут публикации. */
  drafts: number;
  /** Кого и что смотрящий может менять: null никого, all всех, иначе id команд. */
  manage: 'all' | string[] | null;
  /** Просьбы об обмене, которые ждут решения смотрящего. */
  asks: ShiftAsk[];
}

/** take: человек просит свободную смену, если по правилам её отдаёт руководитель. */
export type AskKind = 'swap' | 'give' | 'take';
export type AskStatus = 'peer' | 'lead' | 'done' | 'declined' | 'cancelled';
export type AskAct = 'agree' | 'approve' | 'decline' | 'cancel';
export interface ShiftAsk {
  id: string;
  kind: AskKind;
  status: AskStatus;
  userId: string;
  /** null: отдаёт любому, кто согласится. */
  toUserId: string | null;
  shift: ShiftView;
  toShift: ShiftView | null;
  note: string;
  answer: string | null;
  decidedBy: string | null;
  at: string;
  /** Что с ней может сделать смотрящий. */
  can: AskAct[];
  /** Чем обмен плох: две смены сразу, мало отдыха. Для того, кто решает. */
  warn: string[];
}
/** GET /api/shifts/mine?from=&to= */
export interface MyShifts {
  range: Range;
  today: string;
  now: string;
  timezone: string;
  shifts: ShiftView[];
  /** Свободные смены моей роли и команды. block: почему взять нельзя. */
  free: (ShiftView & { block: string | null })[];
  /** Что человеку можно делать самому. */
  rules: Pick<ShiftRules, 'swaps' | 'take' | 'wishes' | 'see'>;
  asks: ShiftAsk[];
  cant: Record<string, string>;
  away: BoardPerson['away'];
  kinds: ShiftKind[];
  /** Кому можно предложить обмен или отдать смену. */
  mates: { id: string; name: string }[];
  /** Работает ли в компании график: опубликована ли хоть одна смена. */
  used: boolean;
  /** Ведёт ли человек чей-то график. */
  manage: boolean;
}
/** GET /api/shifts/now: кто на смене. */
export interface OnShiftNow {
  timezone: string;
  /** since и resting видит только тот, кому открыто рабочее время этого человека. until: конец по графику. */
  people: { id: string; name: string; photo: string | null; teamId: string | null; roleIds: string[]; since: string | null; until: string | null; resting: boolean }[];
}

/** POST /api/shifts/edit. replace: убрать то, что у этих людей уже стоит в эти дни. */
export interface ShiftEdit {
  add?: ShiftBody[];
  change?: ({ id: string } & Partial<ShiftBody>)[];
  remove?: string[];
  replace?: boolean;
}
export interface ShiftEdited {
  /** Номер правки: по нему её возвращают. null: ничего не изменилось. */
  edit: string | null;
  /** id новых смен по порядку add. */
  added: string[];
  changed: number;
}

// ——— Подписи ———

export const hoursText = (h: Hours): string => `${h.from}–${h.to}`;
/** Сколько минут от начала до конца на часах, без перевода часов. */
export function clockLength(h: Hours): number {
  const at = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const n = at(h.to) - at(h.from);
  return n > 0 ? n : n + 1440;
}
export const isNight = (h: Hours): boolean => h.to <= h.from;
const date = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale(), { ...o, timeZone: 'UTC' });
/** «пн, 28 декабря» */
export const shiftDay = (day: string): string => date(day, { weekday: 'short', day: 'numeric', month: 'long' });
/** «28 декабря» */
export const plainDay = (day: string): string => date(day, { day: 'numeric', month: 'long' });
export const PROBLEMS: Record<ProblemKind, string> = {
  overlap: mark('Две смены сразу'), rest: mark('Мало отдыха'), away: mark('Смена в отпуск'), cant: mark('Просьба не ставить в этот день'), gone: mark('Больше не работает'),
};
export const FACTS: Record<FactKind, string> = {
  late: mark('Опоздание'), early: mark('Раньше конца смены'), absent: mark('Не вышел на смену'), waiting: mark('Ещё не на смене'), over: mark('Сверх смены'), extra: mark('Работа вне графика'),
};
export function problemText(p: Problem): string {
  if (p.kind === 'rest') return tr('Между сменами {n} ч отдыха', { n: Math.round((p.minutes ?? 0) / 6) / 10 });
  if (p.kind === 'cant' && p.note) return tr('Просьба не ставить в этот день: {note}', { note: p.note });
  return tr(PROBLEMS[p.kind]);
}
