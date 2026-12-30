// «Время для записи»: поле «Дата и время» с правилами. Человек выбирает только свободное время.
import type { FieldDef, Filter } from './fields.ts';
import { locale, mark, tr } from './i18n.ts';

/** Как вид поля называется в конструкторах. */
export const SLOT_NAME = mark('Время для записи');

export interface SlotHours {
  /** 1 понедельник … 7 воскресенье. */
  days: number[];
  /** ЧЧ:ММ по часам компании. */
  from: string;
  to: string;
}
export interface SlotRules {
  /** Правила и занятость берутся из поля базы: «id базы.id поля». Остальное, кроме by, тогда не нужно. */
  same?: string;
  /** Соседнее поле, к кому или к чему запись: «Сотрудник» или «Связь с базой». Нет значения: очередь одна на всех. */
  by?: string;
  /** Если by это сотрудник или часы берутся из смен: люди каких ролей принимают. Пусто: любые. */
  roles?: string[];
  /** Если by это связь: какие строки той базы подходят. Нет значения: все. */
  where?: Filter;
  /** Сколько длится запись, минут. */
  minutes: number;
  /** Перерыв после каждой записи, минут. */
  gap: number;
  /** Когда можно записаться. hours или нет значения: в часы из hours. shift: пока на смене тот, кто принимает, по опубликованному графику. */
  when?: 'hours' | 'shift';
  /** Для shift, если by не сотрудник: люди какой команды принимают, вместе с командами внутри неё. Нет значения: любой. */
  team?: string;
  /** Для shift, если by это строка базы: записей сразу может быть больше, чем людей на смене. Обычно столько же, сколько людей. */
  crowd?: boolean;
  /** Рабочие часы. В один день бывает несколько промежутков: до обеда и после. */
  hours: SlotHours[];
  /** Дни без записи, ГГГГ-ММ-ДД. */
  off: string[];
  /** Праздники компании тоже без записи. */
  holidays: boolean;
  /** Клиент записывается не позже чем за столько часов до начала. */
  notice: number;
  /** И не дальше чем на столько дней вперёд. */
  ahead: number;
  /** За сколько часов до начала клиент ещё может отменить запись сам. null: сам не может. */
  cancel: number | null;
  /** Человек без входа в CRM видит, к кому записывается, и выбирает сам. Нет: его запишут к любому свободному. */
  choose: boolean;
}
export const newSlot = (): SlotRules => ({ minutes: 60, gap: 0, hours: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }], off: [], holidays: true, notice: 2, ahead: 30, cancel: 24, choose: true });
/** Поле базы, из которого форма берёт правила. */
export function sameSlot(same: string): { baseId: string; fieldId: string } {
  const at = same.lastIndexOf('.');
  return { baseId: same.slice(0, Math.max(at, 0)), fieldId: same.slice(at + 1) };
}
/** Правила для чужих глаз: форме снаружи нужно знать только, что время выбирают, а часы, роли и условия остаются внутри. */
export const outerSlot = (): SlotRules => ({ ...newSlot(), hours: [] });
/** Часы берутся из графика смен. */
export const byShift = (s: Pick<SlotRules, 'when'>): boolean => s.when === 'shift';
/** Поле, в котором время выбирают из свободного. */
export const isSlot = (f: Pick<FieldDef, 'type' | 'slot'> | undefined): boolean => f?.type === 'datetime' && !!f.slot;

/** К человеку, к строке базы или в общую очередь поля. Одно и то же место занято для всех полей и процессов сразу. */
export type Spot = `user:${string}` | `row:${string}` | `field:${string}`;

/** Ответ на вопрос «когда свободно». */
export interface FreeTimes {
  /** Часовой пояс компании: по нему нарезано время. */
  timezone: string;
  /** Сколько минут длится запись. */
  minutes: number;
  /** Из кого выбирает человек снаружи. Пусто: выбирать не из чего. Свои люди выбирают в соседнем поле. */
  spots: { id: string; name: string }[];
  /** К кому показано время. null: к любому, кто свободен. */
  who: string | null;
  /** Дни со свободным временем, время в UTC. */
  days: { date: string; times: string[] }[];
  /** С какой даты смотреть дальше. null: дальше записи нет. */
  next: string | null;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Последняя минута суток записывается как 24:00: приём до полуночи. */
export const isSlotTime = (s: string, end = false): boolean => TIME.test(s) || (end && s === '24:00');

/** Почему по таким правилам записаться нельзя. siblings: соседние поля. null: всё в порядке. */
export function slotProblem(f: FieldDef, siblings: FieldDef[]): string | null {
  const s = f.slot;
  if (!s) return null;
  const name = f.name;
  if (f.type !== 'datetime') return tr('Поле «{name}»: время для записи бывает только у типа «Дата и время»', { name });
  if (s.by) {
    const by = siblings.find((x) => x.id === s.by);
    if (!by || (by.type !== 'user' && by.type !== 'link')) return tr('Поле «{name}»: поля, к кому запись, больше нет. Выберите поле «Сотрудник» или «Связь с базой»', { name });
    if (by.type === 'link' && !by.linkBaseId) return tr('Поле «{name}»: у поля «{by}» не выбрана база', { name, by: by.name });
  }
  if (s.same) return null;
  if (!Number.isInteger(s.minutes) || s.minutes < 5 || s.minutes > 1440) return tr('Поле «{name}»: запись длится от 5 минут до суток', { name });
  if (byShift(s)) return siblings.find((x) => x.id === s.by)?.type === 'user' || s.roles?.length || s.team ? null : tr('Поле «{name}»: выберите, кто должен быть на смене: сотрудник из поля, роль или команда', { name });
  if (!s.hours.some((h) => h.days.length)) return tr('Поле «{name}»: выберите хотя бы один рабочий день', { name });
  if (s.hours.some((h) => !isSlotTime(h.from) || !isSlotTime(h.to, true) || h.from >= h.to)) return tr('Поле «{name}»: проверьте рабочие часы, начало должно быть раньше конца', { name });
  return null;
}
/** Выбор человека без входа: «время|к кому». Свои люди пишут, к кому, в соседнее поле. */
export const slotPick = (raw: unknown): string | null => (typeof raw === 'string' && raw.includes('|') ? raw.slice(raw.indexOf('|') + 1) || null : null);
/** Время начала по выбранному поясу, ЧЧ:ММ. */
export const formatInZone = (at: string, timezone: string): string => new Date(at).toLocaleTimeString(locale(), { timeZone: timezone, hour: '2-digit', minute: '2-digit' });
