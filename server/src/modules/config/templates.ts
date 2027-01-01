// Шаблон это документ настройки с названием и описанием: готовый из поставки или сохранённый из этой системы.
import { isObj, type ConfigDoc, type Obj, type TemplateInfo, type Warning } from '@crm/shared/config/doc';
import type { TemplateCard } from '@crm/shared/config/catalog';
import { inEvery, tr } from '@crm/shared/i18n';
import { startedBy } from '@crm/shared/process';
import { isAdmin } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { missing } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { allowed, openNames, readContext } from './engine.ts';
import { fit } from './fit.ts';
import { configParts } from './registry.ts';
import { BUILTIN } from './templates/index.ts';
import { toDoc, type Builtin } from './templates/kit.ts';
import { upgradeDoc } from './versions.ts';

/** Что внутри документа: разделы и названия, без применения. */
export function contentsOf(doc: ConfigDoc): TemplateInfo['contents'] {
  return configParts().flatMap((p) => {
    const part = doc.parts[p.key];
    if (!isObj(part)) return [];
    // У раздела без названий (права ролей) показывать нечего: о них скажет сравнение.
    const named = p.single ? [] : Object.values(part).filter((x): x is Obj & { name: string } => isObj(x) && typeof x.name === 'string');
    return named.length || p.single ? [{ part: p.key, title: p.title, names: named.map((x) => x.name), abouts: named.map((x) => (typeof x.about === 'string' ? x.about : '')), ...(p.key === 'processes' ? { starts: named.map((x) => startedBy(String((x.def as { start?: { kind?: string } } | undefined)?.start?.kind))) } : {}) }] : [];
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
    // Примеры лежат в базах: кому закрыты базы, тому и они.
    const { examples, ...rest } = doc;
    const open = examples && Object.fromEntries(Object.entries(examples).filter(([k]) => isObj(parts.bases) && k in parts.bases));
    return { doc: { ...rest, parts, ...(open && Object.keys(open).length ? { examples: open } : {}) }, partial };
  };
}

export const cardOf = (b: Builtin): TemplateCard => ({
  group: b.group, words: inEvery(() => `${tr(b.name)} ${tr(b.words)}`).join(' '), fits: (b.fits ?? []).map((x) => tr(x)), reach: inEvery(() => (b.fits ?? []).map((x) => tr(x)).join(' ')).join(' '),
  narrow: b.narrow ?? !!b.hidden, lacks: tr(b.lacks), later: b.later ?? [],
});
export async function listTemplates(db: Db, user: SessionUser): Promise<TemplateInfo[]> {
  const own = await db<{ id: string; name: string; about: string | null; doc: ConfigDoc; created_at: Date }[]>`select id, name, about, doc, created_at from config_templates order by created_at desc`;
  const cut = own.length ? await cutFor(db, user) : null;
  const names = BUILTIN.some((b) => b.hidden) ? await openNames(db) : null;
  const seen = BUILTIN.filter((b) => !b.hidden || !!names!.byKey(b.hidden.split('.')[0], b.hidden.split('.')[1]));
  return [
    ...seen.map((b) => ({ id: b.id, name: tr(b.name), about: tr(b.about), builtin: true, icon: b.icon, createdAt: null, contents: contentsOf(toDoc(b)), partial: false, card: cardOf(b) })),
    ...own.map((t) => {
      const { doc, partial } = cut!(t.doc);
      return { id: t.id, name: t.name, about: t.about ?? '', builtin: false, icon: 'file-text', createdAt: t.created_at.toISOString(), contents: contentsOf(doc), partial, card: null };
    }),
  ];
}
/** Содержимое шаблона для человека. partial: показано не всё. whole: файл целиком, чтобы унести в другую систему. */
export async function seeTemplate(db: Db, user: SessionUser, id: string, o: { whole?: boolean } = {}): Promise<{ doc: ConfigDoc & { name: string }; partial: boolean }> {
  const ready = BUILTIN.find((b) => b.id === id);
  if (ready) return { doc: o.whole ? toDoc(ready) : (await loadTemplate(db, id)).doc, partial: false };
  return (await cutFor(db, user))((await loadTemplate(db, id)).doc) as { doc: ConfigDoc & { name: string }; partial: boolean };
}
/** Шаблон целиком: чтобы сравнить и применить. Права на каждый раздел проверяет само сравнение. notes: о чём сказать до установки. */
export async function loadTemplate(db: Db, id: string): Promise<{ doc: ConfigDoc & { name: string }; notes: Warning[] }> {
  const ready = BUILTIN.find((b) => b.id === id);
  if (ready) return fit(db, () => toDoc(ready), { was: ready.was, title: tr(ready.name), visits: ready.visits });
  const [t] = /^[0-9a-f-]{36}$/.test(id) ? await db`select name, about, doc from config_templates where id = ${id}` : [];
  if (!t) throw missing('Такого шаблона нет');
  return { doc: { ...upgradeDoc(t.doc), name: t.name, about: t.about }, notes: [] };
}
