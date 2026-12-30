// Модули в пробной копии. Файл, права и настройки те же, секреты заменены, а сохранённое самим модулем и журнал остаются в рабочей системе: там бывают настоящие люди.
import type { Json } from '@crm/shared/fields';
import type { PluginFile } from '@crm/shared/plugin';
import { newToken, sealSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { newSecret } from '../api/hooks.ts';
import type { Names } from '../config/names.ts';
import { syncSecrets, syncWork } from './install.ts';
import { syncRights } from './rights.ts';
import { readPlugins, refreshPlugins, type Approved } from './store.ts';

/** Базы, процессы и поля названы ключами: номера полей у копии свои. */
type Ref = { part: string; key: string; field?: string };
export interface PackedModule {
  code: string;
  name: string;
  version: string;
  file: PluginFile;
  state: string;
  stopped: string | null;
  rights: Approved;
  settings: Record<string, Json>;
  refs: Record<string, Ref>;
  secrets: string[];
  authorKey: string | null;
  source: string;
  user: string;
  title: string;
  role: string;
  by: string | null;
  objects: { part: string; local: string; key: string; own: boolean; base: Json; lang: string | null }[];
}

export async function packModules(db: Db, names: Names): Promise<PackedModule[]> {
  const list = await db<{ id: string; code: string; author_key: string | null; title: string }[]>`select p.id, p.code, p.author_key, u.name as title from plugins p join users u on u.id = p.user_id where p.state <> 'removed' and p.role_id is not null`;
  const live = new Map((await readPlugins(db)).map((p) => [p.code, p]));
  const objects = await db<{ plugin_id: string; part: string; local: string; object_id: string; own: boolean; base: Json; lang: string | null }[]>`select plugin_id, part, local, object_id, own, base, lang from plugin_objects`;
  return list.flatMap((x) => {
    const p = live.get(x.code)!;
    const role = names.key('roles', p.roleId!);
    if (!role) return [];
    const refs: PackedModule['refs'] = {};
    for (const s of p.file.settings) {
      const [id, base] = [p.settings[s.id], s.of ? p.settings[s.of] : null];
      if (typeof id !== 'string') continue;
      const [part, key] = s.kind === 'base' ? ['bases', names.key('bases', id)] : s.kind === 'process' ? ['processes', names.key('processes', id)] : s.kind === 'field' && typeof base === 'string' ? ['bases', names.key('bases', base)] : ['', null];
      const field = s.kind === 'field' && key ? names.key(`bases/${base}/fields`, id) : null;
      if (key && (s.kind !== 'field' || field)) refs[s.id] = { part, key, ...(field ? { field } : {}) };
    }
    const settings = Object.fromEntries(Object.entries(p.settings).filter(([id]) => !p.file.settings.some((s) => s.id === id && ['base', 'process', 'field'].includes(s.kind))));
    return [{
      code: p.code, name: p.name, version: p.version, file: p.file, state: p.state, stopped: p.stopped, rights: p.approved, settings, refs, secrets: p.secrets, authorKey: x.author_key, source: p.source, user: p.userId!, title: x.title, role, by: p.installedBy,
      objects: objects.filter((o) => o.plugin_id === x.id).flatMap((o) => {
        const key = names.key(o.part, o.object_id);
        return key ? [{ part: o.part, local: o.local, key, own: o.own, base: o.base, lang: o.lang }] : [];
      }),
    }];
  });
}

/** Внутри копии, когда базы, процессы, люди и роли уже есть, но процессы ещё не опубликованы: шаг модуля должен быть знаком. */
export async function fillModules(sql: Sql, list: PackedModule[], stub: string): Promise<void> {
  if (!list.length) return;
  const keys = new Map((await sql<{ scope: string; key: string; object_id: string }[]>`select scope, key, object_id from config_keys`).map((k) => [`${k.scope}.${k.key}`, k.object_id]));
  await sql.begin(async (tx) => {
    for (const m of list) {
      const role = keys.get(`roles.${m.role}`);
      if (!role) continue;
      const settings: Record<string, Json> = { ...m.settings };
      for (const [id, r] of Object.entries(m.refs)) {
        const object = keys.get(`${r.part}.${r.key}`);
        const found = r.field ? keys.get(`bases/${object}/fields.${r.field}`) : object;
        if (found) settings[id] = found;
      }
      await tx`update users set name = ${m.title} where id = ${m.user}`;
      const [p] = await tx<{ id: string }[]>`insert into plugins (code, name, version, file, state, stopped, rights, settings, author_key, source, user_id, role_id, hook_token, sign_secret, installed_by)
        values (${m.code}, ${m.name}, ${m.version}, ${JSON.stringify(m.file)}::text::json, ${m.state}, ${m.stopped}, ${tx.json(m.rights as never)}, ${tx.json(settings as never)}, ${m.authorKey}, ${m.source}, ${m.user}, ${role}, ${newToken()}, ${sealSecret(newSecret())},
          (select id from users where id = ${m.by})) returning id`;
      for (const name of m.secrets) await tx`insert into plugin_secrets (plugin_id, name, value) values (${p.id}, ${name}, ${sealSecret(stub)})`;
      for (const o of m.objects) {
        const id = keys.get(`${o.part}.${o.key}`);
        if (id) await tx`insert into plugin_objects (plugin_id, part, local, object_id, own, base, lang) values (${p.id}, ${o.part}, ${o.local}, ${id}, ${o.own}, ${o.base && JSON.stringify(o.base)}::text::json, ${o.lang})`;
      }
    }
    for (const p of await readPlugins(tx)) {
      await syncRights(tx, p);
      await syncWork(tx, p);
      await syncSecrets(tx, p);
    }
  });
  await refreshPlugins(sql);
}
