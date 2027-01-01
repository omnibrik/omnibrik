import type { FieldType } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { useGet } from '../../app/api';
import { can, type Access } from '@crm/shared/rights';
import { useMe } from '../../app/session';

export interface UserRow {
  id: string;
  name: string;
  /** ИИ-агент: пароля нет, работает по ключу. */
  agent: boolean;
  status: 'active' | 'blocked' | 'dismissed';
  teamId: string | null;
  roleIds: string[];
  admin: boolean;
  awayFrom: string | null;
  awayUntil: string | null;
  /** Отпуска после ближайшего. */
  awayLater: { from: string; until: string; substituteId: string | null }[];
  substituteId: string | null;
  login: string | null;
  seenAt: string | null;
  /** Временный пароль ещё не сменили. */
  newcomer: boolean;
  createdAt: string;
  cardId: string | null;
  mayChange: boolean;
  mayReset: boolean;
  /** Может ли вошедший добавить этому человеку роль. */
  mayGrant: boolean;
}
export interface UsersReply {
  staffBaseId: string | null;
  mayCreateCard: boolean;
  /** Почему вошедший не может выдать роль; null, если может. */
  roles: Record<string, string | null>;
  users: UserRow[];
}
export interface TeamRow {
  id: string;
  name: string;
  leadId: string | null;
  /** Отдел, в который входит команда. */
  parentId: string | null;
  archivedAt: string | null;
  people: number;
}
export interface RoleRow {
  id: string;
  name: string;
  color: string;
  about: string;
  admin: boolean;
  people: number;
  /** Можно выдавать при приёме тому, чьи права уже. */
  hireable: boolean;
}
export interface GrantRow {
  object: 'cap' | 'base' | 'kind' | 'process' | 'section' | 'report' | 'calculator' | 'inbox' | 'companies' | 'lead';
  objectId: string;
  rights: unknown;
}
export interface RoleCard extends Omit<RoleRow, 'people'> {
  /** Имя и время поверх страниц баз. */
  watermark?: boolean;
  people: { id: string; name: string }[];
  /** Процессы, где роль выполняет шаги: пока они есть, удалить её нельзя. */
  usedIn: string[];
  /** Где ещё роль названа: ящик, раздел базы знаний, меню бота. */
  places: string[];
  /** false: роль даёт слишком много, отметка для приёма невозможна. */
  markable: boolean;
  grants: GrantRow[];
}
export interface Objects {
  bases: { id: string; name: string; icon: string; fields: { id: string; name: string; type: FieldType; personal: boolean; owner?: boolean }[] }[];
  kinds: { id: string; name: string; icon: string; color: string }[];
  processes: { id: string; name: string; icon: string; kindId: string }[];
  sections: { id: string; name: string; icon: string }[];
  reports: { id: string; name: string }[];
  calculators: { id: string; name: string }[];
}
/** Что обновить после любого изменения людей, команд и ролей. */
export const PEOPLE = ['/users', '/teams', '/roles', '/directory', '/me', '/away'];

export const useUsers = () => useGet<UsersReply>('/users');
export const useTeams = () => useGet<TeamRow[]>('/teams');
export const useRoles = () => useGet<RoleRow[]>('/roles');

export const useTabs = () => peopleTabs(useMe().access);
/** Вкладки раздела. По ним же ищет быстрый поиск. */
export function peopleTabs(access: Access) {
  const [users, teams, roles] = (['users', 'teams', 'roles'] as const).map((c) => can(access, c));
  return [
    { path: '/people', name: tr('Люди'), show: users || teams || roles },
    { path: '/people/teams', name: tr('Команды'), show: users || teams || roles },
    { path: '/people/roles', name: tr('Роли'), show: roles },
  ];
}

export const dayText = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
export const localToday = () => new Date().toLocaleDateString('en-CA');
export const isAway = (u: Pick<UserRow, 'awayFrom' | 'awayUntil'>) => !!u.awayFrom && u.awayFrom <= localToday() && (!u.awayUntil || u.awayUntil >= localToday());
export const PEOPLE_WORD: [string, string, string] = ['человек', 'человека', 'человек'];
