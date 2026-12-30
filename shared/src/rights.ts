// Права. Их выдают ролям; у сотрудника может быть несколько ролей, и разрешение любой из них действует.

/** Чьи объекты доступны: ничьи, свои, своей команды, все. */
import { live } from './i18n.ts';
import type { Acts } from './watch.ts';

export type Scope = 'none' | 'own' | 'team' | 'all';
export const SCOPES: Record<Scope, string> = live({ none: 'Нет', own: 'Свои', team: 'Своей команды', all: 'Все' });
const RANK: Record<Scope, number> = { none: 0, own: 1, team: 2, all: 3 };
export const widest = (a: Scope, b: Scope): Scope => (RANK[a] >= RANK[b] ? a : b);

/** Общие права, не привязанные к конкретной базе или процессу. */
export const CAPS = live({
  users: 'Создавать, менять и блокировать сотрудников',
  teams: 'Управлять командами',
  roles: 'Создавать роли и менять права',
  bases: 'Создавать базы и менять их поля',
  processes: 'Создавать процессы и виды процессов',
  code: 'Добавлять код в процессы',
  sections: 'Собирать разделы меню',
  reports: 'Создавать отчёты',
  personal: 'Видеть личные данные',
  finance_view: 'Видеть все операции и счета',
  finance_operate: 'Проводить и отменять операции',
  finance_settings: 'Менять счета, статьи и бюджет',
  finance_close: 'Закрывать месяц',
  payroll_prepare: 'Готовить зарплатную ведомость',
  payroll_approve: 'Утверждать выплату зарплат',
  audit: 'Смотреть журнал действий',
  settings: 'Менять настройки системы, секреты и копии',
  sandbox: 'Создавать пробную копию, входить в неё под любой ролью и внедрять из неё',
  agents: 'Подключать ИИ-агентов',
  motivation: 'Настраивать комиссии, уровни и повышения',
  telegram: 'Подключать и настраивать Телеграм-ботов',
  time: 'Видеть учёт времени всех сотрудников',
  schedule: 'Вести график смен всех команд, виды смен и сколько людей нужно',
  news: 'Публиковать объявления для всей компании',
  knowledge: 'Управлять базой знаний: разделы и кому они открыты',
  modules: 'Ставить, обновлять и настраивать модули в пределах своих прав',
} as const);
export type Cap = keyof typeof CAPS;
export const CAP_IDS = Object.keys(CAPS) as Cap[];

/** Что роль даёт руководителю: видеть о людях своих команд и делать с ними. Кто никем не руководит, тому эти отметки ничего не открывают. */
export const LEAD_RIGHTS = live({
  accruals: 'Видит суммы комиссий, премий и штрафов',
  rates: 'Видит ставки комиссий и как они посчитаны',
  pay: 'Видит оклад, ставку часа и итог зарплаты',
  growth: 'Видит уровни и показатели',
  time: 'Видит рабочее время',
  bonus: 'Назначает премии и штрафы',
  hours: 'Одобряет и исправляет рабочее время',
  away: 'Указывает отпуска и замену',
  schedule: 'Составляет график смен и решает обмены',
} as const);
export type LeadRight = keyof typeof LEAD_RIGHTS;
export const LEAD_IDS = Object.keys(LEAD_RIGHTS) as LeadRight[];
/** То же самое коротко, для перечислений: «Руководителю закрыто: ставки комиссий, оклады». */
export const LEAD_SHORT: Record<LeadRight, string> = live({
  accruals: 'суммы комиссий, премий и штрафов', rates: 'ставки комиссий', pay: 'оклады', growth: 'уровни и показатели', time: 'рабочее время', bonus: 'премии и штрафы', hours: 'одобрение часов', away: 'отпуска', schedule: 'график смен',
});
export type LeadGrant = Partial<Record<LeadRight, boolean>>;
/** Пока в ролях ничего не отмечено, руководитель видит суммы, но не ставки и не оклады. */
export const LEAD_DEFAULT: Record<LeadRight, boolean> = { accruals: true, rates: false, pay: false, growth: true, time: true, bonus: true, hours: true, away: true, schedule: true };
/** Открыть это руководителям может тот, у кого есть одно из этих прав. */
export const LEAD_NEEDS: Record<LeadRight, Cap[]> = {
  accruals: ['payroll_prepare', 'payroll_approve', 'personal', 'motivation'], rates: ['payroll_prepare', 'payroll_approve', 'personal', 'motivation'], pay: ['payroll_prepare', 'payroll_approve', 'personal'],
  growth: ['motivation'], time: ['time'], bonus: ['payroll_prepare'], hours: ['time'], away: ['users'], schedule: ['schedule'],
};

export interface BaseGrant {
  view: Scope;
  create: boolean;
  edit: Scope;
  remove: Scope;
  import: boolean;
  export: boolean;
  /** id полей, которые роль не видит. */
  hidden: string[];
  /** id полей, которые роль видит, но не меняет. */
  readonly: string[];
  /** В чьих строках можно открывать секреты и скрытую часть значений. Нет значения: ни в чьих. */
  reveal?: Scope;
  /** Сколько можно посмотреть за час и за день. Нет значения: без предела. */
  limits?: ViewLimits;
}
/** Что считается: строки в списках, открытые карточки, раскрытые значения. */
export const VIEW_KINDS = live({ list: 'Строк в списках', card: 'Карточек открыто', reveal: 'Скрытых значений раскрыто' } as const);
export type ViewKind = keyof typeof VIEW_KINDS;
/** Записи журнала «Кто что открывал». */
export const SEEN_KINDS = live({ list: 'Смотрел список', card: 'Открыл карточку', reveal: 'Открыл скрытое', copy: 'Скопировал скрытое', export: 'Выгрузил базу', log: 'Смотрел этот отчёт' } as const);
export type SeenKind = keyof typeof SEEN_KINDS;
export interface ViewLimit {
  hour?: number | null;
  day?: number | null;
}
export type ViewLimits = Partial<Record<ViewKind, ViewLimit | null>>;
export interface ProcessGrant {
  start: boolean;
  /** Чьи заявки видны во вкладке «Контроль» и в списке заявок. */
  watch: Scope;
  edit: boolean;
}
export interface ViewGrant {
  view: boolean;
}

export const NO_BASE: BaseGrant = { view: 'none', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [] };
export const FULL_BASE: BaseGrant = { view: 'all', create: true, edit: 'all', remove: 'all', import: true, export: true, hidden: [], readonly: [], reveal: 'all' };
export const NO_PROCESS: ProcessGrant = { start: false, watch: 'none', edit: false };
export const FULL_PROCESS: ProcessGrant = { start: true, watch: 'all', edit: true };

/**
 * Права одной роли. Ключ '*' задаёт правило по умолчанию для всех объектов этого вида.
 * Для процесса сначала ищется сам процесс, потом его вид, потом '*'.
 */
export interface RoleAccess {
  roleId: string;
  admin: boolean;
  caps: Cap[];
  bases: Record<string, BaseGrant>;
  kinds: Record<string, ProcessGrant>;
  processes: Record<string, ProcessGrant>;
  sections: Record<string, ViewGrant>;
  reports: Record<string, ViewGrant>;
  calculators?: Record<string, ViewGrant>;
  /** Чья переписка с клиентами открыта в разделе «Входящие». Нет значения: ничья. */
  inbox?: Scope;
  /** Финансы каких наших компаний открыты этой роли. Нет значения: всех. */
  companies?: string[];
  /** Что роль даёт руководителю команды. Чего здесь нет, то действует как обычно: LEAD_DEFAULT. */
  lead?: LeadGrant;
  /** Поверх страниц баз видны имя сотрудника и время. */
  watermark?: boolean;
}
export interface Access {
  userId: string;
  teamId: string | null;
  /** Что входит в «свою команду»: она сама, а у руководителя ещё и все команды под ним. Нет поля: только она сама. */
  teamIds?: string[];
  /** Команды под моим руководством вместе с вложенными. */
  ledIds?: string[];
  /** Моя команда и все отделы над ней: оттуда приходят общие задачи роли. */
  upIds?: string[];
  /** Процессы, за которые человек отвечает: он видит все их заявки и может вмешаться, но сам процесс это менять не даёт. */
  ownIds?: string[];
  /** Что можно делать с чужой заявкой руководителю, ответственному и наблюдателю. Нет поля: как по умолчанию. */
  acts?: Acts;
  roles: RoleAccess[];
}

export const isAdmin = (a: Access) => a.roles.some((r) => r.admin);
export const can = (a: Access, cap: Cap) => a.roles.some((r) => r.admin || r.caps.includes(cap));

export function baseGrant(a: Access, baseId: string): BaseGrant {
  const list = a.roles.map((r) => (r.admin ? FULL_BASE : (r.bases[baseId] ?? r.bases['*'] ?? NO_BASE)));
  const seeing = list.filter((g) => g.view !== 'none' || g.create);
  const editing = list.filter((g) => g.edit !== 'none' || g.create);
  /** Самый широкий предел из ролей, которые дают посмотреть базу. Роль без предела снимает его совсем. */
  const limit = (kind: ViewKind, span: 'hour' | 'day'): number | null => {
    // Выданную строку открывают и без права на базу: тогда предел раскрытий берётся из любой роли, где он записан.
    const opening = list.filter((g) => (g.reveal ?? 'none') !== 'none');
    const found = (kind === 'reveal' ? (opening.length ? opening : list) : seeing).map((g) => g.limits?.[kind]?.[span] ?? null);
    return found.length && found.every((n) => n !== null) ? Math.max(...found) : null;
  };
  const limits: ViewLimits = {};
  for (const kind of Object.keys(VIEW_KINDS) as ViewKind[]) {
    const [hour, day] = [limit(kind, 'hour'), limit(kind, 'day')];
    if (hour !== null || day !== null) limits[kind] = { hour, day };
  }
  // Поле скрыто, только если его скрывают все роли, которые вообще видят базу.
  const common = (lists: string[][]) => (lists.length ? lists.reduce((x, y) => x.filter((id) => y.includes(id))) : []);
  return {
    view: list.reduce<Scope>((s, g) => widest(s, g.view), 'none'),
    create: list.some((g) => g.create),
    edit: list.reduce<Scope>((s, g) => widest(s, g.edit), 'none'),
    remove: list.reduce<Scope>((s, g) => widest(s, g.remove), 'none'),
    import: list.some((g) => g.import),
    export: list.some((g) => g.export),
    hidden: common(seeing.map((g) => g.hidden)),
    readonly: common(editing.map((g) => [...g.readonly, ...g.hidden])),
    reveal: list.reduce<Scope>((s, g) => widest(s, g.reveal ?? 'none'), 'none'),
    ...(Object.keys(limits).length ? { limits } : {}),
  };
}
/** Сотрудник может открыть скрытое в любой строке, которую видит. Только тогда ему можно искать по части и сортировать: иначе порядок выдал бы чужие значения. */
export const revealsAll = (g: Pick<BaseGrant, 'view' | 'reveal'>): boolean => (g.reveal ?? 'none') !== 'none' && widest(g.reveal!, g.view) === g.reveal;
/**
 * Сводное поле и поле из связанной строки: открыты ли человеку база и поля, из которых они посчитаны. Иначе число рассказало бы о закрытом.
 * needs собирает сервер, когда поле сохраняют. У остальных полей его нет, и они сюда не относятся.
 */
export const seesSource = (a: Access, f: { needs?: { base: string; fields: string[]; all: boolean }[] }): boolean =>
  (f.needs ?? []).every((n) => {
    const g = baseGrant(a, n.base);
    return (n.all ? g.view === 'all' : g.view !== 'none') && !n.fields.some((id) => g.hidden.includes(id));
  });
export const watermarked = (a: Access): boolean => a.roles.some((r) => r.watermark);

export function processGrant(a: Access, processId: string, kindId: string | null): ProcessGrant {
  const list = a.roles.map((r) =>
    r.admin ? FULL_PROCESS : (r.processes[processId] ?? (kindId ? r.kinds[kindId] : undefined) ?? r.kinds['*'] ?? NO_PROCESS),
  );
  return {
    start: list.some((g) => g.start),
    watch: list.reduce<Scope>((s, g) => widest(s, g.watch), 'none'),
    edit: list.some((g) => g.edit),
  };
}

export const sectionVisible = (a: Access, id: string) =>
  a.roles.some((r) => r.admin || (r.sections[id] ?? r.sections['*'])?.view);
export const reportVisible = (a: Access, id: string) =>
  a.roles.some((r) => r.admin || (r.reports[id] ?? r.reports['*'])?.view);

/** Собирает калькуляторы тот, кто строит разделы меню или процессы. */
export const buildsCalculators = (a: Access) => can(a, 'sections') || can(a, 'processes');
export const calculatorVisible = (a: Access, id: string) =>
  a.roles.some((r) => r.admin || (r.calculators?.[id] ?? r.calculators?.['*'])?.view);

/** Свои диалоги вместе с ничьими, своей команды или все. */
export const inboxScope = (a: Access): Scope => a.roles.reduce<Scope>((s, r) => widest(s, r.admin ? 'all' : (r.inbox ?? 'none')), 'none');

/** Общие права, которые открывают деньги. */
export const MONEY_CAPS: Cap[] = ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'personal'];
/** Наши компании, в которых действуют эти общие права. null: во всех. Роль без этих прав ничего не добавляет, даже если ограничений в ней нет. */
export function companiesOf(a: Access, caps: Cap[]): string[] | null {
  const roles = a.roles.filter((r) => r.admin || caps.some((c) => r.caps.includes(c)));
  if (roles.some((r) => r.admin || !r.companies)) return null;
  return [...new Set(roles.flatMap((r) => r.companies!))];
}
/** Какие компании и их счета видны по названиям в формах и конструкторах. null: все. Самих денег это не открывает. */
export function companyNames(a: Access): string[] | null {
  const roles = a.roles.filter((r) => r.admin || r.companies || r.caps.some((c) => c === 'processes' || c === 'roles' || MONEY_CAPS.includes(c)) || Object.values({ ...r.kinds, ...r.processes }).some((g) => g.edit));
  return roles.length && roles.every((r) => !r.admin && r.companies) ? [...new Set(roles.flatMap((r) => r.companies!))] : null;
}

/** Попадает ли объект с таким владельцем и командой в разрешённую область. */
export function inScope(a: Access, scope: Scope, ownerId: string | null, teamId: string | null): boolean {
  if (scope === 'all') return true;
  if (scope === 'none') return false;
  if (ownerId === a.userId) return true;
  return scope === 'team' && !!teamId && reachOf(a).includes(teamId);
}
export const reachOf = (a: Access): string[] => a.teamIds ?? (a.teamId ? [a.teamId] : []);
export const upOf = (a: Access): string[] => a.upIds ?? (a.teamId ? [a.teamId] : []);
export const leads = (a: Access, teamId: string | null | undefined): boolean => !!teamId && !!a.ledIds?.includes(teamId);
/** Даёт ли это роль руководителю. Решают роли, где отметку трогали: достаточно одной разрешающей. Не трогали нигде: как обычно. */
export function leadMay(a: Access, right: LeadRight): boolean {
  if (isAdmin(a)) return true;
  const set = a.roles.flatMap((r) => r.lead?.[right] ?? []);
  return set.length ? set.includes(true) : LEAD_DEFAULT[right];
}
/** Команды, о людях которых это право что-то открывает. */
export const ledFor = (a: Access, ...rights: LeadRight[]): string[] => (rights.some((r) => leadMay(a, r)) ? (a.ledIds ?? []) : []);
/** Человек руководит этой командой, и роль даёт ему это право. */
export const leadsFor = (a: Access, teamId: string | null | undefined, right: LeadRight): boolean => leads(a, teamId) && leadMay(a, right);
export const owns = (a: Access, processId: string): boolean => !!a.ownIds?.includes(processId);
/** Следит ли человек за работой других: командой, своим процессом или по праву роли. Для меню, сами права проверяет раздел. */
export const oversees = (a: Access): boolean =>
  isAdmin(a) || !!a.ledIds?.length || !!a.ownIds?.length || a.roles.some((r) => [...Object.values(r.kinds), ...Object.values(r.processes)].some((g) => g.watch === 'all' || (g.watch === 'team' && reachOf(a).length > 0)));
