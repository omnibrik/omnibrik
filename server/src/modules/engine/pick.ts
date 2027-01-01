// Поля формы, у которых выбирать можно не всё. Условие сравнивает с тем, что стоит в форме сейчас, и со всем, что заявка уже знает.
import { picks } from '@crm/shared/choose';
import type { FieldDef, Json, RowData } from '@crm/shared/fields';
import type { FormField } from '@crm/shared/process';
import type { SessionUser } from '../../core/access.ts';
import { limited, refusals, type Refusal } from '../../core/choose.ts';
import { freshRows, loadRow } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { pickClosed, seesCell, type Sees } from '../bases/common.ts';
import { sightOf, type Case } from './sight.ts';
import { Values } from './values.ts';

/** Значения заявки вместе с тем, что стоит в форме. who: «я» в условии это тот, кто заполняет. */
export async function withForm(values: Values, form: FormField[], data: RowData, who?: { id: string; teamId: string | null }): Promise<Values> {
  const next = new Values(Object.create(values.s, { data: { value: { ...values.s.data, ...data } }, ...(who ? { me: { value: { id: who.id, teamId: who.teamId } } } : {}) }) as Values['s']);
  await next.prepare(form.filter(picks).map((f) => f.where));
  return next;
}
const firstId = (v: Json | undefined): string | null => (Array.isArray(v) ? (v.length ? String(v[0]) : null) : typeof v === 'string' && v ? v : null);
const baseOf = async (db: Db, rowId: string) => (await db<{ base_id: string }[]>`select base_id from rows where id = ${rowId}`)[0]?.base_id;

/** Видит ли человек значение заявки, с которым сравнивает условие. То, что он вписывает сам, он видит. */
export function seesValue(db: Db, user: SessionUser, values: Values, form: FormField[], requestId: string | null): Sees {
  const cell = async (rowId: string | null, id: string, sub?: string): Promise<boolean> => {
    const base = rowId && (await baseOf(db, rowId));
    if (!base) return true;
    const mine = (await db`select 1 from issued_rows where row_id = ${rowId} and user_id = ${user.id} limit 1`).length > 0;
    if (!mine && !(await seesCell(db, user, base, id, rowId))) return false;
    if (!sub) return true;
    const f = (await values.baseFields(base)).find((x) => x.id === id);
    return !!f?.linkBaseId && seesCell(db, user, f.linkBaseId, sub, firstId((await loadRow(db, rowId)).data[id]));
  };
  return async (ref) => {
    const [root, a, b] = ref.split('.');
    if (root === 'row') return cell(values.s.rowId, a, b);
    // Сама строка шага: сравнить с ней может тот, кому она видна.
    if (root === 'step') return cell(firstId(values.s.steps[a]?.rowId), b === 'rowId' || b === 'rowIds' ? '@no' : b);
    if (root !== 'data') return true;
    const t = values.look(`data.${a}`);
    if (!form.some((f) => f.id === a) && t.field && requestId) {
      const [r] = await db<Case[]>`select id, process_id, version, starter_id, team_id from requests where id = ${requestId}`;
      if (r && !(await sightOf(db, user, r, { def: values.s.def })).full(t.field)) return false;
    }
    return !b || (!!t.field?.linkBaseId && seesCell(db, user, t.field.linkBaseId, b, firstId(t.value)));
  };
}

/** Что из выбранного в форме выбирать нельзя. user: ответил сотрудник, и для него действует ещё и видимость полей. Строки остаются под замком до конца транзакции. */
export async function formRefusals(db: Db, values: Values, form: FormField[], before: RowData, data: RowData, o: { user?: SessionUser; requestId?: string | null }): Promise<Refusal[]> {
  if (!form.some(limited)) return [];
  const v = await withForm(values, form, data, o.user);
  const look = (ref: string) => v.look(ref);
  if (o.user) {
    const sees = seesValue(db, o.user, v, form, o.requestId ?? null);
    for (const f of form.filter(picks)) {
      if (JSON.stringify(data[f.id] ?? null) === JSON.stringify(before[f.id] ?? null) || !firstId(data[f.id])) continue;
      const closed = await pickClosed(db, o.user, f, { look, sees });
      if (closed) return [{ id: f.id, name: f.name, text: closed, taken: false }];
    }
  }
  return (await refusals(db, [{ fields: form as FieldDef[], before, data, look, who: { id: o.user?.id ?? values.s.starterId } }], freshRows, 'data'))[0];
}
