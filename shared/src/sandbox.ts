// Пробная копия: что она отправила бы наружу и как ею управляют.
import type { Json } from './fields.ts';
import { mark } from './i18n.ts';

/** Виды исходящего. Новый вид: строка здесь и вызов outside() из core/outside.ts. */
export const EXITS = {
  http: { name: mark('Запрос в сервис'), icon: 'globe' },
  tool: { name: mark('Инструмент сервиса'), icon: 'wrench' },
  ai: { name: mark('Запрос к ИИ'), icon: 'bot' },
  message: { name: mark('Сообщение клиенту'), icon: 'message-circle' },
  mail: { name: mark('Письмо'), icon: 'mail' },
  sms: { name: mark('SMS'), icon: 'smartphone' },
  telegram: { name: mark('Телеграм'), icon: 'send' },
  hook: { name: mark('Веб-хук'), icon: 'link' },
  module: { name: mark('Запрос модуля'), icon: 'package' },
} as const;
export type ExitKind = keyof typeof EXITS;

/** Значение, которого ждут от сервиса. */
export interface ExitAsk {
  id: string;
  name: string;
  example: Json;
}
/** shown: ответа никто не ждёт; example: подставлен пример; waiting: ждёт человека; answered: ответ вписан. */
export type ExitState = 'shown' | 'example' | 'waiting' | 'answered';
/** Строка списка «Что было бы отправлено». */
export interface ExitView {
  id: number;
  at: string;
  kind: ExitKind;
  to: string;
  title: string;
  body: string;
  request: { id: string; no: number; title: string } | null;
  state: ExitState;
  ask: ExitAsk[];
  /** Чем ответили. */
  values: Record<string, Json> | null;
  /** Сервис «отказал» с таким текстом. */
  error: string | null;
  /** Так же отвечаем и на следующие такие запросы. */
  kept: boolean;
  /** Сообщение клиенту: можно ответить за него. */
  replies: boolean;
}

/** none: базы пустые; example: вымышленные строки; real: настоящие строки, в которых заменены имена, телефоны и почта. */
export type CopyRows = 'none' | 'example' | 'real';
export interface CopyOptions {
  rows: CopyRows;
  /** Сколько строк взять из каждой базы. */
  limit: number;
  /** Из каких баз брать настоящие строки. Нет значения: из всех, которые открыты создателю. */
  bases?: string[];
  /** id текстовых полей, которые остаются как есть: названия услуг, адреса офисов. Остальной текст заменяется. */
  open?: string[];
}
export interface CopyState {
  /** none: копии нет; making: создаётся; ready: готова; broken: создать не вышло. */
  status: 'none' | 'making' | 'ready' | 'broken';
  /** Чем занята, пока создаётся. */
  stage: string | null;
  error: string | null;
  madeAt: string | null;
  madeBy: string | null;
  options: CopyOptions | null;
  /** Что в копии получилось не так, как в рабочей системе. */
  notes: string[];
  /** Процесс копии сейчас запущен. Простаивает: остановлен и запустится сам. */
  running: boolean;
}
/** База для выбора при создании. */
export interface CopyBase {
  id: string;
  name: string;
  icon: string;
  rows: number;
  /** Текстовые поля, которые можно оставить как есть. Личных среди них нет. */
  texts: { id: string; name: string }[];
}
export interface CopyPerson {
  id: string;
  name: string;
  roles: string[];
  team: string | null;
  admin: boolean;
}
/** Что внутри копии: полоса сверху и страница «Проверить». */
export interface CopyInside {
  /** На сколько миллисекунд её часы впереди. */
  shift: number;
  /** Процессы ждут, пока человек впишет ответ сервиса, а не берут пример. */
  wait: boolean;
  /** Сколько запросов ждут ответа. */
  waiting: number;
  people: CopyPerson[];
}

// ——— Внедрение ———

/** all: взять из копии всё; safe: только то, что в рабочей системе с тех пор не меняли. */
export type Take = 'all' | 'safe';
export interface CopyChange {
  /** Адрес объекта: processes.deal. У порядка и общих настроек это сам раздел. */
  path: string;
  part: string;
  title: string;
  kind: 'add' | 'change' | 'remove';
  lines: string[];
  /** Это же место поменяли в рабочей системе после создания копии: что там стало. */
  clash: { lines: string[]; by: string | null; at: string | null; /** Есть и бесспорная часть, её можно перенести отдельно. */ partly: boolean } | null;
  /** Новые объекты, без которых этот работать не будет: их адреса. */
  needs: string[];
  /** Процесс работает в копии: его можно сразу опубликовать. */
  publish: boolean;
}
export interface LiveChange {
  path: string;
  title: string;
  kind: 'add' | 'change' | 'remove';
  lines: string[];
  by: string | null;
  at: string | null;
}
export interface CopyCompare {
  changes: CopyChange[];
  /** Что поменяли в рабочей системе после создания копии. */
  live: LiveChange[];
  /** Компания решила, что изменения переносит администратор, а этот человек не он. */
  adminOnly?: true;
}

export const PLACE_COOKIE = 'crm_place';
/** Куда смотрит эта вкладка. Сервер сверяет с кукой: в соседней вкладке могли войти в копию или выйти из неё. */
export const PLACE_HEADER = 'x-copy';

const Real = Date;
/** Часы копии впереди настоящих. Date без аргументов показывает переведённое время, с аргументами он прежний, и instanceof работает как раньше. */
export function shiftDate(ahead: () => number): void {
  const now = () => Real.now() + ahead();
  globalThis.Date = new Proxy(Real, {
    construct: (target, args, self) => Reflect.construct(target, args.length ? args : [now()], self === globalThis.Date ? target : self) as Date,
    apply: () => new Real(now()).toString(),
    get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
  });
}
