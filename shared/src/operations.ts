// Договор операций: что разрешено ключу и какие события уходят наружу. Одно и то же читают сервер, страница настроек, MCP и модули.
import type { Filter } from './fields.ts';
import { mark } from './i18n.ts';

/** Что можно делать: каждая следующая ступень включает прошлую. remove: ещё и удалять, отменять. */
export type Level = 'none' | 'read' | 'write' | 'remove';
export const LEVELS: Record<Level, string> = { none: mark('Нельзя'), read: mark('Смотреть'), write: mark('Смотреть и менять'), remove: mark('Всё, и удалять') };
const RANK: Record<Level, number> = { none: 0, read: 1, write: 2, remove: 3 };
export const reaches = (have: Level, want: Level): boolean => RANK[have] >= RANK[want];

/** Разрешения, которые включают отдельно от разделов: у каждого своё предупреждение. */
export const EXTRAS = {
  personal: { name: mark('Личные данные'), about: mark('Поля с отметкой «Личное». Без этого разрешения их нет ни в одном ответе') },
  secrets: { name: mark('Открывать секреты и скрытые части'), about: mark('Поле «Секрет» и скрытые части телефона и почты. Каждое открытие попадает в журнал') },
  publish: { name: mark('Публиковать процессы'), about: mark('Без этого разрешения изменённый процесс остаётся черновиком, а публикует его человек') },
  roles: { name: mark('Менять роли и права'), about: mark('Кто что видит и может в системе') },
  code: { name: mark('Добавлять код'), about: mark('Шаги с кодом на JavaScript в процессах и калькуляторах') },
} as const;
export type Extra = keyof typeof EXTRAS;
export const EXTRA_IDS = Object.keys(EXTRAS) as Extra[];

/** О чём агент с полным доступом спрашивает человека. Снятая отметка: делает сам. */
export const ASK_BEFORE = {
  remove: { name: mark('Удаление насовсем и потеря значений'), about: mark('Удалить базу, поле, роль или процесс, отменить заявку, сменить тип поля, если часть значений при этом пропадёт') },
  money: { name: mark('Операции и выплаты'), about: mark('Операции, начисления, свой курс, ставки и комиссии, утверждение и выплата ведомости') },
  access: { name: mark('Права администратора и способы входа'), about: mark('Назначить администратора, уволить, сбросить сотруднику пароль или второй шаг, поменять способы входа, открыть всем скрытые значения') },
  upkeep: { name: mark('Обновление и восстановление CRM'), about: mark('Поставить новую версию CRM или программу моста, вернуть систему из копии') },
  send: { name: mark('Отправка данных в новый чужой сервис'), about: mark('Веб-хуки, подключённые сервисы, почтовые ящики, поставщик ИИ, новые запросы в процессах') },
  clients: { name: mark('Сообщения клиентам'), about: mark('Письма и сообщения настоящим людям от имени компании') },
} as const;
export type AskKind = keyof typeof ASK_BEFORE;
export const ASK_KINDS = Object.keys(ASK_BEFORE) as AskKind[];

/** Полный доступ ИИ-агента: всё, что может главный администратор. Включает его только администратор и только себе. */
export interface FullAccess {
  /** Перед чем агент всё равно спрашивает. */
  ask: AskKind[];
  /** Не возвращать вопросы и после того, как агент прочитал письма, переписку или формы клиентов. */
  trust: boolean;
  /** До какого времени действует, дальше остаются обычные разрешения. null: пока не выключат. */
  until: string | null;
}
export const fullAccess = (): FullAccess => ({ ask: [...ASK_KINDS], trust: false, until: null });

/** Разрешения ключа. Они только сужают права того, от чьего имени он работает, и никогда их не расширяют. */
export interface KeyRights {
  /** { bases: { '*': 'read', '<id базы>': 'write' }, inbox: { '*': 'read' } }. '*' действует на всё, что не названо отдельно. */
  scopes: Record<string, Record<string, Level>>;
  extras: Extra[];
  /** Только у подключений ИИ-агента. Из отдельных разрешений вместе с ним спрашивают лишь secrets, остальные уже внутри. */
  full?: FullAccess;
  /** Подключение ИИ-агента работает в пробной копии. В рабочей системе ему не открыто ничего. */
  place?: 'copy';
}
export const noRights = (): KeyRights => ({ scopes: {}, extras: [] });

export const levelOf = (r: KeyRights, scope: string, objectId = '*'): Level => {
  const list = Object.hasOwn(r.scopes, scope) ? r.scopes[scope] : {};
  return (Object.hasOwn(list, objectId) ? list[objectId] : list['*']) ?? 'none';
};
/** Самое широкое, что разрешено в разделе хотя бы для одного объекта. */
export const widestLevel = (r: KeyRights, scope: string): Level =>
  Object.values(r.scopes[scope] ?? {}).reduce<Level>((a, b) => (reaches(a, b) ? a : b), 'none');
export const hasExtra = (r: KeyRights, x: Extra): boolean => r.extras.includes(x);

/** Раздел разрешений, как его видит страница настроек. */
export interface ScopeView {
  id: string;
  name: string;
  about: string;
  /** Разрешение можно дать на отдельные объекты. */
  objects: { id: string; name: string }[] | null;
  /** Какие ступени в этом разделе имеют смысл. */
  levels: Level[];
}
export interface OperationView {
  id: string;
  title: string;
  about: string;
  scopes: string[];
  kind: Exclude<Level, 'none'>;
  extra: Extra | null;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  example: Record<string, unknown>;
}

// ——— Ключи ———

export type KeyState = 'active' | 'expired' | 'revoked' | 'stopped';
export interface KeyView {
  id: string;
  name: string;
  /** Начало ключа: по нему ключ узнают, целиком его не покажут. */
  hint: string;
  /** Где создан: api, agent (подключение ИИ-агента). */
  source: string;
  state: KeyState;
  /** Почему ключ не работает, хотя не отозван и не просрочен. */
  why: string | null;
  /** От чьего имени работает. */
  userId: string;
  agent: boolean;
  /** Кто за ключ отвечает. */
  ownerId: string;
  rights: KeyRights;
  ips: string[];
  rate: number;
  expiresAt: string | null;
  createdAt: string;
  seenAt: string | null;
  seenIp: string | null;
  mayChange: boolean;
}
export const RATE_DEFAULT = 100;

// ——— Веб-хуки ———

/** Виды событий. Имена это часть договора: их не переименовывают. */
export const HOOK_EVENTS = {
  'row.created': { name: mark('Строка создана'), about: 'base' },
  'row.changed': { name: mark('Строка изменена'), about: 'base' },
  'row.deleted': { name: mark('Строка удалена'), about: 'base' },
  'request.started': { name: mark('Заявка началась'), about: 'process' },
  'request.finished': { name: mark('Заявка закончилась'), about: 'process' },
  'request.stuck': { name: mark('Заявка застряла'), about: 'process' },
  'task.created': { name: mark('Задача появилась'), about: 'process' },
  'task.done': { name: mark('Задача выполнена'), about: 'process' },
  'message.received': { name: mark('Сообщение пришло'), about: 'inbox' },
  'person.hired': { name: mark('Человек принят'), about: 'people' },
  'person.dismissed': { name: mark('Человек уволен'), about: 'people' },
} as const satisfies Record<string, { name: string; about: 'base' | 'process' | 'inbox' | 'people' }>;
export type HookEvent = keyof typeof HOOK_EVENTS;
export const HOOK_EVENT_IDS = Object.keys(HOOK_EVENTS) as HookEvent[];
export const hookAbout = (e: HookEvent): 'base' | 'process' | 'inbox' | 'people' => HOOK_EVENTS[e].about;

export interface HookSettings {
  name: string;
  url: string;
  events: HookEvent[];
  /** Только эти базы и процессы. null: все. */
  bases: string[] | null;
  processes: string[] | null;
  /** Условие на строку. Работает, когда выбрана одна база. Проверяется по строке после изменения. */
  filter: Filter | null;
  /** Добавлять номер, название, состояние, имена и текст сообщения. Без этого уходят только id, вид события и ссылка. */
  details: boolean;
  /** id полей, значения которых уходят в теле. Работает, когда выбрана одна база или один процесс. */
  fields: string[];
  /** Среди выбранных полей могут быть личные. */
  personal: boolean;
  active: boolean;
}
export interface HookView extends HookSettings {
  id: string;
  /** Почему система выключила веб-хук сама. */
  stopped: string | null;
  /** До этого времени подходят оба секрета: старый и новый. */
  oldSecretUntil: string | null;
  createdBy: string | null;
  createdAt: string;
  lastOkAt: string | null;
  waiting: number;
  failed: number;
}
export type DeliveryState = 'waiting' | 'ok' | 'failed';
export interface DeliveryView {
  id: string;
  hookId: string;
  event: HookEvent | 'test';
  state: DeliveryState;
  attempts: number;
  createdAt: string;
  nextAt: string | null;
  sentAt: string | null;
  /** Код ответа и причина последней неудачи. */
  status: number | null;
  error: string | null;
  body: string;
}
