// Ответы раздела «Процессы»: список, конструктор, версии, доступ.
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
