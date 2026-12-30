// Шаблон это документ настройки с названием и описанием: готовый из поставки или сохранённый из этой системы.
import { isObj, type ConfigDoc, type Obj, type TemplateInfo } from '@crm/shared/config/doc';
import { isAdmin } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { missing } from '../../core/errors.ts';
import { loadInbox } from '../../core/channels.ts';
import type { Db } from '../../db.ts';
import { allowed, openNames, readContext } from './engine.ts';
import { configParts } from './registry.ts';
import { BUILTIN } from './templates/index.ts';
import { toDoc } from './templates/kit.ts';
import { upgradeDoc } from './versions.ts';
import { tr } from '@crm/shared/i18n';

/** Что внутри документа: разделы и названия, без применения. */
export function contentsOf(doc: ConfigDoc): TemplateInfo['contents'] {
  return configParts().flatMap((p) => {
    const part = doc.parts[p.key];
    if (!isObj(part)) return [];
    // У раздела без названий (права ролей) показывать нечего: о них скажет сравнение.
    const names = p.single ? [] : Object.values(part).flatMap((x) => (isObj(x) && typeof x.name === 'string' ? [x.name] : []));
    return names.length || p.single ? [{ part: p.key, title: p.title, names }] : [];
  });
}

type Cut = (doc: ConfigDoc) => { doc: ConfigDoc; partial: boolean };
/** Шаблон сохранил тот, кому открыто больше. Остальные видят в нём то же, что и в самой настройке: свои разделы и открытые им процессы и счета. */
async function cutFor(db: Db, user: SessionUser): Promise<Cut> {
  if (isAdmin(user.access)) return (doc) => ({ doc, partial: false });
  const names = await openNames(db);
  const seen = new Map<string, string[]>();
  for (const p of configParts()) if (p.visible && allowed(user, p)) seen.set(p.key, await p.visible(readContext(db, names), user));
  return (doc) => {
    let partial = false;
    const parts: ConfigDoc['parts'] = {};
    for (const [key, part] of Object.entries(doc.parts)) {
      const p = configParts().find((x) => x.key === key);
      // Чего эта версия не знает, о том и судить нельзя.
      if (!p || !allowed(user, p)) {
        partial = true;
        continue;
      }
      const open = seen.get(key);
      // Объекта с таким ключом в системе нет: шаблон пришёл из файла, скрывать нечего.
      const keep = ([k]: [string, unknown]) => !open || open.includes(k) || (!p.single && !names.byKey(key, k));
      parts[key] = isObj(part) ? Object.fromEntries(Object.entries(part).filter(keep)) : part;
      if (isObj(part) && Object.keys(parts[key] as Obj).length < Object.keys(part).length) partial = true;
    }
    return { doc: { ...doc, parts }, partial };
  };
}

export async function listTemplates(db: Db, user: SessionUser): Promise<TemplateInfo[]> {
  const own = await db<{ id: string; name: string; about: string | null; doc: ConfigDoc; created_at: Date }[]>`select id, name, about, doc, created_at from config_templates order by created_at desc`;
  const cut = own.length ? await cutFor(db, user) : null;
  return [
    ...BUILTIN.map((b) => ({ id: b.id, name: tr(b.name), about: tr(b.about), builtin: true, icon: b.icon, createdAt: null, contents: contentsOf(toDoc(b)), partial: false })),
    ...own.map((t) => {
      const { doc, partial } = cut!(t.doc);
      return { id: t.id, name: t.name, about: t.about ?? '', builtin: false, icon: 'file-text', createdAt: t.created_at.toISOString(), contents: contentsOf(doc), partial };
    }),
  ];
}
/** Содержимое шаблона для человека. partial: показано не всё. whole: файл целиком, чтобы унести в другую систему. */
export async function seeTemplate(db: Db, user: SessionUser, id: string, o: { whole?: boolean } = {}): Promise<{ doc: ConfigDoc & { name: string }; partial: boolean }> {
  const ready = BUILTIN.find((b) => b.id === id);
  if (ready) return { doc: o.whole ? toDoc(ready) : await loadTemplate(db, id), partial: false };
  return (await cutFor(db, user))(await loadTemplate(db, id)) as { doc: ConfigDoc & { name: string }; partial: boolean };
}
/** Статью, счёт или вид процессов с таким названием компания уже завела сама. Решение берёт их: второй раз то же название система не примет, и решение не встало бы совсем. */
async function adopt<D extends ConfigDoc>(db: Db, names: Awaited<ReturnType<typeof openNames>>, doc: D): Promise<D> {
  const low = (x: unknown) => String(x ?? '').trim().toLowerCase();
  const own: Record<string, { id: string; name: string; kind?: string }[]> = {
    categories: await db`select id, name, kind from categories where archived_at is null`,
    accounts: await db`select id, name from accounts where archived_at is null and company_id = main_company()`,
    kinds: await db`select id, name from process_kinds where archived_at is null`,
  };
  const swap = new Map<string, string>();
  for (const [part, list] of Object.entries(own)) {
    for (const [key, x] of Object.entries((doc.parts[part] ?? {}) as Record<string, Obj>)) {
      const twin = names.live(part).some((n) => n.key === key) ? undefined : list.find((o) => low(o.name) === low(x.name) && (o.kind === undefined || o.kind === x.kind));
      if (twin) swap.set(`${part}.${key}`, `${part}.${names.key(part, twin.id)}`);
    }
  }
  if (!swap.size) return doc;
  // Ссылка записана целиком: «categories.sales». Только права ролей называют вид процессов одним ключом.
  const walk = (v: unknown, inKinds = false): unknown =>
    typeof v === 'string' ? (swap.get(v) ?? v)
      : Array.isArray(v) ? v.map((x) => walk(x))
        : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [swap.get(k) ?? (inKinds ? (swap.get(`kinds.${k}`)?.slice('kinds.'.length) ?? k) : k), walk(x)])) : v;
  const parts = Object.fromEntries(Object.entries(doc.parts).map(([part, v]) => {
    if (part in own) return [part, Object.fromEntries(Object.entries(v as Obj).filter(([k]) => !swap.has(`${part}.${k}`)).map(([k, x]) => [k, walk(x)]))];
    if (part !== 'rights') return [part, walk(v)];
    return [part, Object.fromEntries(Object.entries(v as Record<string, Obj>).map(([role, x]) => [role, Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y, k === 'kinds')]))]))];
  }));
  return { ...doc, parts };
}
/** Готовое решение дополняет работающую систему. Роли, базы и «Входящие», которые компания уже настроила, оно не переименовывает и не переключает на себя. */
async function around(db: Db, given: ConfigDoc & { name: string }): Promise<ConfigDoc & { name: string }> {
  const names = await openNames(db);
  const doc = await adopt(db, names, given);
  const known = (part: string, key: string) => names.live(part).some((x) => x.key === key);
  const roles = Object.fromEntries(Object.entries((doc.parts.roles ?? {}) as Record<string, Obj>).filter(([key]) => !known('roles', key)));
  const bases: Record<string, Obj> = {};
  for (const [key, { fields, about, ...b }] of Object.entries((doc.parts.bases ?? {}) as Record<string, Obj>)) {
    if (!known('bases', key)) bases[key] = { ...b, about, fields };
    else {
      const [now] = await db<{ about: string | null }[]>`select about from bases where id = ${names.byKey('bases', key)!.id}`;
      bases[key] = { fields, ...(now?.about ? {} : { about }) };
    }
  }
  const { inbox, ...parts } = doc.parts;
  const free = !(await loadInbox(db)).baseId;
  return { ...doc, parts: { ...parts, ...(doc.parts.roles ? { roles } : {}), ...(doc.parts.bases ? { bases } : {}), ...(inbox && free ? { inbox } : {}) } };
}
/** Шаблон целиком: чтобы сравнить и применить. Права на каждый раздел проверяет само сравнение. */
export async function loadTemplate(db: Db, id: string): Promise<ConfigDoc & { name: string }> {
  const ready = BUILTIN.find((b) => b.id === id);
  if (ready) return around(db, toDoc(ready));
  const [t] = /^[0-9a-f-]{36}$/.test(id) ? await db`select name, about, doc from config_templates where id = ${id}` : [];
  if (!t) throw missing('Такого шаблона нет');
  return { ...upgradeDoc(t.doc), name: t.name, about: t.about };
}
