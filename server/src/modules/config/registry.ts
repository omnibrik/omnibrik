// Договор с модулями: раздел документа настройки описывает тот модуль, которому он принадлежит.
import type { z } from 'zod';
import type { Change, Warning } from '@crm/shared/config/doc';
import type { Cap } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import type { Db } from '../../db.ts';
import type { ConfigObject, Names } from './names.ts';
import { live } from '@crm/shared/i18n';

/** Чем пользуется раздел, когда описывает систему. */
export interface ReadContext {
  db: Db;
  names: Names;
  /** Адрес объекта по id: ref('roles', id) → 'roles.lead'. null, если объекта нет или он в архиве. */
  ref: (part: string, id: string | null | undefined) => string | null;
}

export interface DiffContext<T> {
  before: T;
  after: T;
  /** Название по адресу: 'roles.lead' → «Руководитель» (с кавычками). Знает и те объекты, которые документ только создаст. */
  name: (ref: string) => string;
  /** Разрешена ли публикация этого процесса. */
  publish: (path: string) => boolean;
}

export interface ApplyContext<T = unknown> {
  /** Общая транзакция. Для записи пользуйтесь call: у прямого запроса нет проверок. */
  tx: Db;
  names: Names;
  /** Что было и что должно стать. */
  before: T;
  after: T;
  /** Ключи объектов раздела, которые отличаются. */
  changed: string[];
  /** id объекта по адресу. Объекта нет: понятная ошибка. null остаётся null. */
  id: {
    (ref: string): string;
    (ref: string | null | undefined): string | null;
  };
  name: (ref: string) => string;
  /** Базы и поля, которые этот документ уберёт в конце: 'orders', 'payments.fields.project'. */
  leaving: ReadonlySet<string>;
  /** Обычный маршрут системы от имени того, кто применяет: с его правами, проверками и записью в журнал. Адрес без /api. */
  call: <R = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) => Promise<R>;
  /** Права читаются заново: их мог поменять сам документ. */
  user: () => Promise<SessionUser>;
  /** Предупреждение в сравнении. Одинаковый текст при сравнении и при применении обязателен: он входит в отпечаток плана. */
  warn: (kind: Warning['kind'], text: string, path?: string) => void;
  /** Разрешена ли публикация этого процесса. */
  publish: (path: string) => boolean;
  /** Выполнить после транзакции, применили её или отменили: например, перечитать то, что сервер держит в памяти. */
  onEnd: (fn: (db: Db) => Promise<void>) => void;
}

export interface ConfigPart<T = any> {
  /** Имя раздела в документе. Оно же первая часть адреса: roles.lead. Менять его нельзя: на нём держатся сохранённые документы. */
  key: string;
  title: string;
  /** Что здесь настраивают: для интерфейса и для ИИ-агента. */
  about: string;
  /**
   * Полное состояние раздела. У каждого поля .describe('Название. Пояснение'): начало до точки попадает в сравнение, весь текст в руководство.
   * У необязательных полей .default(...): документ старой версии обязан читаться.
   */
  schema: z.ZodType<T>;
  /** Разделы, которые применяются раньше. Незнакомые пропускаются. */
  needs?: string[];
  /** Любое из этих прав открывает раздел: и посмотреть, и изменить. */
  cap: Cap | Cap[];
  /** Раздел без отдельных объектов, например рабочее время. Иначе это набор { ключ: объект }. */
  single?: boolean;
  /** Таблицы, в которых лежит сама настройка. Пока идёт применение, их не меняет никто другой. Таблиц, куда всё время пишет обычная работа, здесь быть не должно. */
  tables?: string[];
  /** Начало адресов маршрутов (без /api), которые меняют раздел руками: такие правки сами попадают в историю. */
  watch?: string[];
  /** Свойства, которые заменяются целиком, а не дополняются: описание процесса, раскладка страницы. */
  whole?: string[];
  /** Свойства одиночного раздела, которые имеют смысл только в этой системе. Они нужны истории и откату, а в файл и шаблон не попадают. */
  local?: string[];
  /** Что можно удалить документом: '*' сам объект, '*.fields.*' вложенный. */
  removable?: string[];
  /** Раздел меняет чьи-то права: ключу ИИ-агента его закрывают отдельно. */
  rights?: boolean;
  /** Раздел отправляет данные за пределы системы, как веб-хуки: ИИ-агент готовит такую правку, а применяет её человек. */
  outside?: boolean;
  /** Почему эту правку ИИ-агент только готовит, а применяет человек. null: агент применит сам. У нового объекта нет before, у удалённого after. */
  human?: (before: any, after: any) => string | null;
  /** Объекты раздела вместе с архивными: по ним выдаются постоянные ключи. */
  objects?: (db: Db) => Promise<ConfigObject[]>;
  /** Ключи вложенных объектов: names.load('bases/<id>/fields', …). */
  nested?: (db: Db, names: Names) => Promise<void>;
  /** От каких объектов зависит этот, если адресов нет в самом значении. Нужно, чтобы выгрузить выбранное вместе с нужным. */
  links?: (key: string, item: any) => string[];
  /** Нынешнее состояние. Порядок ключей это порядок объектов. Людей, строк, секретов и id здесь быть не должно. */
  read: (ctx: ReadContext) => Promise<T>;
  /** Какие объекты раздела видит этот сотрудник. Нет функции: все. */
  visible?: (ctx: ReadContext, user: SessionUser) => Promise<string[]>;
  /** Что изменится, человеческим языком. Одно изменение на объект. */
  diff: (ctx: DiffContext<T>) => Change[];
  apply: (ctx: ApplyContext<T>) => Promise<void>;
  /** Второй проход, когда все разделы уже применены: публикация, общие виды баз. */
  finish?: (ctx: ApplyContext<T>) => Promise<void>;
  /** Что откат этого изменения не вернёт. null: вернёт всё. У удалённого объекта after не задан. kept: прежние значения строк сохранены. */
  irreversible?: (before: any, after: any, kept?: boolean) => string | null;
  /** Удаление в самом конце. path: адрес без имени раздела. */
  remove?: (ctx: ApplyContext<T>, path: string[]) => Promise<void>;
}

const parts = new Map<string, ConfigPart>();
/** Повторный вызов с тем же ключом заменяет раздел. */
export function registerConfigPart<T>(part: ConfigPart<T>): void {
  // Название и описание раздела пишут по-русски, а читают их на своём языке.
  parts.set(part.key, live(part as ConfigPart));
}
export const getPart = (key: string): ConfigPart | undefined => parts.get(key);

/** По порядку зависимостей. Круг не ошибка: такие разделы идут в порядке объявления. */
export function configParts(): ConfigPart[] {
  const out: ConfigPart[] = [];
  const seen = new Set<string>();
  const visit = (p: ConfigPart) => {
    if (seen.has(p.key)) return;
    seen.add(p.key);
    for (const k of p.needs ?? []) if (parts.has(k)) visit(parts.get(k)!);
    out.push(p);
  };
  for (const p of parts.values()) visit(p);
  return out;
}
