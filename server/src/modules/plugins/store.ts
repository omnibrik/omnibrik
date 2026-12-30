// Установленные модули в памяти сервера: их спрашивают на каждом шаге процесса и на каждой странице.
import type { Json } from '@crm/shared/fields';
import { rulesOf, say, type LiveRules, type PluginFile, type PluginRight, type PluginRules, type PluginState } from '@crm/shared/plugin';
import { tell } from '../../core/bus.ts';
import { missing } from '../../core/errors.ts';
import { openSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { loadRules } from './rules.ts';
import { usual } from './words.ts';

export interface Approved {
  rights: PluginRight[];
  hosts: string[];
}
export interface ObjectRow {
  part: string;
  local: string;
  id: string;
  own: boolean;
}
export interface Live {
  id: string;
  code: string;
  name: string;
  version: string;
  file: PluginFile;
  state: PluginState;
  stopped: string | null;
  approved: Approved;
  settings: Record<string, Json>;
  /** Имена записанных секретов. */
  secrets: string[];
  userId: string | null;
  roleId: string | null;
  hookToken: string;
  signSecret: Buffer;
  objects: ObjectRow[];
  /** Свои базы и процессы под теми именами, которые дал им автор: crm.bases.goods.id, crm.bases.goods.fields.left. */
  own: { bases: Record<string, { id: string; fields: Record<string, string> }>; processes: Record<string, { id: string }> };
  installedBy: string | null;
  /** Откуда взят файл. Пусто: прислали. */
  source: string;
  /** Что ему можно по правилам компании и своим собственным. */
  rules: LiveRules;
}

let live = new Map<string, Live>();
export const plugins = (): Live[] => [...live.values()];
/** По имени из файла: example.stock. */
export const plugin = (code: string): Live | undefined => live.get(code);
export const pluginById = (id: string): Live | undefined => plugins().find((p) => p.id === id);
export const pluginOfUser = (userId: string): Live | undefined => plugins().find((p) => p.userId === userId && p.state === 'on');
export function needPlugin(code: string): Live {
  const p = live.get(code);
  if (!p || p.state === 'removed') throw missing('Такого модуля нет');
  return p;
}

const toLive = (r: any, rules: PluginRules): Live => ({
  // Список модулей общий для всех, а называть их нужно на языке того, кто спросил.
  get name() { return say((r.file as PluginFile).name); },
  id: r.id, code: r.code, version: r.version, file: r.file, state: r.state, stopped: r.stopped, approved: r.rights, settings: r.settings, secrets: r.secrets ?? [], userId: r.user_id, roleId: r.role_id, hookToken: r.hook_token,
  signSecret: r.sign_secret, objects: r.objects ?? [], own: { bases: r.own_bases, processes: r.own_processes }, installedBy: r.installed_by, source: r.source, rules: rulesOf(rules, r.code),
});
export async function readPlugins(db: Db, code?: string): Promise<Live[]> {
  const rules = await loadRules(db);
  return (await db`select p.*, array(select s.name from plugin_secrets s where s.plugin_id = p.id) as secrets,
    (select coalesce(jsonb_agg(jsonb_build_object('part', o.part, 'local', o.local, 'id', o.object_id, 'own', o.own) order by o.part, o.local), '[]') from plugin_objects o where o.plugin_id = p.id) as objects,
    (select coalesce(jsonb_object_agg(o.local, jsonb_build_object('id', o.object_id, 'fields', (select coalesce(jsonb_object_agg(k.key, k.object_id), '{}') from config_keys k where k.scope = 'bases/' || o.object_id || '/fields'))), '{}') from plugin_objects o where o.plugin_id = p.id and o.own and o.part = 'bases') as own_bases,
    (select coalesce(jsonb_object_agg(o.local, jsonb_build_object('id', o.object_id)), '{}') from plugin_objects o where o.plugin_id = p.id and o.own and o.part = 'processes') as own_processes
    from plugins p where ${code ? db`p.code = ${code}` : db`true`} order by p.name`).map((r) => toLive(r, rules));
}
const listeners: ((list: Live[]) => void)[] = [];
/** Кто держит у себя что-то о модулях: шаги процессов, каналы переписки. */
export const onPlugins = (fn: (list: Live[]) => void): void => void listeners.push(fn);
export async function refreshPlugins(db: Db): Promise<void> {
  live = new Map((await readPlugins(db)).map((p) => [p.code, p]));
  for (const fn of listeners) fn(plugins());
}
/** Уходит вместе с транзакцией: каждый процесс сервера перечитает модули после неё. */
export const TOPIC = 'plugins';
export const announce = (tx: Db): Promise<void> => tell(tx, TOPIC);

/** Обязательное, что администратор ещё не заполнил. */
export const unset = (p: Pick<Live, 'file' | 'settings' | 'secrets'>): string[] =>
  p.file.settings.filter((s) => s.required && (s.kind === 'secret' ? !p.secrets.includes(s.id) : (p.settings[s.id] ?? null) === null || p.settings[s.id] === '')).map((s) => say(s.name));

/** id баз или процессов, которые модуль назвал: свои по адресу, чужие через настройку. null: любые открытые модулю. */
export function namedIds(p: Pick<Live, 'settings' | 'objects'>, list: string[]): string[] | null {
  if (!list.length) return null;
  return list.flatMap((x) => {
    const [part, key] = x.split('.');
    const id = key ? p.objects.find((o) => o.part === part && o.local === key)?.id : p.settings[x];
    return typeof id === 'string' ? [id] : [];
  });
}

/** Настройки для кода: чего не заполнили, то null. Секретов среди них нет. */
export const settingsOf = (p: Pick<Live, 'file' | 'settings'>): Record<string, Json> =>
  Object.fromEntries(p.file.settings.filter((s) => s.kind !== 'secret').map((s) => [s.id, p.settings[s.id] ?? usual(s) ?? null]));
export async function secretOf(db: Db, p: Pick<Live, 'id'>, name: string): Promise<string | null> {
  const [s] = await db<{ value: Buffer }[]>`select value from plugin_secrets where plugin_id = ${p.id} and name = ${name}`;
  return s ? openSecret(s.value) : null;
}

