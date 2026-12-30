// Опубликованные версии процессов. Версия меняется в одном случае: вместе с точностью основной валюты, поэтому её можно держать в памяти.
import type { ProcessDef } from '@crm/shared/process';
import { bothRules, plainRule, ruled, withRules, type FieldSight } from '@crm/shared/sight';
import { loadChoices } from '../../core/choices.ts';
import { missing } from '../../core/errors.ts';
import { onMain } from '../../core/rates.ts';
import type { Db } from '../../db.ts';

const cache = new Map<string, ProcessDef>();
onMain(() => cache.clear());
const keep = (key: string, def: ProcessDef): ProcessDef => {
  if (cache.size >= 500) cache.delete(cache.keys().next().value!);
  cache.set(key, def);
  return def;
};
async function versionDef(db: Db, processId: string, version: number): Promise<ProcessDef> {
  const key = `${processId}:${version}`;
  const known = cache.get(key);
  if (known) return known;
  const [v] = await db<{ def: ProcessDef }[]>`select def from process_versions where process_id = ${processId} and version = ${version}`;
  if (!v) throw missing('Эта версия процесса не найдена');
  return keep(key, v.def);
}

/** Правила видимости работающей версии. Они действуют и на прежние заявки, но только в сторону «закрыть»: открыть старое новая версия не может. */
interface LiveRules {
  version: number;
  rules: Map<string, FieldSight>;
  at: number;
}
const live = new Map<string, LiveRules>();
/** Столько другой сервер может не знать о новой версии. */
const FRESH = 3000;
export const forgetRules = (processId?: string): void => void (processId ? live.delete(processId) : live.clear());
async function liveRules(db: Db, processId: string): Promise<LiveRules> {
  const known = live.get(processId);
  if (known && Date.now() - known.at < FRESH) return known;
  const [p] = await db<{ published: number | null }[]>`select published from processes where id = ${processId}`;
  const def = p?.published ? await versionDef(db, processId, p.published) : null;
  const rules = new Map(def && ruled(def).any && (await loadChoices(db)).sightOld ? ruled(def).fields.flatMap((f) => (f.see ? [[f.id, f.see] as const] : [])) : []);
  const next = { version: p?.published ?? 0, rules, at: Date.now() };
  live.set(processId, next);
  return next;
}
export async function loadDef(db: Db, processId: string, version: number): Promise<ProcessDef> {
  const def = await versionDef(db, processId, version);
  const now = await liveRules(db, processId);
  if (now.version === version || !now.rules.size) return def;
  const key = `${processId}:${version}:${now.version}`;
  // Срок хранения отсчитывается от закрытия заявки, поэтому «стереть» и «закрыть позже» новой версии действуют и на прежние.
  return cache.get(key) ?? keep(key, withRules(def, (f) => (now.rules.has(f.id) ? { ...f, see: bothRules(f.see ?? plainRule(f), now.rules.get(f.id)!) } : f)));
}

export interface Published {
  id: string;
  name: string;
  kindId: string;
  isBlock: boolean;
  version: number;
  def: ProcessDef;
}
/** Работающая версия процесса. lock не даёт архивировать процесс, пока по нему создаётся заявка. */
export async function published(db: Db, processId: string, lock = false): Promise<Published | null> {
  const [p] = await db`select id, name, kind_id, is_block, published from processes where id = ${processId} and archived_at is null ${lock ? db`for share` : db``}`;
  if (!p?.published) return null;
  return { id: p.id, name: p.name, kindId: p.kind_id, isBlock: p.is_block, version: p.published, def: await loadDef(db, p.id, p.published) };
}
