// Строки базы для человека без входа в CRM: услуги, квартиры, вещи напрокат. Автор процесса сам отметил это у поля формы (outside), выбрал условием, какие строки показать,
// и назвал поля, которые видно рядом с названием. Больше наружу не уходит ничего, а строка, которой нет в списке, не принимается и отвечает так же, как несуществующая.
import { z } from 'zod';
import { testFilter } from '@crm/shared/cast';
import { isOpenLink, leakBases, leaksOutside, mayShowOutside, outerTitle, picks, typedSoFar, waitsFor } from '@crm/shared/choose';
import { isEmpty, type FieldDef, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { outsideFields } from '@crm/shared/tree';
import type { FormField } from '@crm/shared/process';
import type { OuterRow, OuterRows } from '@crm/shared/runtime';
import { rowTyped } from '../../core/base-fields.ts';
import { boundWhere, castNow } from '../../core/choose.ts';
import { missing } from '../../core/errors.ts';
import { nearSql, searchSql, whereSql } from '../../core/filter-sql.ts';
import { freshRows, toRow, type RowRecord } from '../../core/rows.ts';
import { idsOf, sureOf } from '../../core/spots.ts';
import { afresh } from '../../db.ts';
import { withForm } from './pick.ts';
import { outerForm } from './tasks.ts';
import type { Values } from './values.ts';

/** Сколько строк за один ответ. Дальше ищут по названию. */
const PAGE = 50;
/** Сколько строк можно выбрать в одном поле. */
const MOST = 20;

/** Поле, поиск и то, что уже набрано в форме: от этого может зависеть, какие строки подходят. */
export const outerPick = z.object({ field: z.string().min(1).max(60), q: z.string().trim().max(100).default(''), data: z.record(z.string().max(60), z.json()).default({}) });
export type OuterPick = z.infer<typeof outerPick>;

interface Shelf {
  fields: FieldDef[];
  title: FieldDef | undefined;
  shown: FieldDef[];
}
/** Что из строки видно снаружи. Решается заново на каждый запрос: поле могли сделать личным уже после публикации процесса. */
async function shelfOf(values: Values, f: FormField): Promise<Shelf | null> {
  const [base] = await values.s.db<{ title_field: string | null }[]>`select title_field from bases where id = ${f.linkBaseId!} and archived_at is null`;
  if (!base) return null;
  const fields = await values.baseFields(f.linkBaseId!);
  const title = outerTitle(fields, base.title_field);
  return { fields, title, shown: f.outside!.show.flatMap((id) => fields.filter((x) => x.id === id && x !== title && mayShowOutside(x))) };
}
async function view(values: Values, s: Shelf, rows: RowRecord[]): Promise<OuterRow[]> {
  const text = async (r: RowRecord, x: FieldDef) => (await values.text(rowTyped(s.fields, r, x.id))).slice(0, 300);
  return Promise.all(rows.map(async (r) => ({
    id: r.id, title: (s.title && (await text(r, s.title))) || tr('№ {no}', { no: r.no }),
    about: (await Promise.all(s.shown.map(async (x) => ({ name: x.name, text: await text(r, x) })))).filter((x) => x.text),
  })));
}

/** Условие сравнивает с ответом посетителя поле, которое закрыли уже после публикации. Меняя ответ, по списку узнали бы его значение, поэтому списка больше нет. */
async function leaky(values: Values, f: FormField): Promise<boolean> {
  if (!picks(f)) return false;
  const form = outsideFields(values.s.def);
  const bases = new Map<string, FieldDef[]>();
  for (const id of leakBases(f, form)) bases.set(id, await values.baseFields(id));
  return leaksOutside(f, form, (id) => bases.get(id)).typed.length > 0;
}
/** Какие из этих строк человек увидел бы в списке при таких ответах. */
async function fitting(values: Values, form: FormField[], f: FormField, data: RowData, ids: string[]): Promise<string[]> {
  const { db } = values.s;
  const found = ids.length ? await db`select r.* from rows r join bases b on b.id = r.base_id and b.archived_at is null where r.id = any(${ids}::uuid[]) and r.base_id = ${f.linkBaseId!} and r.deleted_at is null` : [];
  const rows = await freshRows(db, found.map(toRow));
  if (!picks(f)) return rows.map((r) => r.id);
  if (await leaky(values, f)) return [];
  const [v, fields] = [await withForm(values, form, data), await values.baseFields(f.linkBaseId!)];
  return rows.filter((r) => testFilter(f.where!, (id) => rowTyped(fields, r, id), (ref) => v.look(ref), castNow())).map((r) => r.id);
}
/**
 * Что из выбранного в открытых полях можно принять. Условие одного поля бывает на значения строки из другого, поэтому сравнивать можно только с уже проверенной:
 * иначе, вписав чужую строку, по списку узнали бы, что в ней записано. wrong: поля, где выбрано то, чего в списке нет.
 */
export async function openLinks(values: Values, form: FormField[], before: RowData, data: RowData): Promise<{ data: RowData; wrong: FormField[] }> {
  const out = { ...data };
  const added = (f: FormField) => { const old = idsOf(before[f.id]); return idsOf(data[f.id]).filter((id) => !old.includes(id)); };
  let left = form.filter((f) => isOpenLink(f) && !isEmpty(data[f.id]) && JSON.stringify(data[f.id]) !== JSON.stringify(before[f.id]));
  for (const f of left) out[f.id] = before[f.id] ?? null;
  for (let more = true; more && left.length;) {
    more = false;
    for (const f of left) {
      const all = [data[f.id]].flat();
      if (all.length > (f.outside!.many ? MOST : 1) || idsOf(all).length < all.length || (await fitting(values, form, f, out, added(f))).length < added(f).length) continue;
      out[f.id] = idsOf(all);
      left = left.filter((x) => x !== f);
      more = true;
    }
  }
  return { data: out, wrong: left };
}
/** Услуги, от которых зависит свободное время. Соседних ответов здесь не видно, поэтому условие, которое на них смотрит, проверит отправка формы. */
export const sureRows = (values: Values, form: FormField[], f: FormField, ids: string[]): Promise<string[]> =>
  fitting(values, form, { ...f, where: sureOf(f.where) ?? undefined }, {}, ids.slice(0, MOST));

/** Список для поля формы. before: что в заявке уже записано. */
export async function outerRows(values: Values, form: FormField[], before: RowData, b: OuterPick): Promise<OuterRows> {
  const open = outerForm(form);
  const f = open.find((x) => x.id === b.field && isOpenLink(x));
  const s = f && (await shelfOf(values, f));
  if (!s) throw missing('Такого поля в форме нет');
  if (await leaky(values, f)) return { rows: [], more: false, why: tr('Этот список сейчас закрыт. Напишите или позвоните нам') };
  const { db } = values.s;
  const typed = Object.fromEntries(Object.entries(b.data).filter(([k]) => open.some((x) => x.id === k)));
  const { data } = await openLinks(values, form, before, typedSoFar(open, typed, before));
  const v = await withForm(values, form, data);
  const where = boundWhere(f, s.fields, (ref) => v.look(ref));
  const list = await afresh(db`select r.* from rows r where r.base_id = ${f.linkBaseId!} and r.deleted_at is null and ${whereSql(db, s.fields, where)} and ${searchSql(db, [...(s.title ? [s.title] : []), ...s.shown], b.q)} order by ${nearSql(db, s.fields, where) ?? db``} r.no limit ${PAGE + 1}`);
  const rows = await view(values, s, await freshRows(db, list.slice(0, PAGE).map(toRow)));
  const wait = rows.length ? undefined : waitsFor(f.where, 'data', open, data)[0];
  return { rows, more: list.length > PAGE, ...(wait ? { why: tr('Сначала заполните «{name}»: от этого зависит, что можно выбрать', { name: wait.name }) } : rows.length || b.q ? {} : { why: tr('Сейчас выбрать нечего. Позвоните или напишите нам') }) };
}
/** Названия строк, которые в форме уже стоят. */
export async function outerPicked(values: Values, form: FormField[], data: RowData): Promise<Record<string, OuterRow>> {
  const out: Record<string, OuterRow> = {};
  for (const f of outerForm(form)) {
    const ids = isOpenLink(f) ? idsOf(data[f.id]) : [];
    const s = ids.length ? await shelfOf(values, f) : null;
    if (!s) continue;
    const rows = (await values.s.db`select * from rows where id = any(${ids}::uuid[]) and base_id = ${f.linkBaseId!} and deleted_at is null`).map(toRow);
    for (const r of await view(values, s, await freshRows(values.s.db, rows))) out[r.id] = r;
  }
  return out;
}
