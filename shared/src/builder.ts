// Ответы раздела «Процессы»: список, конструктор, версии, доступ.
import type { Json } from './fields.ts';
import type { HookLeaf } from './hook.ts';
import type { FormField, ProcessDef } from './process.ts';
import type { ProcessGrant } from './rights.ts';

/** GET /api/kinds */
export interface KindItem {
  id: string;
  key: string | null;
  name: string;
  icon: string;
  color: string;
  about: string;
  archived: boolean;
  /** Сколько в нём процессов, кроме архивных. */
  count: number;
}

/** GET /api/processes: всё, что сотрудник может запустить, посмотреть или изменить. */
export interface ProcessItem {
  id: string;
  kindId: string;
  name: string;
  about: string;
  icon: string;
  isBlock: boolean;
  /** Номер работающей версии; null, если процесс ещё не публиковали. */
  published: number | null;
  /** Черновик отличается от работающей версии. Известно только тем, кто может менять. */
  changed: boolean;
  archived: boolean;
  startKind: string;
  steps: number;
  /** Роли-исполнители в порядке появления. */
  roleIds: string[];
  /** Мои права. edit учитывает и свои процессы, которые я создал. */
  grant: ProcessGrant;
  /** Поля заявки работающей версии: их видно в процессе, который запустит этот как шаг. */
  outputs: FormField[];
}

/** GET /api/processes/:id. Без права менять приходит работающая версия, а не черновик. */
export interface ProcessFull extends Omit<ProcessItem, 'outputs' | 'steps' | 'roleIds'> {
  def: ProcessDef;
  rev: number;
  /** Кто отвечает за процесс; null: автор. Известно только тем, кто может менять. */
  ownerIds: string[] | null;
  authorId: string | null;
  /** Работающие процессы, которые запускают этот. */
  usedBy: string[];
}

/** GET /api/processes/:id/versions */
export interface VersionItem {
  version: number;
  name: string;
  publishedAt: string;
  publishedBy: string | null;
  current: boolean;
}

/** GET /api/processes/:id/access и /api/kinds/:id/access */
export interface AccessRow {
  roleId: string;
  /** Администратору доступно всё, его права не меняются. */
  admin: boolean;
  /** Своя настройка; null: действует inherited. */
  own: ProcessGrant | null;
  /** Что действует без своей настройки: права вида или правило по умолчанию. */
  inherited: ProcessGrant;
}

/** GET и POST /api/processes/:id/link */
export interface StartLink {
  url: string;
  active: boolean;
}

// ——— Старт «Из другого сервиса» ———

/** GET /api/processes/:id/hook: что присылает сервис. */
export interface HookView {
  /** До какого времени CRM ждёт пробное сообщение. null: не ждёт. */
  waits: string | null;
  sample: HookSample | null;
  /** Сервис проверял адрес запросом GET: какое значение он ждал в ответ и в каком прислал слово. */
  probe: { echo: string | null; word: string | null } | null;
  /** Сколько сообщений не принято за последние сутки. */
  failed: number;
}
export interface HookSample {
  at: string;
  /** Подпись по настройке работающего процесса. null: проверки нет. */
  signed: 'ok' | 'wrong' | null;
  /** Видны ли этому человеку сами значения. */
  open: boolean;
  leaves: HookLeaf[];
  /** Имена заголовков с ключом или подписью: по ним подсказывается проверка отправителя. */
  hidden: string[];
}
/** POST /api/processes/:id/hook/try: что получится из пробного сообщения с этой настройкой. */
export interface HookPreview {
  /** Сколько заявок начнётся. 0: сообщение не подойдёт. */
  count: number;
  /** Почему не подойдёт или не всё прочитано. */
  why: string | null;
  /** Поля первой заявки. value в том же виде, что в заявке. shut: заполнится, но значение закрыто. */
  fields: { id: string; value: Json | null; text: string; shut?: true; error?: string }[];
  /** Номер, по которому узнаётся повтор. null: в сообщении его нет или защита не включена. */
  once: string | null;
  /** Защита от повторов включена, а номера в сообщении нет. */
  note: string | null;
}
export type HookEntryState = 'taken' | 'skipped' | 'repeat' | 'failed' | 'refused';
/** GET /api/processes/:id/hook/log */
export interface HookEntry {
  id: number;
  at: string;
  state: HookEntryState;
  why: string | null;
  /** Подробности со значением из сообщения. Только для тех, кому сообщения открыты. */
  detail: string | null;
  /** Сколько раз сервис прислал то же самое. */
  times: number;
  requests: { id: string; no: number }[];
  /** Сообщение хранится, и его можно открыть. */
  kept: boolean;
  /** Заявка началась, но не все значения в неё попали: какие, сказано в why. */
  partly: boolean;
}
/** GET /api/processes/:id/hook/log/:n */
export interface HookEntryFull extends HookEntry {
  open: boolean;
  leaves: HookLeaf[];
  /** Сообщение не разобралось, и это его начало как есть. null: разобралось, или текст этому человеку закрыт. */
  raw: string | null;
  /** Повтор бесполезен: сообщение испорчено у самого сервиса, и настройка тут ни при чём. */
  spoiled: boolean;
}
