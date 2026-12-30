// Смена типа поля на «Секрет» и обратно и включение скрытой части: старый текст не должен остаться там, где его прочтут без записи в журнал.
import { isGroup, isSecretRef, type FieldDef, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { baseGrant } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { bad, forbidden } from '../../core/errors.ts';
import { openRefs } from '../../core/vault.ts';
import type { Db } from '../../db.ts';

/** Снять скрытие со всего поля это то же, что открыть его в каждой строке. */
export function needRevealAll(user: SessionUser, baseId: string, field: FieldDef): void {
  if (baseGrant(user.access, baseId).reveal !== 'all') throw forbidden(tr('Поле «{name}» скрыто. Снять это может тот, кому открыто скрытое во всех строках базы', { name: field.name }));
}
/** Условие с самим секретом внутри хранилось бы открытым текстом: в сохранённых условиях можно только «пусто» и «заполнено». */
export function needNoSecretValue(fields: FieldDef[], filter: Filter | null | undefined): void {
  for (const x of filter?.items ?? []) {
    if (isGroup(x)) needNoSecretValue(fields, x);
    else {
      const f = fields.find((y) => y.id === x.field);
      if (f?.type === 'secret' && x.op !== 'empty' && x.op !== 'filled') throw bad(tr('Условие по секрету «{name}» нельзя сохранить: его значение осталось бы открытым текстом. Подойдёт «пусто» или «заполнено»', { name: f.name }));
    }
  }
}

/** Значения секретов этой пачки строк. */
export const secretTexts = (db: Db, field: FieldDef, rows: { data: RowData }[]): Promise<Map<string, string>> =>
  openRefs(db, rows.flatMap((r) => { const v = r.data[field.id]; return isSecretRef(v) ? [v.secret] : []; }));

/** Убирает условия и порядок по этому полю из сохранённых видов и отчётов: в них мог остаться искомый текст. */
async function cleanSaved(db: Db, baseId: string, fieldId: string): Promise<void> {
  const clean = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.filter((y) => !(y && typeof y === 'object' && 'op' in y && (y as { field?: unknown }).field === fieldId)).map(clean);
    return x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, clean(v)])) : x;
  };
  for (const v of await db<{ id: string; config: Json }[]>`select id, config from views where base_id = ${baseId} and config::text like ${`%"${fieldId}"%`}`) {
    const next = clean(v.config) as { sort?: { field: string }[]; group?: string | null };
    if (Array.isArray(next.sort)) next.sort = next.sort.filter((s) => s.field !== fieldId);
    if (next.group === fieldId) next.group = null;
    await db`update views set config = ${db.json(next as never)} where id = ${v.id}`;
  }
  for (const r of await db<{ id: string; config: Json }[]>`select id, config from reports where config ->> 'of' = ${baseId} and config::text like ${`%"${fieldId}"%`}`) {
    await db`update reports set config = ${db.json(clean(r.config) as never)} where id = ${r.id}`;
  }
}

/**
 * Стирает прежний текст поля из истории, очереди событий и сохранённых условий. В истории остаётся, что значение меняли, но не какое.
 * Формулы, которые раньше брали это поле, могли повторить его текст: такие записи тоже убираются.
 */
export async function forgetText(db: Db, baseId: string, field: FieldDef): Promise<void> {
  const was = (n: number) => db`case when h.changes -> ${field.id} -> ${n} = 'null'::jsonb then null::jsonb else '{"secret": "0"}'::jsonb end`;
  const formulas = (await db<{ id: string }[]>`select id from fields where base_id = ${baseId} and type = 'formula'`).map((x) => x.id);
  if (formulas.length) {
    // Чужое слово короче трёх букв совпало бы с чем угодно.
    const texts = db`select distinct x.text from (select h.changes -> ${field.id} ->> 0 as text from row_history h where h.row_id = r.id and h.changes ? ${field.id}
      union all select h.changes -> ${field.id} ->> 1 from row_history h where h.row_id = r.id and h.changes ? ${field.id}) x where length(x.text) >= 3`;
    await db`with bad as (
        select h.id, array_agg(distinct k.key) as keys from rows r join row_history h on h.row_id = r.id, jsonb_each(h.changes) k
        where r.base_id = ${baseId} and k.key = any(${formulas}) and exists (select 1 from (${texts}) t where strpos(k.value::text, trim(both '"' from to_jsonb(t.text)::text)) > 0) group by h.id)
      update row_history h set changes = h.changes - bad.keys from bad where bad.id = h.id`;
    // Удалённая формула больше не пересчитывается, а её последнее значение лежит в строке.
    const gone = (await db<{ id: string }[]>`select id from fields where base_id = ${baseId} and type = 'formula' and archived_at is not null and config ->> 'expr' like ${`%{${field.id}}%`}`).map((x) => x.id);
    if (gone.length) await db`update rows set data = data - ${gone}::text[] where base_id = ${baseId}`;
  }
  await db`update row_history h set changes = h.changes || jsonb_build_object(${field.id}::text, jsonb_build_array(${was(0)}, ${was(1)})) from rows r where r.id = h.row_id and r.base_id = ${baseId} and h.changes ? ${field.id}`;
  const all = [field.id, ...formulas];
  await db`update outbox set payload = payload || case when jsonb_typeof(payload -> 'before') = 'object' then jsonb_build_object('before', (payload -> 'before') - ${all}::text[]) else '{}'::jsonb end
      || case when jsonb_typeof(payload -> 'after') = 'object' then jsonb_build_object('after', (payload -> 'after') - ${all}::text[]) else '{}'::jsonb end
    where kind in ('row', 'engine_change') and (payload -> 'before' ? ${field.id} or payload -> 'after' ? ${field.id})`;
  await db`update webhook_events set data = data || jsonb_build_object('row', (data -> 'row') - ${all}::text[]) where base_id = ${baseId} and jsonb_typeof(data -> 'row') = 'object'`;
  await cleanSaved(db, baseId, field.id);
}
/** Поле скрыли, а его прежние значения могли остаться в удалённых полях, которые брали их из связанной строки. Живые пересчитает событие. */
export async function forgetGathered(db: Db, fieldId: string): Promise<void> {
  for (const f of await db<{ id: string; base_id: string }[]>`select id, base_id from fields where type in ('rollup', 'lookup') and archived_at is not null and config -> 'needs' @> ${db.json([{ fields: [fieldId] }])}`) {
    await db`update rows set data = data - ${f.id} where base_id = ${f.base_id} and data ? ${f.id}`;
  }
}
/** Скрытую часть включили: формулы пересчитаны с точками, а их прежние значения в истории показывали бы всё. */
export async function forgetFormulas(db: Db, baseId: string, formulas: string[]): Promise<void> {
  if (formulas.length) await db`update row_history h set changes = h.changes - ${formulas}::text[] from rows r where r.id = h.row_id and r.base_id = ${baseId} and h.changes ?| ${formulas}`;
}
