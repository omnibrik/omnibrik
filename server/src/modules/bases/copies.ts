// Прежние значения поля. Смена типа или удаление варианта может их потерять, а откат настройки вернёт только само поле.
// Поэтому перед такой правкой значения копируются, а запись истории помнит, какие копии вернуть.
import { isEmpty, type FieldDef, type Json } from '@crm/shared/fields';
import { emit } from '../../core/events.ts';
import { touchedBase } from '../../core/rollup.ts';
import { loadFields, withFormulas } from '../../core/rows.ts';
import type { Db, Sql } from '../../db.ts';
import { loadRules } from '../health/rules.ts';
import { rewriteRows } from './convert.ts';


/** Строк в одной копии: у jsonb есть предел размера. */
const PIECE = 10_000;

type Was = Pick<FieldDef, 'type' | 'currency' | 'currencyField'>;
const kindOf = (f: Was): Was => ({ type: f.type, currency: f.currency, currencyField: f.currencyField });
const sameKind = (a: Was, b: Was) => a.type === b.type && (a.currency ?? null) === (b.currency ?? null) && (a.currencyField ?? null) === (b.currencyField ?? null);
/** Вариант списка могли убрать позже. */
const fits = (f: FieldDef, v: Json): boolean => (f.type === 'list' ? !!f.options?.some((o) => o.id === v) : f.type === 'multi' ? Array.isArray(v) && v.every((x) => f.options?.some((o) => o.id === x)) : true);

/** Зовёт маршрут перед тем, как перепишет значения, в той же транзакции. Секрет не копируем: открытый текст, который хотели спрятать, остался бы лежать здесь. */
export async function saveCopy(tx: Db, baseId: string, from: FieldDef, to: FieldDef): Promise<void> {
  if (from.type === 'secret' || to.type === 'secret') return;
  await tx`insert into agent_copies (base_id, field_id, was, data) select ${baseId}, ${from.id}, ${tx.json(kindOf(from) as never)}, jsonb_object_agg(id, value)
    from (select id, data -> ${from.id} as value, (row_number() over (order by id) - 1) / ${PIECE} as piece from rows where base_id = ${baseId} and data ? ${from.id}) x group by piece order by piece`;
}

/** Привязывает к записи истории копии, сделанные с момента since. Без него: в этой же транзакции. bases: какие базы затронула запись. */
export async function linkCopies(tx: Db, history: number, bases: string[], since?: Date): Promise<number> {
  if (!bases.length) return 0;
  return (await tx`update agent_copies set history_id = ${history} where history_id is null and base_id = any(${bases}::uuid[]) and created_at >= ${since ?? tx`now()`}`).count;
}
/** Базы, чьи прежние значения вернёт откат этой записи. */
export const copiedBases = async (db: Db, history: number): Promise<string[]> => (await db<{ base_id: string }[]>`select distinct base_id from agent_copies where history_id = ${history} and used_at is null`).map((x) => x.base_id);

/** Ставит на место прежние значения. Строки, которые с тех пор правили, не трогает. Возвращает, сколько значений вернулось. */
export async function returnCopies(tx: Db, history: number): Promise<number> {
  const list = await tx<{ id: string; base_id: string; field_id: string; was: Was | null; data: Record<string, Json>; created_at: Date }[]>`select * from agent_copies where history_id = ${history} and used_at is null order by created_at, id`;
  let total = 0;
  for (const [base, copies] of Map.groupBy(list, (c) => c.base_id)) {
    await tx`select 1 from bases where id = ${base} for update`;
    const fields = await loadFields(tx, base);
    let n = 0;
    for (const [id, own] of Map.groupBy(copies, (c) => c.field_id)) {
      const f = fields.find((x) => x.id === id);
      if (!f) continue;
      // Правок одного поля в записи может быть несколько: самое раннее значение и есть прежнее.
      const back = new Map<string, { value: Json; exact: boolean }>();
      for (const c of own) {
        if (c.was && !sameKind(c.was, f)) continue;
        const later = new Set((await tx<{ id: string }[]>`select id from rows where base_id = ${base} and updated_at > ${c.created_at}`).map((r) => r.id));
        for (const [row, value] of Object.entries(c.data)) if (!back.has(row) && !later.has(row) && fits(f, value)) back.set(row, { value, exact: !!c.was });
      }
      n += await rewriteRows(tx, base, (rows) => rows.map((r) => {
        const v = back.get(r.id);
        return v && (isEmpty(r.data[id]) || (v.exact && JSON.stringify(r.data[id]) !== JSON.stringify(v.value))) ? withFormulas(fields, { ...r.data, [id]: v.value }) : null;
      }));
    }
    if (n) {
      await touchedBase(tx, base);
      await emit(tx, 'push', { userIds: 'all', topic: `rows:${base}` });
    }
    total += n;
  }
  await tx`update agent_copies set used_at = now() where id = any(${list.map((c) => c.id)}::uuid[])`;
  return total;
}

/** Строки стёрты насовсем: их значений не должно остаться и в копиях. */
export const forgetCopies = async (tx: Db, rows: string[]): Promise<void> => void (await tx`update agent_copies set data = data - ${rows}::text[] where data ?| ${rows}::text[]`);
export async function sweepCopies(sql: Sql): Promise<void> {
  const { copies } = (await loadRules(sql)).keep;
  await sql`delete from agent_copies where created_at < now() - make_interval(days => ${copies}) or (history_id is null and created_at < now() - interval '1 day')`;
}
