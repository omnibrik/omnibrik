// «Присмотр»: что застряло и почему. Слова для причин здесь одни и те же для экрана, уведомления и ИИ-агента.
import type { FieldDef, RowData } from './fields.ts';
import { locale, mark, type Phrase, told, tr } from './i18n.ts';



/** Причины, от самой срочной. */
export const WHY = {
  error: mark('Остановлена ошибкой'),
  blocked: mark('Не получается'),
  returns: mark('Много возвратов'),
  late: mark('Просрочена'),
  slow: mark('Стоит дольше обычного'),
} as const;
export type Why = keyof typeof WHY;
export const WHY_IDS = Object.keys(WHY) as Why[];
export const STEP_WHY = {
  step_returns: mark('Необычно много возвратов'),
  step_errors: mark('Необычно много ошибок'),
  step_late: mark('Необычно много просрочек'),
} as const;
export type StepWhy = keyof typeof STEP_WHY;

// ——— Настройка ———

/** О чём писать. steps: испортился сам шаг, а не отдельная заявка. */
export type Cause = Why | 'steps';
export const CAUSES: Record<Cause, string> = {
  error: mark('Заявку остановила ошибка'), blocked: mark('Исполнитель нажал «Не получается»'), returns: mark('Заявку много раз вернули'),
  slow: mark('Заявка стоит дольше обычного'), late: mark('Прошёл срок шага'), steps: mark('Шаг стал идти хуже обычного'),
};
export type Boss = 'owners' | 'lead';
export const BOSSES: Record<Boss, string> = { owners: mark('Ответственным за процесс'), lead: mark('Руководителю команды') };
export type Tell = 'now' | 'daily' | 'never';
export const TELLS: Record<Tell, string> = { now: mark('Сразу'), daily: mark('Одной сводкой в день'), never: mark('Не писать, только показывать') };

/** Когда тревожить и кому об этом писать. Общие правила задаёт компания, процесс хранит только то, чем отличается. */
export interface WatchRules {
  /** Застряла, если стоит на шаге дольше стольких рабочих часов. null: сравнивать с обычным временем шага. */
  hours: number | null;
  /** Во сколько раз дольше обычного. Действует, когда hours не задан. */
  times: number;
  /** Тревожить, когда вернули на доработку больше стольких раз. */
  returns: number;
  about: Cause[];
  to: Boss[];
  tell: Tell;
}

/** Что можно сделать с чужой заявкой. */
export type Act = 'remind' | 'pass' | 'cancel' | 'retry';
export const ACTS: Record<Act, string> = { remind: mark('Напоминать исполнителю'), pass: mark('Передавать задачу другому'), cancel: mark('Отменять заявку'), retry: mark('Повторять шаг после ошибки') };
/** lead: руководитель команды, own: ответственный за процесс, watch: роль открывает ему чужие заявки. */
export type Group = 'lead' | 'own' | 'watch';
export type Acts = Record<Group, Act[]>;

/** Общие настройки «Присмотра». */
export interface WatchSettings {
  /** Правила для процессов, у которых нет своих. */
  rules: WatchRules;
  /** Раньше стольких рабочих часов не тревожить, каким бы быстрым шаг ни был. null: рабочий день. */
  floor: number | null;
  /** Сколько рабочих дней ждать, пока обычное время шага неизвестно. */
  unknown: number;
  /** Обычное время известно, когда шаг прошли хотя бы столько раз. */
  usualFrom: number;
  /** Когда плох сам шаг: за days дней прошло не меньше from заявок, плохих не меньше share процентов и в times раз больше обычного. */
  steps: { days: number; from: number; share: number; times: number };
  /** Когда приходит сводка, по часам компании. null: в начале рабочего дня. */
  digestAt: string | null;
  /** Об одном процессе писать не чаще, чем раз в столько минут. */
  pause: number;
  /** Об одной задаче напоминать не чаще, чем раз в столько минут. */
  remind: number;
  /** Сколько месяцев хранить закрытые случаи. null: пока есть заявка. */
  keep: number | null;
  /** Кому открыта вкладка «Люди». Администратору всегда. */
  people: 'both' | 'lead' | 'own' | 'none';
  /** Что видно о человеке, кроме его задач. last: когда последний раз что-то делал, done: сколько закрыл. */
  shows: { last: boolean; done: boolean };
  /** Чужой черновик: none не виден совсем, time видно, что он есть и когда менялся, text видно и содержимое. */
  drafts: 'none' | 'time' | 'text';
  acts: Acts;
}
export const WATCH_SETTINGS: WatchSettings = {
  rules: { hours: null, times: 3, returns: 2, about: ['error', 'blocked', 'returns', 'slow', 'steps'], to: ['owners', 'lead'], tell: 'now' },
  floor: null, unknown: 3, usualFrom: 5, steps: { days: 7, from: 10, share: 20, times: 1.5 }, digestAt: null, pause: 30, remind: 60, keep: null,
  people: 'both', shows: { last: true, done: true }, drafts: 'time',
  acts: { lead: ['remind', 'pass', 'cancel'], own: ['remind', 'pass', 'cancel', 'retry'], watch: ['remind'] },
};
export const HOURS_MAX = 2000;
/** Чего администратор не выбирал, то по умолчанию. */
export const settingsOf = (saved: Partial<WatchSettings> | null | undefined): WatchSettings => {
  const D = WATCH_SETTINGS;
  return { ...D, ...saved, rules: { ...D.rules, ...saved?.rules }, steps: { ...D.steps, ...saved?.steps }, shows: { ...D.shows, ...saved?.shows }, acts: { ...D.acts, ...saved?.acts } };
};
/** Правила процесса: своё поверх общего. */
export const rulesOf = (own: Partial<WatchRules> | null | undefined, common: WatchRules = WATCH_SETTINGS.rules): WatchRules => ({ ...common, ...own });
/** Сколько рабочих минут заявке можно стоять на шаге. day: минут в рабочем дне. */
export const limitOf = (r: WatchRules, usual: number | null, day: number, s: WatchSettings = WATCH_SETTINGS): number =>
  r.hours !== null ? r.hours * 60 : usual === null ? s.unknown * day : Math.max(s.floor === null ? day : s.floor * 60, usual * r.times);

/** GET /api/settings/watch */
export interface WatchSetup {
  settings: WatchSettings;
  /** У скольких процессов есть свои правила. */
  own: number;
}

export interface WatchTask {
  id: string;
  title: string;
  /** Кто выполняет. null: никто не взял или выполняет человек по ссылке. */
  userId: string | null;
  /** Название внешнего участника. */
  external: string | null;
  dueAt: string | null;
  /** Когда человек последний раз правил черновик. */
  draftAt: string | null;
  /** Черновик можно прочитать: GET /api/watch/drafts/:id. */
  draftOpen: boolean;
  remindedAt: string | null;
  /** Просит передать задачу другому. */
  pass: boolean;
}
/** Место, где стоит заявка. В параллельных ветках одна заявка может застрять в нескольких. */
export interface StuckItem {
  key: string;
  requestId: string;
  no: number;
  title: string;
  processId: string;
  teamId: string | null;
  stepId: string;
  step: string;
  why: Why;
  /** Главная причина целой фразой. */
  text: string;
  /** Остальные причины. */
  more: string[];
  since: string;
  /** Сколько стоит, рабочих минут. */
  minutes: number;
  usual: number | null;
  tasks: WatchTask[];
  can: { remind: boolean; pass: boolean; retry: boolean };
}
/** GET /api/watch/requests?process=&why=&team=&user=&limit=&offset= */
export interface StuckPage {
  total: number;
  items: StuckItem[];
  counts: Record<Why, number>;
  /** Минут в рабочем дне: без этого не сказать, что «3 дня» это рабочие дни. */
  day: number;
  /** Напоминать об одной задаче можно раз в столько минут. */
  remind: number;
}
/** Проблема самого шага, а не отдельной заявки. */
export interface StepProblem {
  processId: string;
  stepId: string;
  step: string;
  why: StepWhy;
  text: string;
  /** Заявок за неделю и сколько из них плохих. */
  all: number;
  bad: number;
  /** Обычная доля, проценты. null: сравнить не с чем. */
  usual: number | null;
}
export interface WatchProcess {
  id: string;
  name: string;
  icon: string;
  kindId: string;
  open: number;
  stuck: number;
  late: number;
  returned: number;
  failed: number;
  /** Время заявки от запуска до конца, рабочих минут: за неделю и обычно. null: мало законченных. */
  time: { now: number | null; usual: number | null };
  /** Самый проблемный шаг. */
  worst: { stepId: string; step: string; text: string } | null;
  /** Чем правила процесса отличаются от общих. null: как у всех. */
  own: Partial<WatchRules> | null;
  /** Может ли смотрящий менять правила. */
  setup: boolean;
}
/** GET /api/watch/processes */
export interface WatchProcesses {
  items: WatchProcess[];
  day: number;
  /** Общие правила и порог, раньше которого не тревожим, в рабочих минутах. */
  common: WatchRules;
  floor: number;
  /** Открыта ли смотрящему вкладка «Люди». */
  people: boolean;
}

export interface PersonTask {
  id: string;
  title: string;
  requestId: string;
  no: number;
  requestTitle: string;
  processId: string;
  /** С какого времени задача у этого человека. */
  since: string;
  dueAt: string | null;
  late: boolean;
  /** Не получается: что мешает. */
  blocked: { note: string; pass: boolean } | null;
  draftAt: string | null;
  draftOpen: boolean;
  rowsDone: number;
  rowsTotal: number;
  remindedAt: string | null;
  can: { remind: boolean; pass: boolean };
}
export interface WatchPerson {
  id: string;
  name: string;
  teamId: string | null;
  away: boolean;
  /** Последнее дело в заявках: сдал, взял, поправил черновик, закончил строку. */
  lastAt: string | null;
  /** Учёт времени. null: он не ведётся или смотрящему не открыт. */
  time: { seenAt: string | null; shift: 'work' | 'pause' | null } | null;
  /** Сколько закрыл. null: администратор это скрыл. */
  today: number | null;
  week: number | null;
  /** Сколько задач открыто. В tasks первые из них: сначала срочные. */
  open: number;
  tasks: PersonTask[];
  /** Задачи в заявках, которые смотрящему не открыты: только сколько их. */
  hidden: number;
}
/** GET /api/watch/people */
export interface WatchPeople {
  people: WatchPerson[];
  shows: WatchSettings['shows'];
  remind: number;
}
/** GET /api/watch/drafts/:id: черновик открытой задачи, если администратор разрешил их читать. */
export interface WatchDraft {
  at: string;
  comment: string;
  fields: FieldDef[];
  data: RowData;
  labels: Record<string, string>;
}
/** POST /api/watch/remind */
export interface RemindReply {
  done: string[];
  failed: { id: string; message: string }[];
}

// ——— Слова ———

const low = (s: string) => s.slice(0, 1).toLowerCase() + s.slice(1);
const number = (n: number) => n.toLocaleString(locale(), { maximumFractionDigits: 1 });
/** Рабочее время словами: день это рабочий день компании. 540 минут при девятичасовом дне это «1 день». */
export function workText(minutes: number, day: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (!m) return tr('меньше минуты');
  if (m < 60) return tr('{n} {n|минута|минуты|минут}', { n: m });
  if (m < day) {
    const h = m < 600 ? Math.round(m / 30) / 2 : Math.round(m / 60);
    // Половина часа читается как «2,5 часа», поэтому форма слова берётся отдельно.
    return Number.isInteger(h) ? tr('{n} {n|час|часа|часов}', { n: h }) : tr('{h} часа', { h: number(h) });
  }
  const days = Math.floor(m / day);
  const h = Math.floor((m - days * day) / 60);
  return days < 3 && h ? tr('{n} {n|день|дня|дней} {h} ч', { n: days, h }) : tr('{n} {n|день|дня|дней}', { n: Math.round(m / day) });
}

interface CaseFacts {
  kind: Why | StepWhy;
  step: string;
  data: Record<string, unknown>;
}
/** Причина одной фразой. minutes: сколько уже стоит, у просрочки сколько прошло после срока. */
export function whyText(c: CaseFacts, minutes: number, usual: number | null, day: number): string {
  const { step, data } = c;
  const n = Number(data.n ?? 0);
  if (c.kind === 'error') return tr('Шаг «{step}» остановлен. {why}', { step, why: data.why ? told(data.why as Phrase) : String(data.text ?? '') });
  if (c.kind === 'blocked') return tr('Не получается «{step}»: {why}', { step, why: String(data.note ?? '') });
  if (c.kind === 'returns') return tr('Вернули на доработку {n} {n|раз|раза|раз}', { n });
  if (c.kind === 'late') return minutes < 1 ? tr('Срок шага «{step}» прошёл', { step }) : tr('Срок шага «{step}» прошёл, опаздывает на {time}', { step, time: workText(minutes, day) });
  if (c.kind === 'slow') return usual === null ? tr('{time} на шаге «{step}» без движения', { time: workText(minutes, day), step }) : tr('{time} на шаге «{step}», обычно {usual}', { time: workText(minutes, day), step, usual: workText(usual, day) });
  const o = { step, bad: Number(data.bad), all: Number(data.all), share: Math.round(Number(data.usual ?? 0)), days: Number(data.days ?? 7) };
  const known = typeof data.usual === 'number';
  if (c.kind === 'step_returns') return known ? tr('На шаге «{step}» за {days} {days|день|дня|дней} вернули {bad} из {all} {all|заявки|заявок|заявок}, обычно {share}%', o) : tr('На шаге «{step}» за {days} {days|день|дня|дней} вернули {bad} из {all} {all|заявки|заявок|заявок}', o);
  if (c.kind === 'step_errors') return known ? tr('На шаге «{step}» за {days} {days|день|дня|дней} остановились ошибкой {bad} из {all} {all|заявки|заявок|заявок}, обычно {share}%', o) : tr('На шаге «{step}» за {days} {days|день|дня|дней} остановились ошибкой {bad} из {all} {all|заявки|заявок|заявок}', o);
  return known ? tr('На шаге «{step}» за {days} {days|день|дня|дней} просрочили {bad} из {all} {all|заявки|заявок|заявок}, обычно {share}%', o) : tr('На шаге «{step}» за {days} {days|день|дня|дней} просрочили {bad} из {all} {all|заявки|заявок|заявок}', o);
}

/** Правила процесса обычной фразой: её видят и под настройкой, и агент. */
export function rulesText(r: WatchRules): string {
  const when = r.hours === null ? tr('Заявка застряла, если стоит на шаге дольше обычного в {n} {n|раз|раза|раз}.', { n: r.times }) : tr('Заявка застряла, если стоит на шаге больше {n} {n|рабочего часа|рабочих часов|рабочих часов}.', { n: r.hours });
  const back = tr('Тревожить, если её вернули на доработку больше {n} {n|раза|раз|раз}.', { n: r.returns });
  if (r.tell === 'never' || !r.to.length || !r.about.length) return [when, back, tr('Никому не писать, только показывать в «Присмотре».')].join(' ');
  const list = (names: string[]) => names.map((x) => low(tr(x))).join(', ');
  return [when, back, tr('Кому писать: {list}.', { list: list(r.to.map((x) => BOSSES[x])) }), tr('Когда писать: {when}.', { when: low(tr(TELLS[r.tell])) }), tr('О чём: {list}.', { list: list(r.about.map((x) => CAUSES[x])) })].join(' ');
}
