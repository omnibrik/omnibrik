// Запись на время и бронь по дням: поля «Дата и время» и «Дата» с правилами. Человек выбирает только свободное.
import { kindOf, type FieldDef, type Filter } from './fields.ts';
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
  /** Правила и занятость берутся из поля базы: «id базы.id поля». Остальное, кроме by и service, тогда не нужно. */
  same?: string;
  /** Соседнее поле, к кому или к чему запись: «Сотрудник» или «Связь с базой». Нет значения: очередь одна на всех. */
  by?: string;
  /** Если by это сотрудник или часы берутся из смен: люди каких ролей принимают. Пусто: любые. */
  roles?: string[];
  /** Если by это связь: какие строки той базы подходят. Нет значения: все. */
  where?: Filter;
  /** Соседнее поле «Связь с базой», в котором выбирают услугу. От неё зависит, сколько длится запись и кто принимает. */
  service?: string;
  /** Числовое поле базы услуг: сколько минут занимает услуга. Нет значения: всегда minutes. Несколько услуг: минуты складываются. */
  serviceMinutes?: string;
  /** Поля базы услуг, в которых названы те, кто её делает: «Сотрудник» или связь. Пусто у самой услуги: подходят все. */
  serviceWho?: string[];
  /** Сколько длится запись, минут. Если длительность берут из услуги, то у услуги без своего числа. */
  minutes: number;
  /** Перерыв после каждой записи, минут. */
  gap: number;
  /** Через сколько минут начинается следующая возможная запись. Нет значения: сразу после обычной записи и перерыва. */
  step?: number;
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
/** Правила для чужих глаз: форме снаружи нужно знать только, что время выбирают и от каких её же полей оно зависит, а часы, роли и условия остаются внутри. */
export const outerSlot = (near: Pick<SlotRules, 'by' | 'service'> = {}): SlotRules => ({ ...newSlot(), hours: [], ...near });
/** Часы берутся из графика смен. */
export const byShift = (s: Pick<SlotRules, 'when'>): boolean => s.when === 'shift';
/** Поле, в котором время выбирают из свободного. */
export const isSlot = (f: Pick<FieldDef, 'type' | 'slot'> | undefined): boolean => f?.type === 'datetime' && !!f.slot;

// ——— Бронь по дням ———

/** Как вид поля называется в конструкторах. */
export const STAY_NAME = mark('Бронь по дням');
/** Поле «Дата» с такими правилами это первый день брони: заезд в квартиру, выдача вещи. */
export interface StayRules {
  /** Правила и занятость берутся из поля базы: «id базы.id поля». Остальное, кроме until и by, тогда не нужно. */
  same?: string;
  /** Соседнее поле «Дата»: до какого дня. */
  until: string;
  /** Соседнее поле «Связь с базой»: какое место занимают. Нет значения: место одно на всех. */
  by?: string;
  /** Какие строки той базы подходят. Нет значения: все. */
  where?: Filter;
  /** Последний день свободен для следующей брони: выезд и новый заезд в один день. Нет: последний день тоже занят, и бронь бывает на один день. */
  turn: boolean;
  /** Клиент бронирует не меньше и не больше чем на столько суток, а без turn дней. */
  min: number;
  max: number;
  /** За сколько дней до начала клиент ещё может забронировать. 0: на сегодня тоже можно. */
  notice: number;
  /** И не дальше чем на столько дней вперёд. */
  ahead: number;
  /** Дни, которые клиент занять не может, ГГГГ-ММ-ДД. */
  off: string[];
  /** За сколько дней до начала клиент ещё может отменить бронь сам. null: сам не может. */
  cancel: number | null;
  /** Человек без входа в CRM видит места и выбирает сам. Нет: ему достанется любое свободное. */
  choose: boolean;
}
export const newStay = (until = ''): StayRules => ({ until, turn: true, min: 1, max: 30, notice: 0, ahead: 365, off: [], cancel: 1, choose: true });
export const outerStay = (until: string, by?: string): StayRules => ({ ...newStay(until), ...(by ? { by } : {}) });
/** Поле, в котором выбирают свободные дни. */
export const isStay = (f: Pick<FieldDef, 'type' | 'stay'> | undefined): boolean => f?.type === 'date' && !!f.stay;
/** Поле держит чужое время или дни: два одинаковых значения у одного места не бывают. */
export const isBooked = (f: Pick<FieldDef, 'type' | 'slot' | 'stay'> | undefined): boolean => isSlot(f) || isStay(f);
/** Правила поля, и какие соседние поля в них названы. Без этих полей запись теряет смысл, а с их правкой меняется. */
export const bookedWith = (f: Pick<FieldDef, 'slot' | 'stay'>): string[] => [f.slot?.by, f.slot?.service, f.stay?.by, f.stay?.until].filter((x): x is string => !!x);
/** Первый день, когда место после брони уже свободно. */
export const stayFree = (turn: boolean, until: string): string => (turn || until >= '9999-12-31' ? until : new Date(Date.parse(`${until}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10));
/** На сколько суток бронь, а если последний день тоже занят, то на сколько дней. */
export const stayLength = (turn: boolean, from: string, until: string): number => Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + (turn ? 0 : 1);
export const stayText = (turn: boolean, n: number): string => (turn ? tr('{n} {n|сутки|суток|суток}', { n }) : tr('{n} {n|день|дня|дней}', { n }));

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
  /** Дни со свободным временем, время в UTC. У брони по дням это дни, с которых можно начать, а until самый поздний день, до которого место свободно. */
  days: { date: string; times: string[]; until?: string }[];
  /** С какой даты смотреть дальше. null: дальше записи нет. */
  next: string | null;
  /** Почему свободного нет, если дело не в занятости. */
  why?: string;
  /** Только у брони по дням: как считать дни. */
  stay?: Pick<StayRules, 'turn' | 'min' | 'max'>;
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
  if (s.service) {
    const near = siblings.find((x) => x.id === s.service);
    if (near?.type !== 'link' || !near.linkBaseId) return tr('Поле «{name}»: поля, в котором выбирают услугу, больше нет. Выберите поле «Связь с базой»', { name });
    if (s.service === s.by) return tr('Поле «{name}»: услуга и то, к кому запись, это разные поля', { name });
  }
  if (s.same) return null;
  if ((s.serviceMinutes || s.serviceWho?.length) && !s.service) return tr('Поле «{name}»: выберите поле, в котором стоит услуга', { name });
  if (s.serviceWho?.length && !s.by && !byShift(s)) return tr('Поле «{name}»: чтобы предлагать только тех, кто делает услугу, выберите, к кому запись', { name });
  if (s.step !== undefined && (!Number.isInteger(s.step) || s.step < 5 || s.step > 1440)) return tr('Поле «{name}»: между началами записей от 5 минут до суток', { name });
  if (!Number.isInteger(s.minutes) || s.minutes < 5 || s.minutes > 1440) return tr('Поле «{name}»: запись длится от 5 минут до суток', { name });
  if (byShift(s)) return siblings.find((x) => x.id === s.by)?.type === 'user' || s.roles?.length || s.team ? null : tr('Поле «{name}»: выберите, кто должен быть на смене: сотрудник из поля, роль или команда', { name });
  if (!s.hours.some((h) => h.days.length)) return tr('Поле «{name}»: выберите хотя бы один рабочий день', { name });
  if (s.hours.some((h) => !isSlotTime(h.from) || !isSlotTime(h.to, true) || h.from >= h.to)) return tr('Поле «{name}»: проверьте рабочие часы, начало должно быть раньше конца', { name });
  return null;
}
/** Может ли это поле базы услуг назвать тех, кто её делает. by: к кому запись; нет значения: к людям на смене. */
export const namesWho = (f: FieldDef, by: FieldDef | undefined, base: (id: string) => FieldDef[] | undefined): boolean =>
  by?.type === 'link' ? f.type === 'link' && f.linkBaseId === by.linkBaseId : kindOf(f) === 'user' || (f.type === 'link' && !!base(f.linkBaseId ?? '')?.some((x) => x.type === 'user'));
/** То же, что slotProblem, но для полей базы услуг: их знает не всякий, кто показывает правила. */
export function serviceProblem(f: FieldDef, siblings: FieldDef[], base: (id: string) => FieldDef[] | undefined): string | null {
  const s = f.slot;
  const there = s?.service && !s.same ? base(siblings.find((x) => x.id === s.service)?.linkBaseId ?? '') : undefined;
  if (!s || !there) return null;
  const { name } = f;
  if (s.serviceMinutes) {
    const m = there.find((x) => x.id === s.serviceMinutes);
    if (!m || kindOf(m) !== 'number') return tr('Поле «{name}»: числового поля, в котором указаны минуты услуги, больше нет', { name });
    if (m.personal) return tr('Поле «{name}»: «{field}» это личные данные, а длительность записи видят все', { name, field: m.name });
  }
  const by = siblings.find((x) => x.id === s.by);
  for (const id of s.serviceWho ?? []) {
    const w = there.find((x) => x.id === id);
    if (!w || !namesWho(w, by, base)) return tr('Поле «{name}»: по выбранному полю услуги нельзя понять, кто её делает. Подойдёт поле «Сотрудник» или связь с той базой, к которой записывают', { name });
  }
  return null;
}
/** Почему по таким правилам забронировать дни нельзя. siblings: соседние поля. null: всё в порядке. */
export function stayProblem(f: FieldDef, siblings: FieldDef[]): string | null {
  const s = f.stay;
  if (!s) return null;
  const { name } = f;
  if (f.type !== 'date') return tr('Поле «{name}»: бронь по дням бывает только у типа «Дата»', { name });
  const until = siblings.find((x) => x.id === s.until && x.id !== f.id);
  if (until?.type !== 'date' || until.stay) return tr('Поле «{name}»: выберите соседнее поле «Дата», до какого дня бронь', { name });
  if (s.by) {
    const by = siblings.find((x) => x.id === s.by);
    if (by?.type !== 'link' || !by.linkBaseId) return tr('Поле «{name}»: поля, в котором выбирают место, больше нет. Выберите поле «Связь с базой»', { name });
  }
  if (s.same) return null;
  if (![s.min, s.max].every((n) => Number.isInteger(n) && n >= 1 && n <= 366) || s.min > s.max) return tr('Поле «{name}»: проверьте, на сколько дней бронируют: от 1 до 366, и меньшее число раньше большего', { name });
  return null;
}
/** Выбор человека без входа: «время|к кому». Свои люди пишут, к кому, в соседнее поле. */
export const slotPick = (raw: unknown): string | null => (typeof raw === 'string' && raw.includes('|') ? raw.slice(raw.indexOf('|') + 1) || null : null);
/** Там, где в сутках двенадцать часов, ноль впереди не пишут: «3:30 PM», но «09:00». */
export const hourLook = (): 'numeric' | '2-digit' => (new Intl.DateTimeFormat(locale(), { hour: 'numeric' }).resolvedOptions().hour12 ? 'numeric' : '2-digit');
/** Время начала по выбранному поясу. */
export const formatInZone = (at: string, timezone: string): string => new Date(at).toLocaleTimeString(locale(), { timeZone: timezone, hour: hourLook(), minute: '2-digit' });
