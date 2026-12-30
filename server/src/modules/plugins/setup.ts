// Настройка поставленного модуля: значения, секреты, проверка связи, ключ и подпись для программы разработчика.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { NO_OWN, rulesOf, say, type PluginRules, type PluginSetting } from '@crm/shared/plugin';
import { can, isAdmin } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { bad, forbidden } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { openSecret, sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { newSecret } from '../api/hooks.ts';
import { createKey } from '../api/keys.ts';
import { needKeeper, needWithin, syncSecrets, syncWork } from './install.ts';
import { needUrl } from '../connections/net.ts';
import { CHANNELS, keyRights, syncRights } from './rights.ts';
import { loadRules } from './rules.ts';
import { execute, note, type Work } from './runner.ts';
import { PLUGIN_ID } from './schema.ts';
import { announce, readPlugins, refreshPlugins, unset, type Live } from './store.ts';

/** Настраивает модуль тот, кому открыты настройки системы или доверены модули. Выбрать базу или процесс значит дать к ним доступ, а это решает тот, кто ставит модули. */
export function needSetup(u: SessionUser): SessionUser {
  if (!can(u.access, 'settings') && !can(u.access, 'modules')) throw forbidden(tr('Модули настраивает тот, кому открыты настройки системы'));
  return u;
}
export const settingsBody = z.object({
  /** Чего здесь нет, то не меняется. null: убрать значение. */
  values: z.record(z.string().max(40), z.json()).default({}),
  /** Секрет никогда не возвращается, поэтому и приходит отдельно. Пустая строка убирает его. */
  secrets: z.record(z.string().max(40), z.string().max(20_000)).default({}),
});

async function readValue(db: Db, s: PluginSetting, v: Json, next: Record<string, Json>): Promise<Json> {
  const name = say(s.name);
  const wrong = (text: string) => bad(tr('«{name}»: {text}', { name, text }), { [s.id]: text });
  if (v === null || v === '') return null;
  if (s.kind === 'text' || s.kind === 'long') {
    if (typeof v !== 'string' || v.length > (s.kind === 'long' ? 20_000 : 1000)) throw wrong(tr('нужен текст покороче'));
    return v.trim() || null;
  }
  if (s.kind === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw wrong(tr('нужно число'));
    return v;
  }
  if (s.kind === 'bool') {
    if (typeof v !== 'boolean') throw wrong(tr('нужно да или нет'));
    return v;
  }
  if (s.kind === 'choice') {
    if (!s.options?.some((x) => x.id === v)) throw wrong(tr('такого варианта нет'));
    return v;
  }
  const pick = () => wrong(tr('выберите из списка'));
  if (typeof v !== 'string' || (s.kind !== 'field' && !z.guid().safeParse(v).success)) throw pick();
  const [found] = s.kind === 'base' ? await db`select 1 from bases where id = ${v} and archived_at is null` : s.kind === 'process' ? await db`select 1 from processes where id = ${v} and archived_at is null`
    : await db`select 1 from fields where id = ${v} and archived_at is null and base_id = ${typeof next[s.of!] === 'string' ? (next[s.of!] as string) : null}`;
  if (!found) throw pick();
  return v;
}

export async function saveSettings(app: FastifyInstance, u: SessionUser, code: string, b: z.output<typeof settingsBody>): Promise<void> {
  needSetup(u);
  await app.sql.begin(async (tx) => {
    await tx`select 1 from plugins where code = ${code} for update`;
    const [p] = await readPlugins(tx, code);
    if (!p || p.state === 'removed') throw bad('Такого модуля нет');
    const known = new Map(p.file.settings.map((s) => [s.id, s]));
    for (const id of [...Object.keys(b.values), ...Object.keys(b.secrets)]) if (!known.has(id) || (known.get(id)!.kind === 'secret') !== Object.hasOwn(b.secrets, id)) throw bad(tr('Настройки «{name}» у модуля нет', { name: id }));
    const next = { ...p.settings };
    const chosen: string[] = [];
    // Сначала базы: по ним проверяются поля.
    for (const s of [...p.file.settings].sort((a, c) => Number(a.kind === 'field') - Number(c.kind === 'field'))) {
      if (Object.hasOwn(b.values, s.id)) {
        const value = await readValue(tx, s, b.values[s.id], next);
        if (value !== (p.settings[s.id] ?? null) && (s.kind === 'base' || s.kind === 'process')) chosen.push(s.id);
        next[s.id] = value;
      }
      // Базу сменили: поле прежней базы больше не подходит.
      if (s.kind === 'field' && next[s.id] && next[s.of!] !== p.settings[s.of!] && !Object.hasOwn(b.values, s.id)) next[s.id] = null;
    }
    if (chosen.length) needKeeper(u);
    for (const [id, value] of Object.entries(b.secrets)) {
      if (!value.trim()) await tx`delete from plugin_secrets where plugin_id = ${p.id} and name = ${id}`;
      else await tx`insert into plugin_secrets (plugin_id, name, value) values (${p.id}, ${id}, ${sealSecret(value.trim())}) on conflict (plugin_id, name) do update set value = excluded.value`;
    }
    await tx`update plugins set settings = ${tx.json(next as never)}, updated_at = now() where id = ${p.id}`;
    const [now] = await readPlugins(tx, code);
    await syncMcp(tx, u, now, Object.hasOwn(b.secrets, now.file.mcp?.key ?? ''));
    await syncRights(tx, now);
    if (chosen.length) await needWithin(tx, u, now);
    await syncWork(tx, now);
    await syncSecrets(tx, now);
    // Значения в журнал не идут: среди них бывают адреса и имена.
    await audit(tx, { userId: u.id, action: 'change', entity: 'plugin', entityId: p.id, title: p.name, data: { settings: Object.keys(b.values), secrets: Object.keys(b.secrets) } });
    await emit(tx, 'push', { userIds: 'all', topic: 'modules' });
    await announce(tx);
  });
  await refreshPlugins(app.sql);
}

/** Сервер MCP из файла становится обычным подключённым сервисом: там же видно его инструменты и там же их разрешают. */
async function syncMcp(tx: Db, u: SessionUser, p: Live, newKey: boolean): Promise<void> {
  const { mcp } = p.file;
  if (!mcp) return;
  const [s] = mcp.key ? await tx<{ value: Buffer }[]>`select value from plugin_secrets where plugin_id = ${p.id} and name = ${mcp.key}` : [];
  if (mcp.key && !s) return;
  const old = typeof p.settings['@mcp'] === 'string' ? p.settings['@mcp'] : null;
  const [live] = old ? await tx`select url from connections where id = ${old} and archived_at is null for update` : [];
  if (live) {
    if (newKey || live.url !== mcp.url) await tx`update connections set url = ${mcp.url}, header = ${mcp.header ?? 'Authorization'}, secret = ${s?.value ?? null}, status = 'new', error = null where id = ${old}`;
    return;
  }
  const [c] = await tx<{ id: string }[]>`insert into connections (name, about, url, auth, header, secret, client_id, client_secret, status, created_by)
    values (${say(mcp.name)}, ${tr('Подключил модуль «{name}»', { name: p.name })}, ${mcp.url}, ${s ? 'key' : 'none'}, ${mcp.header ?? 'Authorization'}, ${s?.value ?? null}, '', null, 'new', ${u.id}) returning id`;
  await tx`update plugins set settings = settings || ${tx.json({ '@mcp': c.id })} where id = ${p.id}`;
  await emit(tx, 'push', { userIds: 'all', topic: 'connections' });
}

export async function checkPlugin(app: FastifyInstance, u: SessionUser, p: Live): Promise<{ ok: boolean; text: string; log: string[] }> {
  needSetup(u);
  const empty = unset(p);
  if (empty.length) return { ok: false, text: tr('Сначала заполните: {list}', { list: empty.join(', ') }), log: [] };
  if (!p.file.check) return { ok: true, text: tr('Всё заполнено'), log: [] };
  const work: Work = { kind: 'check', title: tr('Проверка связи'), handler: p.file.check, input: {}, user: u };
  const r = await execute(app, p, work);
  await note(app.sql, p, work, r);
  if (r.error) return { ok: false, text: r.error.text, log: r.log };
  const got = (r.value ?? {}) as { ok?: unknown; text?: unknown };
  const ok = got.ok !== false;
  return { ok, text: typeof got.text === 'string' && got.text ? got.text.slice(0, 1000) : ok ? tr('Связь есть') : tr('Модуль ответил, что связи нет'), log: r.log };
}

// ——— Правила ———

/** В чём новые правила доверчивее прежних. Такое решает администратор, а ИИ-агент спрашивает человека. */
export function loosened(before: PluginRules, after: PluginRules): string[] {
  const out: string[] = [];
  const fresh = after.known.filter((a) => !before.known.some((b) => b.key === a.key));
  if (fresh.length) out.push(tr('Доверенными станут авторы: {list}', { list: fresh.map((a) => a.name).join(', ') }));
  // Пустое имя это правило для всех, у кого нет своего.
  for (const code of new Set(['', ...Object.keys(before.own), ...Object.keys(after.own)])) {
    const [was, now] = [rulesOf(before, code), rulesOf(after, code)];
    const who = code ? tr('Модуль {code}', { code }) : tr('Модули');
    if (was.personal === 'none' && now.personal !== 'none') out.push(tr('{who}: увидят личные поля, если просили об этом', { who }));
    if (was.covered === 'dots' && now.covered !== 'dots') out.push(tr('{who}: смогут открывать секреты и скрытую часть значений', { who }));
    if (was.hide.some((id) => !now.hide.includes(id))) out.push(tr('{who}: увидят поля, которые были от них скрыты', { who }));
    if (now.updates === 'auto' && was.updates !== 'auto') out.push(tr('{who}: новые версии будут ставиться сами', { who }));
  }
  return out;
}
/** change: что поменять. Чего в ответе нет, то остаётся прежним. */
export async function saveRules(app: FastifyInstance, u: SessionUser, change: (now: PluginRules) => Partial<PluginRules>): Promise<void> {
  needSetup(u);
  await app.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(740000)`;
    const before = await loadRules(tx);
    const b = change(before);
    const after: PluginRules = { ...before, ...b, catalog: b.catalog === undefined ? before.catalog : b.catalog ? needUrl(b.catalog).href : null };
    after.own = Object.fromEntries(Object.entries(after.own).filter(([code, x]) => PLUGIN_ID.test(code) && !same(x, NO_OWN)));
    if (same(before, after)) return;
    const open = loosened(before, after);
    if (open.length && !isAdmin(u.access)) throw forbidden(tr('Это решает администратор. {text}', { text: open[0] }));
    const hide = [...new Set(Object.values(after.own).flatMap((x) => x.hide))].filter((id) => !Object.values(before.own).some((x) => x.hide.includes(id)));
    if (hide.length && (await tx`select 1 from fields where id = any(${hide})`).length < hide.length) throw bad('Одного из полей, которые нужно скрыть, нет');
    await tx`insert into settings (key, value) values ('modules', ${tx.json(after as never)}) on conflict (key) do update set value = excluded.value`;
    for (const p of await readPlugins(tx)) if (p.state !== 'removed' && !same(rulesOf(before, p.code), p.rules)) await syncRights(tx, p);
    await audit(tx, { userId: u.id, action: 'change', entity: 'plugin', title: tr('Правила модулей'), data: { changed: Object.keys(after).filter((k) => !same(before[k as keyof PluginRules], after[k as keyof PluginRules])) } });
    await emit(tx, 'push', { userIds: 'all', topic: 'modules' });
    await announce(tx);
  });
  await refreshPlugins(app.sql);
}

// ——— Программа разработчика ———

/** Ключ API с правами модуля. Прежний при этом перестаёт работать. */
export async function giveKey(app: FastifyInstance, u: SessionUser, p: Live): Promise<{ token: string }> {
  needKeeper(u);
  return app.sql.begin(async (tx) => {
    await needWithin(tx, u, p);
    await tx`update api_keys set revoked_at = now(), revoked_by = ${u.id} where user_id = ${p.userId} and source = 'plugin' and revoked_at is null`;
    const rights = keyRights(p);
    // Раздела каналов нет в списке разрешений, поэтому общий путь создания ключа его не примет: ключ получает его следом.
    const { [CHANNELS]: _, ...scopes } = rights.scopes;
    const { id, token } = await createKey(tx, u, { name: tr('Модуль «{name}»', { name: p.name }).slice(0, 100), rights: { ...rights, scopes }, ips: [], rate: p.rules.limits.rate, expiresAt: null, userId: p.userId!, source: 'plugin' });
    await tx`update api_keys set rights = ${tx.json(rights as never)} where id = ${id}`;
    return { token: token! };
  });
}
/** Секрет подписи показывают целиком: его вписывают в программу разработчика. again: выдать новый, старый сразу перестаёт подходить. */
export async function signSecret(app: FastifyInstance, u: SessionUser, p: Live, again: boolean): Promise<{ secret: string }> {
  needKeeper(u);
  const secret = again ? newSecret() : openSecret(p.signSecret);
  await app.sql.begin(async (tx) => {
    if (again) await tx`update plugins set sign_secret = ${sealSecret(secret)} where id = ${p.id}`;
    await audit(tx, { userId: u.id, action: again ? 'change' : 'view_secret', entity: 'plugin', entityId: p.id, title: p.name, data: { sign: true } });
    if (again) await announce(tx);
  });
  if (again) await refreshPlugins(app.sql);
  return { secret };
}
