// Модуль: один файл JSON, который добавляет в CRM базы, процессы, шаги, кнопки, страницы, каналы и код. В интерфейсе это «Модуль», в коде plugin.
// Проверяет файл server/src/modules/plugins/schema.ts, руководство для автора: get_guide с topic "modules" и examples/modules.
import type { ConfigDoc } from './config/doc.ts';
import type { FieldDef, Json } from './fields.ts';
import { lang, mark, type Lang } from './i18n.ts';
import type { HookEvent, Level } from './operations.ts';
import type { ScheduleStart } from './process.ts';
import type { ActKind } from './talk.ts';

/**
 * Версия договора с модулями. Растёт, только когда старый файл пришлось бы читать иначе; новое необязательное свойство её не меняет.
 * Старая версия работает, пока её не объявят устаревшей, а от объявления до отключения проходит не меньше двух выпусков CRM.
 */
export const PLUGIN_FORMAT = 1;
export const OLDEST_FORMAT = 1;
/** Больше не поддержит ни один разумный модуль, а вредный файл не займёт память. */
export const PLUGIN_MAX = 1024 * 1024;

/** Текст на нескольких языках. Просто строка: один и тот же на всех. */
export type Words = string | Partial<Record<Lang, string>>;
/** На языке l, нет его: на английском, нет и его: на первом, какой есть. */
export const say = (w: Words | undefined, l: Lang = lang()): string => (typeof w === 'object' ? w[l] || w.en || Object.values(w).find(Boolean) || '' : (w ?? ''));

/** Чем выполняется: функция из code, запрос к серверу разработчика (путь от service.url) или инструмент MCP. */
export type Handler = { fn: string } | { url: string } | { tool: string };

/** Что просит модуль. of: own только то, что он создал сам, chosen только базы и процессы, выбранные в его настройках, all всё. */
export interface PluginRight {
  /** Раздел разрешений, тот же, что в ключах API: bases, processes, inbox, files, people, reports, money… Либо personal: поля с отметкой «Личное». */
  scope: string;
  level: Exclude<Level, 'none'>;
  of: 'own' | 'chosen' | 'all';
  why: Words;
}
/** Куда уходят данные. *.example.com разрешает все адреса внутри. */
export interface PluginHost {
  host: string;
  why: Words;
}

export type SettingKind = 'text' | 'long' | 'number' | 'bool' | 'choice' | 'secret' | 'base' | 'field' | 'process';
export interface PluginSetting {
  id: string;
  name: Words;
  about?: Words;
  kind: SettingKind;
  required?: boolean;
  default?: Json;
  /** Для choice. */
  options?: { id: string; label: Words }[];
  /** Для field: id настройки с базой. */
  of?: string;
  /** Для secret: на какой адрес его можно отправить. Нет значения: на любой из hosts. */
  host?: string;
}

/** Поле шага, формы или таблицы. Подмножество поля базы. */
export type PluginField = Pick<FieldDef, 'id' | 'type' | 'required' | 'currency'> & { name: Words; hint?: Words; options?: { id: string; label: Words }[] };

export interface PluginStep {
  id: string;
  name: Words;
  about?: Words;
  inputs: PluginField[];
  outputs: PluginField[];
  run: Handler;
  /** Сколько часов ждать ответа, если сервер разработчика ответил 202 и пришлёт результат позже. */
  waitHours: number;
}
export interface PluginEvent {
  on: HookEvent;
  run: Handler;
  /** Адреса баз модуля (bases.rooms) или id настроек с базой. Пусто: все, что открыты модулю. */
  bases: string[];
  processes: string[];
}
export interface PluginSchedule extends Omit<ScheduleStart, 'kind'> {
  id: string;
  run: Handler;
}
export type Place = 'row' | 'request' | 'form';
/** Кнопка в карточке строки, в заявке или в форме строки. В форме функция возвращает { set }: значения встают в поля, а сохраняет их человек. */
export interface PluginButton {
  id: string;
  name: Words;
  icon: string;
  place: Place;
  /** Для row и form: адрес базы модуля или id настройки с базой. Пусто: любая открытая модулю. */
  bases: string[];
  /** Для request. */
  processes: string[];
  confirm?: Words;
  run: Handler;
}
/** Адрес, на который пишет чужой сервис. answer true: он ждёт то, что вернёт функция; иначе сразу получит «принято». */
export interface PluginHook {
  id: string;
  name: Words;
  run: Handler;
  answer: boolean;
}
export interface PluginChannel {
  id: string;
  name: Words;
  icon: string;
  /** Чем канал называет человека. */
  address: 'phone' | 'email' | 'nick' | 'id';
  /** Знаков в сообщении. */
  text: number;
  files: number;
  /** Можно написать первым. */
  first: boolean;
  /** Нет значения: канал только принимает. */
  send?: Handler;
  /** Дальше то же, что у встроенных каналов: server/src/core/channels.ts, Channel. */
  note?: Words;
  oneByOne: boolean;
  firstBy?: 'phone' | 'nick';
  replyHours?: number;
  acts?: Partial<Record<ActKind, number>>;
  reactions?: string[];
  voice?: string[];
  act?: Handler;
}
/** Панель в карточке строки или заявки либо страница для раздела меню. */
export interface PluginPanel {
  id: string;
  name: Words;
  place: 'row' | 'request' | 'section';
  bases: string[];
  processes: string[];
  /** blocks: функция возвращает готовые блоки CRM. html: своя страница из pages. url: страница с сервера разработчика. */
  view: { blocks: string } | { html: string } | { url: string };
  /** Функции, которые может вызвать эта страница. Остальные ей закрыты. */
  actions: string[];
  /** Начальная высота своей страницы, px. */
  height: number;
}

export interface PluginFile {
  format: number;
  /** Имя навсегда, латиницей: example.stock. По нему узнают обновление. */
  id: string;
  name: Words;
  about: Words;
  version: string;
  author: { name: string; url?: string };
  /** С какой версии CRM работает. */
  crm: string;
  icon: string;
  rights: PluginRight[];
  hosts: PluginHost[];
  /** Чьими шагами пользуются процессы модуля: id других модулей. */
  needs: string[];
  settings: PluginSetting[];
  /** Часть единого документа настройки: базы, процессы, разделы, отчёты, документы, калькуляторы. Любой текст в ней бывает Words: на одном языке её отдаёт speak. */
  config: ConfigDoc['parts'];
  steps: PluginStep[];
  events: PluginEvent[];
  schedule: PluginSchedule[];
  buttons: PluginButton[];
  hooks: PluginHook[];
  channels: PluginChannel[];
  panels: PluginPanel[];
  /** Функция, которая проверяет связь после настройки. Возвращает { ok, text }. */
  check?: Handler;
  /** Программа разработчика: запросы к ней подписаны, как веб-хуки. */
  service?: { url: string };
  /** Сервер MCP. key: id настройки с ключом. */
  mcp?: { url: string; name: Words; key?: string; header?: string };
  /** Модуль JavaScript: export async function …(input) { … crm.call(…) }. */
  code: string;
  /** Свои страницы: { имя: HTML }. */
  pages: Record<string, string>;
  /** Подпись автора Ed25519. */
  sign?: { key: string; value: string };
}

// ——— Сравнение ———

/** 1.10.0 новее 1.9.2. Отрицательное: a старше b. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split('-')[0].split('.').map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

const HOST = /^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]+(:\d{1,5})?$/;
export const isHost = (s: string): boolean => HOST.test(s) || /^localhost(:\d{1,5})?$/.test(s);
/** Подходит ли адрес под то, что показали администратору. Порт, если он назван, должен совпасть. */
export function hostFits(allowed: string, url: URL): boolean {
  const [name, port] = allowed.split(':');
  const own = url.port || (url.protocol === 'http:' ? '80' : '443');
  if (port ? port !== own : !['80', '443'].includes(own)) return false;
  const host = url.hostname.toLowerCase();
  return name.startsWith('*.') ? host.endsWith(name.slice(1)) && host.length > name.length - 1 : host === name;
}

const RANK: Record<Level, number> = { none: 0, read: 1, write: 2, remove: 3 };
/** all шире остальных. own и chosen это разные объекты, поэтому друг друга не покрывают. */
const covers = (a: Pick<PluginRight, 'scope' | 'level' | 'of'>, b: Pick<PluginRight, 'scope' | 'level' | 'of'>) => a.scope === b.scope && RANK[a.level] >= RANK[b.level] && (a.of === 'all' || a.of === b.of);
/** Что в новом списке шире одобренного. */
export const widerRights = (old: PluginRight[], next: PluginRight[]): PluginRight[] => next.filter((r) => !old.some((o) => covers(o, r)));
export const widerHosts = (old: string[], next: string[]): string[] => next.filter((h) => !old.includes(h) && !old.some((o) => o.startsWith('*.') && h.endsWith(o.slice(1))));

/** Все адреса, куда модуль может отправить данные: и из кода, и со своих страниц, и через сервер разработчика. */
export function hostsOf(f: Pick<PluginFile, 'hosts' | 'service' | 'mcp' | 'panels'>): PluginHost[] {
  const out = [...f.hosts];
  const add = (url: string, why: Words) => {
    const { host } = new URL(url);
    if (!out.some((x) => x.host === host)) out.push({ host, why });
  };
  if (f.service) add(f.service.url, { ru: 'Программа разработчика этого модуля', en: 'The developer’s own service' });
  if (f.mcp) add(f.mcp.url, { ru: 'Инструменты сервиса для шагов процессов', en: 'Service tools used by process steps' });
  for (const p of f.panels) if ('url' in p.view && /^https?:/.test(p.view.url)) add(p.view.url, { ru: 'Страница разработчика внутри CRM', en: 'The developer’s page inside the CRM' });
  return out;
}

export const EVERY_HANDLER = (f: PluginFile): Handler[] => [
  ...f.steps.map((x) => x.run), ...f.events.map((x) => x.run), ...f.schedule.map((x) => x.run), ...f.buttons.map((x) => x.run), ...f.hooks.map((x) => x.run),
  ...f.channels.flatMap((x) => [...(x.send ? [x.send] : []), ...(x.act ? [x.act] : [])]), ...(f.check ? [f.check] : []),
];

// ——— Готовые блоки страницы модуля ———

export type Tone = 'good' | 'bad' | 'warn';
export interface PageButton {
  label: string;
  /** Функция из actions панели. */
  run: string;
  data?: Json;
  confirm?: string;
  main?: boolean;
}
export type PageBlock =
  | { kind: 'text'; text: string }
  | { kind: 'numbers'; items: { label: string; value: string | number; hint?: string; tone?: Tone }[] }
  | { kind: 'table'; title?: string; columns: { id: string; name: string; type?: 'text' | 'number' | 'date' }[]; rows: { cells: Record<string, Json>; link?: string; tone?: Tone; buttons?: PageButton[] }[]; empty?: string }
  | { kind: 'form'; title?: string; fields: { id: string; name: string; type: FieldDef['type']; required?: boolean; hint?: string; options?: { id: string; label: string }[] }[]; values?: Record<string, Json>; button: string; run: string; data?: Json }
  | { kind: 'buttons'; items: PageButton[] };
/** Что вернула функция страницы, кнопки или формы. */
export interface PageAnswer {
  blocks?: PageBlock[];
  /** Короткое сообщение внизу экрана. */
  message?: string;
  /** Для кнопки в форме: значения полей по id или названию. */
  set?: Record<string, Json>;
  /** Открыть страницу внутри CRM: /bases/…?row=… */
  open?: string;
}

// ——— Правила: общие для компании и свои у отдельного модуля ———

/** Пределы одного модуля. min и max держат сервер живым, start действует, пока ничего не меняли. */
export const PLUGIN_LIMITS = {
  rate: { name: mark('Запусков в минуту'), about: mark('Лишние ждут следующей минуты, а человека просят подождать'), min: 10, max: 6000, start: 600 },
  atOnce: { name: mark('Запусков одновременно'), about: mark('Чем больше, тем меньше места остаётся другим модулям и коду процессов'), min: 1, max: 4, start: 2 },
  cpu: { name: mark('Сколько секунд код может считать'), about: mark('Ожидание ответов сюда не входит. Дольше обычно работает только бесконечный цикл'), min: 1, max: 30, start: 2 },
  wall: { name: mark('Сколько секунд длится один запуск'), about: mark('Вместе с ожиданием ответов'), min: 5, max: 600, start: 60 },
  memory: { name: mark('Память на один запуск, МБ'), about: mark('Берётся из памяти сервера на каждый одновременный запуск'), min: 16, max: 256, start: 32 },
  calls: { name: mark('Обращений к CRM за запуск'), about: '', min: 10, max: 5000, start: 200 },
  fetches: { name: mark('Запросов в другие сервисы за запуск'), about: '', min: 0, max: 500, start: 30 },
  wait: { name: mark('Сколько секунд ждать ответа другого сервиса'), about: '', min: 1, max: 120, start: 20 },
  store: { name: mark('Место для собственных записей, МБ'), about: '', min: 1, max: 200, start: 5 },
  retries: { name: mark('Сколько раз повторять неудачную работу'), about: mark('События, расписание и входящие запросы. Паузы между повторами растут'), min: 0, max: 10, start: 3 },
  strikes: { name: mark('Ошибок подряд до выключения'), about: mark('0: не выключать никогда'), min: 0, max: 1000, start: 10 },
  patience: { name: mark('Сколько минут терпеть, если не отвечает чужой сервис'), about: mark('Раньше этого срока модуль не выключится, если сломан не он сам'), min: 1, max: 1440, start: 15 },
} as const;
export type LimitKey = keyof typeof PLUGIN_LIMITS;
export const LIMIT_KEYS = Object.keys(PLUGIN_LIMITS) as LimitKey[];
export type PluginLimits = Record<LimitKey, number>;

/** Когда обновлять. Новых прав без согласия не даёт ни один вариант. */
export const UPDATES = { hand: mark('Только вручную: система сама никуда не ходит'), offer: mark('Проверять раз в сутки и предлагать'), auto: mark('Проверять и ставить самим, если модуль не просит новых прав') } as const;
/** Поля с отметкой «Личное». */
export const SEES_PERSONAL = { asked: mark('Видит, если просил об этом при установке и вы согласились'), none: mark('Не видит, даже если просил') } as const;
/** Секреты и скрытая часть телефонов и почты. */
export const SEES_COVERED = { dots: mark('Точками, как сотрудник без права открывать'), open: mark('Может открыть целиком, каждое открытие попадёт в журнал') } as const;

export interface OwnRules {
  /** null: как у всей компании. */
  updates: keyof typeof UPDATES | null;
  personal: keyof typeof SEES_PERSONAL | null;
  covered: keyof typeof SEES_COVERED | null;
  /** id полей, которых этот модуль не видит совсем. */
  hide: string[];
  limits: Partial<PluginLimits>;
}
/** Правила одного уровня на всю компанию (чьи модули можно ставить, сколько хранить журнал) лежат в choices.ts, группа modules. */
export interface PluginRules {
  /** Адрес каталога. null: каталога нет, и система никого о нём не спрашивает. */
  catalog: string | null;
  /** Доверенные авторы. */
  known: { name: string; key: string }[];
  updates: keyof typeof UPDATES;
  personal: keyof typeof SEES_PERSONAL;
  covered: keyof typeof SEES_COVERED;
  limits: PluginLimits;

  /** Имя модуля → чем он отличается от общего правила. */
  own: Record<string, OwnRules>;
}
/** Что действует для одного модуля. */
export type LiveRules = Pick<PluginRules, 'updates' | 'personal' | 'covered' | 'limits'> & { hide: string[] };
export const NO_OWN: OwnRules = { updates: null, personal: null, covered: null, hide: [], limits: {} };
export function rulesOf(r: PluginRules, code: string): LiveRules {
  const own = Object.hasOwn(r.own, code) ? r.own[code] : NO_OWN;
  return { updates: own.updates ?? r.updates, personal: own.personal ?? r.personal, covered: own.covered ?? r.covered, hide: own.hide, limits: { ...r.limits, ...own.limits } };
}

// ——— Для интерфейса ———

export type PluginState = 'on' | 'off' | 'removed';
export const RUN_KINDS = {
  step: mark('Шаг процесса'), event: mark('Событие'), schedule: mark('Расписание'), hook: mark('Входящий запрос'), later: mark('Продолжение работы'), channel: mark('Сообщение клиенту'),
  button: mark('Кнопка'), page: mark('Страница'), check: mark('Проверка связи'),
} as const;
export type RunKind = keyof typeof RUN_KINDS;

export interface RightView {
  text: string;
  why: string;
  /** Нового ещё не одобряли. */
  fresh: boolean;
}
export interface HostView {
  host: string;
  why: string;
  fresh: boolean;
}
export interface SettingView extends Omit<PluginSetting, 'name' | 'about' | 'options' | 'default'> {
  name: string;
  about: string;
  options: { id: string; label: string }[];
  value: Json;
  /** Для secret: значение уже записано. Само оно сюда не приходит никогда. */
  filled: boolean;
}
export interface PluginSummary {
  id: string;
  name: string;
  about: string;
  icon: string;
  version: string;
  author: string;
  authorUrl: string | null;
}
export interface PluginItem extends PluginSummary {
  state: PluginState;
  /** Почему система выключила его сама. */
  stopped: string | null;
  signed: boolean;
  /** Ждёт согласия: новая версия просит больше прав. */
  pending: string | null;
  /** Не заполнены обязательные настройки. */
  unset: boolean;
  /** Ошибок за сутки. */
  errors: number;
}
/** Что появится, изменится или исчезнет: одна строка плана. */
export interface PluginChange {
  title: string;
  kind: 'add' | 'change' | 'remove';
  lines: string[];
  path: string;
}
/** Правка человека, которую обновление не тронуло. */
export interface Kept {
  path: string;
  title: string;
  lines: string[];
}
export interface Preview extends PluginSummary {
  /** Уже стоит эта версия: с чего обновляемся. null: ставится впервые. */
  from: string | null;
  sign: 'ok' | 'none';
  /** Открытый ключ автора: по нему автора вносят в список доверенных. */
  key: string | null;
  /** Тот же автор, что у стоящей версии. */
  sameAuthor: boolean;
  rights: RightView[];
  hosts: HostView[];
  /** Права, которые новая версия больше не просит. */
  dropped: string[];
  /** Нужно согласие: модуль новый или просит больше прежнего. */
  consent: boolean;
  changes: PluginChange[];
  kept: Kept[];
  adds: { steps: string[]; buttons: string[]; panels: string[]; channels: string[]; events: string[]; hooks: number; schedule: number };
  warnings: string[];
  problems: string[];
  /** Отпечаток: поставить можно только то, что показано. */
  stamp: string;
}
export interface PluginCard extends PluginItem {
  crm: string;
  key: string | null;
  source: string;
  installedAt: string;
  installedBy: string | null;
  userId: string | null;
  rights: RightView[];
  hosts: HostView[];
  settings: SettingView[];
  mayCheck: boolean;
  objects: { part: string; title: string; id: string; name: string; link: string | null }[];
  steps: { id: string; name: string; usedIn: string[] }[];
  hookUrls: { id: string; name: string; url: string }[];
  /** Есть программа разработчика: ей нужны ключ и секрет подписи. */
  external: boolean;
  versions: { version: string; at: string; by: string | null }[];
  store: number;
  /** Чем модуль отличается от общих правил и что в итоге действует. */
  own: OwnRules;
  rules: LiveRules;
  /** Базы, которые открыты модулю: их поля можно от него скрыть. */
  bases: { id: string; name: string }[];
  /** Просил видеть личные поля, и администратор согласился. */
  personal: boolean;
}
export interface RunView {
  id: string;
  kind: RunKind;
  title: string;
  state: 'waiting' | 'running' | 'ok' | 'failed';
  at: string;
  ms: number | null;
  calls: number;
  attempts: number;
  nextAt: string | null;
  error: string | null;
  log: string[];
  user: string | null;
}
export interface RemovePlan {
  gone: { title: string; name: string }[];
  stays: { title: string; name: string; rows: number; path: string }[];
  /** Чужие процессы, в которых стоят шаги модуля. */
  used: string[];
}
export interface CatalogItem extends Omit<PluginSummary, 'authorUrl'> {
  url: string;
  installed: string | null;
  newer: boolean;
}
/** Где показывать кнопки и панели: приходит только то, что открыто смотрящему. */
export interface Spots {
  buttons: { module: string; moduleName: string; id: string; name: string; icon: string; place: Place; bases: string[] | null; processes: string[] | null; confirm: string | null }[];
  panels: { module: string; moduleName: string; id: string; name: string; place: PluginPanel['place']; bases: string[] | null; processes: string[] | null; kind: 'blocks' | 'html' | 'url'; height: number }[];
}
/** Что сейчас открыто на экране, где стоит кнопка или панель. */
export interface Subject {
  kind: 'row' | 'request' | 'section' | 'form';
  /** Строка, заявка или раздел. У новой строки нет. */
  id: string | null;
  baseId?: string | null;
}

// ——— Страница в iframe ———

/** Сообщения между страницей модуля и CRM: библиотека server/src/modules/plugins/page/crm-page.js. */
export type FrameAsk =
  | { crm: 1; id: number; ask: 'call'; op: string; input: Json }
  | { crm: 1; id: number; ask: 'run'; fn: string; input: Json }
  | { crm: 1; id: number; ask: 'ticket' }
  | { crm: 1; ask: 'hello' }
  | { crm: 1; ask: 'height'; px: number }
  | { crm: 1; ask: 'toast'; text: string }
  | { crm: 1; ask: 'open'; path: string };
export interface FrameHello {
  crm: 1;
  hello: { module: string; user: { id: string; name: string }; lang: string; theme: 'light' | 'dark'; colors: Record<string, string>; subject: Subject };
}
export interface FrameInfo {
  /** Адрес для iframe. */
  src: string;
  sandbox: string;
  ticket: string;
  until: string;
  /** Откуда придут сообщения. null: из закрытой рамки, у которой нет своего адреса. */
  origin: string | null;
}
