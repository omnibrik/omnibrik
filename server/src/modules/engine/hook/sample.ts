// Что присылает сервис: пробное сообщение, проба настройки и журнал для того, кто процесс настраивает.
// Значения видит тот, кому открыты все заявки процесса, а поля с правилом «кому видно», скрытые и личные закрыты и для него: сообщение не обходит правил заявки.
import type { HookEntry, HookEntryFull, HookPreview, HookView } from '@crm/shared/builder';
import { currencyOf, formatMoney } from '@crm/shared/money';
import { isCovered, isEmpty, kindOf, parseValue, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { isSpoiled, itemsAt, leavesOf, misfit, onceKey, readHook, splitPath, takesOf, type HookItem, type HookMessage } from '@crm/shared/hook';
import { locale, type Phrase, told, tr } from '@crm/shared/i18n';
import type { FormField, HookStart, HookTake, ProcessDef } from '@crm/shared/process';
import { baseGrant, can, isAdmin, owns } from '@crm/shared/rights';
import { blindEyes, type Viewer } from '@crm/shared/sight';
import type { SessionUser } from '../../../core/access.ts';
import { loadChoices } from '../../../core/choices.ts';
import { conflict, forbidden, missing } from '../../../core/errors.ts';
import { emit } from '../../../core/events.ts';
import { companyZone } from '../../../core/lang.ts';
import { loadFields } from '../../../core/rows.ts';
import { sealSecret } from '../../../core/security.ts';
import type { Db } from '../../../db.ts';
import { rightsOf } from '../../processes/rights.ts';
import { loadDef } from '../defs.ts';
import { Sight } from '../sight.ts';
import { KEEP, openMessage } from './log.ts';
import { shorten } from './parse.ts';
import { basesFor, NO_ONCE } from './take.ts';

/** Сколько ждём пробное сообщение. */
const WAIT = '30 minutes';

export interface HookProcess {
  id: string;
  name: string;
  kind_id: string;
  created_by: string | null;
  archived_at: Date | null;
  published: number | null;
  draft: ProcessDef;
  live: ProcessDef | null;
}
/** Процесс, который этот человек может менять, со стартом «Из другого сервиса» в черновике. */
export async function hookProcess(db: Db, u: SessionUser, id: string): Promise<HookProcess> {
  const [p] = await db<HookProcess[]>`select p.id, p.name, p.kind_id, p.created_by, p.archived_at, p.published, p.draft, v.def as live from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.id = ${id}`;
  if (!p) throw missing('Такого процесса нет');
  if (!rightsOf(u, p).edit) throw forbidden('Менять этот процесс вам нельзя');
  return p;
}
export function needHook(p: HookProcess): void {
  if (p.archived_at) throw conflict('Процесс в архиве. Сначала верните его');
  if (p.draft.start.kind !== 'webhook') throw conflict('Этот процесс запускается не из другого сервиса');
}
/** Открыты ли этому человеку сообщения: в них то же, что в заявках. */
const readsAll = (u: SessionUser, p: HookProcess): boolean => isAdmin(u.access) || rightsOf(u, p).watch === 'all';

// ——— Что закрыто ———

/** items.0.name, items.*.name и items.[code=x].name это одно и то же место сообщения. */
const place = (path: string): string => splitPath(path).map((s) => (typeof s !== 'string' || /^\d+$/.test(s) ? '*' : s)).join('\n').replace(/^@body\n?/, '');
/** Закрыта ли эта часть сообщения: сюда смотрит поле, которого человеку целиком не видно. */
type Shut = (path: string) => boolean;
/** some: закрыто хоть что-нибудь. Сообщение, которое не разобралось, по частям не закрыть, и тогда его не видно целиком. */
async function shutFor(db: Db, u: SessionUser, p: HookProcess, m: HookMessage, defs: (ProcessDef | null)[]): Promise<{ shut: Shut; some: boolean }> {
  const choices = await loadChoices(db);
  const personal = can(u.access, 'personal');
  const touches = new Set<Viewer>([...u.roleIds.map((id): Viewer => `role:${id}`), 'watch', ...(owns(u.access, p.id) ? ['owner' as const] : [])]);
  const closed = new Set<string>();
  let some = false;
  for (const def of defs) {
    if (def?.start.kind !== 'webhook') continue;
    const sight = new Sight(def, blindEyes({ admin: isAdmin(u.access), personal, personalBy: choices.sightPersonal, openWho: choices.sightOpenWho, openHow: choices.sightOpenHow, touches }));
    const each = def.start.each;
    some ||= def.form.some((f) => !sight.full(f));
    for (const t of takesOf(def.form, def.start, m)) {
      const f = def.form.find((x) => x.id === t.field);
      if (!f) continue;
      if (!t.rows) {
        if (!sight.full(f)) closed.add(place(t.path));
        // Без сопоставления в списке each ключи берутся из каждого элемента.
        if (!def.start.take?.length && each && !sight.full(f)) closed.add(place(`${each}.*.${t.path}`));
        continue;
      }
      const fields = f.linkBaseId ? await loadFields(db, f.linkBaseId) : [];
      const g = f.linkBaseId ? baseGrant(u.access, f.linkBaseId) : null;
      for (const s of t.rows.set) {
        const own = fields.find((x) => x.id === s.field);
        if (own && (isCovered(own) || (own.personal && !personal) || g?.hidden.includes(own.id) || g?.view !== 'all')) closed.add(place(s.path));
      }
    }
  }
  return { some: some || closed.size > 0, shut: (path) => { const at = place(path); return [...closed].some((c) => c === '' || at === c || at.startsWith(`${c}\n`)); } };
}
const never: Shut = () => false;
const always: Shut = () => true;

// ——— Пробное сообщение ———

interface SampleRow {
  waits: Date | null;
  by_id: string | null;
  body: Buffer | null;
  at: Date | null;
  own: boolean;
  signed: 'ok' | 'wrong' | null;
  probe: HookView['probe'];
}
const sealed = (m: HookMessage): Buffer => {
  const text = JSON.stringify(m);
  return sealSecret(Buffer.byteLength(text) <= KEEP ? text : JSON.stringify({ ...m, body: shorten(m.body) }));
};
const tell = (db: Db, id: string) => emit(db, 'push', { userIds: 'all', topic: `hook:${id}` });
/** Пришло первое сообщение, пока человек ждал. */
export async function keepSample(db: Db, processId: string, m: HookMessage, o: { own: boolean; signed: 'ok' | 'wrong' | null }): Promise<void> {
  const got = await db`update hook_samples set body = ${sealed(m)}, at = now(), waits_until = null, own = ${o.own}, signed = ${o.signed} where process_id = ${processId} and waits_until > now() returning 1`;
  if (got.length) await tell(db, processId);
}
export async function keepProbe(db: Db, processId: string, probe: NonNullable<HookView['probe']>): Promise<void> {
  await db`update hook_samples set probe = ${db.json(probe as never)} where process_id = ${processId} and waits_until > now()`;
  await tell(db, processId);
}
/** Человек вставил пример сам или взял его из журнала. */
export async function putSample(db: Db, u: SessionUser, processId: string, m: HookMessage, own: boolean): Promise<void> {
  await db`insert into hook_samples (process_id, by_id, body, at, own) values (${processId}, ${u.id}, ${sealed(m)}, now(), ${own})
    on conflict (process_id) do update set by_id = excluded.by_id, body = excluded.body, at = excluded.at, own = excluded.own, waits_until = null, signed = null`;
  await tell(db, processId);
}
export async function waitSample(db: Db, u: SessionUser, processId: string, on: boolean): Promise<void> {
  if (on) await db`insert into hook_samples (process_id, by_id, waits_until) values (${processId}, ${u.id}, now() + ${WAIT}::interval) on conflict (process_id) do update set by_id = excluded.by_id, waits_until = excluded.waits_until, probe = null`;
  else await db`update hook_samples set waits_until = null where process_id = ${processId}`;
  await tell(db, processId);
}
export const dropSample = async (db: Db, processId: string): Promise<void> => {
  await db`delete from hook_samples where process_id = ${processId}`;
  await tell(db, processId);
};
const loadSample = async (db: Db, id: string): Promise<SampleRow | undefined> =>
  (await db<SampleRow[]>`select case when waits_until > now() then waits_until end as waits, by_id, body, at, own, signed, probe from hook_samples where process_id = ${id}`)[0];

/** Сообщение глазами человека. own: он прислал его сам. */
async function view(db: Db, u: SessionUser, p: HookProcess, m: HookMessage, own: boolean, version: number | null): Promise<{ open: boolean; shut: Shut; some: boolean }> {
  const open = own || readsAll(u, p);
  if (!open) return { open, shut: always, some: true };
  if (own) return { open, shut: never, some: false };
  return { open, ...(await shutFor(db, u, p, m, [p.draft, p.live, version ? await loadDef(db, p.id, version) : null])) };
}
export async function readView(db: Db, u: SessionUser, p: HookProcess): Promise<HookView> {
  const s = await loadSample(db, p.id);
  const m = openMessage(s?.body ?? null);
  const seen = m && (await view(db, u, p, m, s!.own && s!.by_id === u.id, p.published));
  const [{ failed }] = await db<{ failed: number }[]>`select coalesce(sum(times), 0)::int as failed from hook_log where process_id = ${p.id} and state = 'failed' and at > now() - interval '1 day'`;
  return { waits: s?.waits?.toISOString() ?? null, probe: s?.probe ?? null, failed, sample: m && seen && s?.at ? { at: s.at.toISOString(), signed: s.signed, open: seen.open, leaves: leavesOf(m, seen.shut), hidden: m.hidden ?? [] } : null };
}

// ——— Проба настройки ———

const words = (f: FieldDef, v: Json, data: RowData): string => {
  if (kindOf(f) === 'money' && typeof v === 'number') return formatMoney(v, currencyOf(f, data));
  if (f.type === 'bool') return v ? tr('да') : tr('нет');
  if (f.type === 'datetime') return new Date(String(v)).toLocaleString(locale(), { timeZone: companyZone(), dateStyle: 'medium', timeStyle: 'short' });
  const label = (x: Json) => f.options?.find((o) => o.id === x)?.label ?? String(x);
  return Array.isArray(v) ? v.map(label).join(', ') : label(v);
};
/** Что получится из пробного сообщения. Ничего не записывает. */
export async function tryHook(db: Db, u: SessionUser, p: HookProcess, start: HookStart, form: FormField[]): Promise<HookPreview> {
  const s = await loadSample(db, p.id);
  const m = openMessage(s?.body ?? null);
  if (!m) throw conflict('Пробного сообщения ещё нет. Поймайте его или вставьте пример');
  const seen = await view(db, u, p, m, s!.own && s!.by_id === u.id, p.published);
  const def = { form, start } as Pick<ProcessDef, 'form' | 'start'>;
  const list = start.each ? itemsAt(m, start.each) : null;
  const all: (HookItem | undefined)[] = list ?? [undefined];
  const fit = all.filter((i) => !misfit(start, m, i));
  const why = !all.length ? tr('В сообщении нет списка «{path}» или он пустой', { path: start.each! }) : !fit.length ? tr('Не подошло под условие: {path}', { path: misfit(start, m, all[0])!.path }) : null;
  const at = fit[0] ?? all[0];
  const bases = await basesFor(db, def, start).catch(() => new Map<string, FieldDef[]>());
  // Ключи без сопоставления лежат в самом элементе списка, а не в сообщении.
  const near: HookMessage = !start.take?.length && at ? { ...m, body: at.value } : m;
  const read = readHook(form, start, near, { zone: companyZone(), base: (id) => bases.get(id) }, start.take?.length ? at : undefined);
  const known: RowData = {};
  for (const f of [...form].sort((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
    const r = read.data[f.id] === undefined ? null : parseValue(f, read.data[f.id], known);
    if (r?.ok && !isEmpty(r.value)) known[f.id] = r.value!;
  }
  const takes = takesOf(form, start, near);
  const fields = form.flatMap((f): HookPreview['fields'] => {
    const mine = takes.filter((t) => t.field === f.id);
    if (!mine.length) return [];
    const error = read.notes.find((n) => n.field === f.id)?.text;
    const shut = mine.some((t: HookTake) => [t.path, ...(t.rows?.set ?? []).map((x) => x.path)].some(seen.shut)) || f.type === 'secret';
    const rows = read.rows.find((r) => r.field === f.id);
    if (rows) return [{ id: f.id, value: null, text: tr('{n} {n|строка|строки|строк}', { n: rows.list.length }), ...(error ? { error } : {}) }];
    const v = known[f.id];
    if (v === undefined) return [{ id: f.id, value: null, text: '', ...(error ? { error: shut ? tr('значение не подошло') : error } : {}) }];
    return [shut ? { id: f.id, value: null, text: '•••', shut: true as const } : { id: f.id, value: v, text: words(f, v, known), ...(error ? { error } : {}) }];
  });
  const once = onceKey(start, m, at);
  return { count: fit.length, why, fields, once: once !== null && start.once && seen.shut(start.once) ? '•••' : once, note: fit.length && start.once && once === null ? told(NO_ONCE(start)) : null };
}

// ——— Журнал ———

interface LogRow {
  id: number;
  at: Date;
  state: HookEntry['state'];
  why: Phrase | null;
  detail: Phrase | null;
  times: number;
  request_ids: string[];
  version: number | null;
  kept: boolean;
  partly: boolean;
}
const COLUMNS = (db: Db) => db`id, at, state, why, detail, times, request_ids, version, body is not null as kept, partly`;
async function toEntries(db: Db, u: SessionUser, p: HookProcess, list: LogRow[]): Promise<HookEntry[]> {
  const open = readsAll(u, p);
  const ids = [...new Set(list.flatMap((r) => r.request_ids))];
  const requests = new Map(ids.length ? (await db<{ id: string; no: number }[]>`select id, no from requests where id = any(${ids}::uuid[])`).map((r) => [r.id, r]) : []);
  return list.map((r) => ({
    id: r.id, at: r.at.toISOString(), state: r.state, why: r.why && told(r.why), detail: open && r.detail ? told(r.detail) : null, times: r.times,
    requests: r.request_ids.flatMap((id) => { const x = requests.get(id); return x ? [{ id: x.id, no: x.no }] : []; }), kept: r.kept, partly: r.partly,
  }));
}
export const PAGE = 30;
export async function listLog(db: Db, u: SessionUser, p: HookProcess, o: { before?: number; state?: string }): Promise<{ items: HookEntry[]; more: boolean }> {
  const list = await db<LogRow[]>`select ${COLUMNS(db)} from hook_log where process_id = ${p.id} ${o.before ? db`and id < ${o.before}` : db``} ${o.state === 'partly' ? db`and state = 'taken' and partly` : o.state ? db`and state = ${o.state}` : db``} order by id desc limit ${PAGE + 1}`;
  return { items: await toEntries(db, u, p, list.slice(0, PAGE)), more: list.length > PAGE };
}
export async function openLog(db: Db, u: SessionUser, p: HookProcess, id: number): Promise<HookEntryFull> {
  const [r] = await db<(LogRow & { body: Buffer | null })[]>`select ${COLUMNS(db)}, body from hook_log where process_id = ${p.id} and id = ${id}`;
  if (!r) throw missing('Такого сообщения в журнале уже нет');
  const m = openMessage(r.body);
  const seen = m && (await view(db, u, p, m, false, r.version));
  return { ...(await toEntries(db, u, p, [r]))[0], open: seen?.open ?? false, leaves: m && seen ? leavesOf(m, seen.shut) : [], raw: m?.raw !== undefined && seen && !seen.some ? m.raw : null, spoiled: !!m && isSpoiled(m) };
}
