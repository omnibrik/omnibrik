// Что видит о модулях страница настроек и ИИ-агент. Секретов здесь нет: только отметка, что значение записано.
import type { Db, Sql } from '../../db.ts';
import { tr } from '@crm/shared/i18n';
import { NO_OWN, say, type PluginCard, type PluginItem, type RunView } from '@crm/shared/plugin';
import { config } from '../../config.ts';
import { openNames } from '../config/engine.ts';
import { objectLink, usedIn } from './install.ts';
import { PARTS } from './parts.ts';
import { hostViews, reachOf, rightViews } from './rights.ts';
import { loadRules } from './rules.ts';
import { PERSONAL } from './schema.ts';
import { titleOf } from './runner.ts';
import { actionId } from './steps.ts';
import { plugins, unset, type Live } from './store.ts';
import { usual } from './words.ts';

interface More {
  code: string;
  author_key: string | null;
  source: string;
  pending: { version?: unknown } | null;
  installed_at: Date;
  installed_by: string | null;
  errors: number;
}
const more = async (db: Db): Promise<Map<string, More>> =>
  new Map((await db<More[]>`select p.code, p.author_key, p.source, p.pending, p.installed_at, u.name as installed_by, (select count(*)::int from plugin_runs r where r.plugin_id = p.id and r.state = 'failed' and r.created_at > now() - interval '1 day') as errors
    from plugins p left join users u on u.id = p.installed_by`).map((x) => [x.code, x]));
const itemOf = (p: Live, m: More): PluginItem => ({
  id: p.code, name: p.name, about: say(p.file.about), icon: p.file.icon, version: p.version, author: p.file.author.name, authorUrl: p.file.author.url ?? null, state: p.state, stopped: p.stopped, signed: !!m.author_key, pending: typeof m.pending?.version === 'string' ? m.pending.version : null, unset: unset(p).length > 0, errors: m.errors,
});
export async function listPlugins(db: Db): Promise<PluginItem[]> {
  const m = await more(db);
  return plugins().filter((p) => p.state !== 'removed' && m.has(p.code)).map((p) => itemOf(p, m.get(p.code)!));
}

export async function pluginCard(sql: Sql, p: Live): Promise<PluginCard> {
  const m = (await more(sql)).get(p.code)!;
  const objects = await sql.begin(async (tx) => {
    const names = await openNames(tx);
    return p.objects.flatMap((o) => {
      const key = names.key(o.part, o.id);
      const x = key ? names.byKey(o.part, key) : null;
      return x && !x.archived && o.own ? [{ part: o.part, title: tr(PARTS[o.part].one), id: o.id, name: x.name, link: objectLink(o.part, o.id) }] : [];
    });
  }) as PluginCard['objects'];
  const versions = await sql<{ version: string; at: Date; by: string | null }[]>`select v.version, v.at, u.name as by from plugin_versions v left join users u on u.id = v.by_id where v.plugin_id = ${p.id} order by v.id desc limit 20`;
  const [store] = await sql<{ size: number }[]>`select coalesce(sum(size), 0)::int as size from plugin_store where plugin_id = ${p.id}`;
  const open = reachOf(p, 'bases', []);
  const bases = await sql<{ id: string; name: string }[]>`select id, name from bases where archived_at is null and ${open === null ? sql`true` : sql`id = any(${open}::uuid[])`} order by name`;
  const steps = [];
  for (const s of p.file.steps) steps.push({ id: s.id, name: say(s.name), usedIn: await usedIn(sql, [actionId(p.code, s.id)]) });
  return {
    ...itemOf(p, m), crm: p.file.crm, key: m.author_key, source: m.source, installedAt: m.installed_at.toISOString(), installedBy: m.installed_by, userId: p.userId, rights: rightViews(p.file.rights, p.approved.rights), hosts: hostViews(p.file, p.approved.hosts),
    settings: p.file.settings.map((s) => ({
      id: s.id, kind: s.kind, name: say(s.name), about: say(s.about), required: s.required, of: s.of, host: s.host, options: (s.options ?? []).map((o) => ({ id: o.id, label: say(o.label) })), value: s.kind === 'secret' ? null : (p.settings[s.id] ?? usual(s) ?? null), filled: s.kind === 'secret' && p.secrets.includes(s.id),
    })),
    mayCheck: !!p.file.check, objects, steps, hookUrls: p.file.hooks.map((h) => ({ id: h.id, name: say(h.name), url: `${config.publicUrl}/api/modules/hook/${p.hookToken}/${h.id}` })), external: !!p.file.service || p.file.channels.length > 0,
    versions: versions.map((v) => ({ version: v.version, at: v.at.toISOString(), by: v.by })), store: store.size, own: (await loadRules(sql)).own[p.code] ?? NO_OWN, rules: p.rules, bases, personal: p.approved.rights.some((r) => r.scope === PERSONAL),
  };
}

export async function listRuns(db: Db, p: Live, o: { failed: boolean; before?: string; limit: number }): Promise<{ items: RunView[]; more: boolean }> {
  const list = await db`select r.*, u.name as who from plugin_runs r left join users u on u.id = r.user_id where r.plugin_id = ${p.id} and ${o.failed ? db`r.state = 'failed'` : db`true`}
    and ${o.before ? db`(r.created_at, r.id) < (select created_at, id from plugin_runs where id = ${o.before})` : db`true`} order by r.created_at desc, r.id desc limit ${o.limit + 1}`;
  return {
    more: list.length > o.limit,
    items: list.slice(0, o.limit).map((r) => ({
      id: r.id, kind: r.kind, title: titleOf(p, r.title), state: r.state, at: r.created_at.toISOString(), ms: r.ms, calls: r.calls, attempts: r.attempts, nextAt: r.state === 'waiting' ? r.next_at.toISOString() : null, error: r.error, log: r.log, user: r.who,
    })),
  };
}
