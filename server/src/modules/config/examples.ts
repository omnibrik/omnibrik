// Примеры строк: первые услуги с минутами, этапы, темы. Их приносит документ настройки вместе с базами, а человек поправит или удалит.
// Появляются от имени того, кто ставит, с его правами и только в базе, где строк ещё нет. Процессы они не запускают.
import { HIDDEN, type Change, type ExampleList, type Obj, type Warning } from '@crm/shared/config/doc';
import type { FieldDef, Json, RowData } from '@crm/shared/fields';
import { quoted, tr } from '@crm/shared/i18n';
import type { SessionUser } from '../../core/access.ts';
import { needBase } from '../../core/access.ts';
import { AppError, bad } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import { createRow, deleteRow, restoreRow, toRow } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { checkRefs, needWritable, openBase, titleField, type Sight } from '../bases/common.ts';
import { typed } from './def-map.ts';
import type { Names } from './names.ts';

type Warn = (kind: Warning['kind'], text: string, path?: string) => void;
const savepoint = <T>(tx: Db, fn: (sp: Db) => Promise<T>): Promise<T> => (tx as Db & { savepoint: (f: (sp: Db) => Promise<T>) => Promise<T> }).savepoint(fn);
/** Отдельной строкой в сравнении и в истории: что появилось вместе с базами. */
const change = (kind: Change['kind'], key: string, name: string, rows: string[]): Change => ({ part: 'bases', path: `bases.${key}.examples`, kind, title: tr('Примеры в базе «{name}»', { name }), lines: rows.length ? [rows.join(', ')] : [] });

/** Значения примера по полям базы. Связь пишут названием строки: ['Стрижка']. Такой строки нет: связь остаётся пустой. */
async function valuesOf(tx: Db, s: Sight, names: Names, row: Obj): Promise<RowData> {
  const out: RowData = {};
  const scope = `bases/${s.base.id}/fields`;
  for (const [key, value] of Object.entries(row)) {
    const id = names.byKey(scope, key)?.id;
    const f = s.base.fields.find((x) => x.id === id);
    if (!f) throw bad(tr('Примеры для базы «{name}»: поля «{key}» в ней нет', { name: s.base.name, key }));
    if (f.type === 'link') {
      const [to] = await tx<{ id: string; title_field: string | null }[]>`select id, title_field from bases where id = ${f.linkBaseId!}`;
      const by = to && titleField(to.title_field, (await tx<{ id: string; type: string }[]>`select id, type from fields where base_id = ${to.id} and archived_at is null order by position`) as unknown as FieldDef[]);
      const found = by ? await tx<{ id: string }[]>`select distinct on (x.name) x.id from (select id, no, data ->> ${by.id} as name from rows where base_id = ${to.id} and deleted_at is null) x where x.name = any(${[value].flat().map(String)}) order by x.name, x.no` : [];
      if (found.length) out[f.id] = found.map((x) => x.id);
      continue;
    }
    const v = typed(f, value as Json, 'system', (part, ref) => names.byKey(part, ref.slice(part.length + 1))?.id ?? null);
    if (v !== HIDDEN) out[f.id] = v;
  }
  return out;
}

export interface Added { list: ExampleList[]; ids: string[]; changes: Change[] }
/** make: false только рассказывает, что можно добавить. */
export async function addExamples(tx: Db, user: SessionUser, names: Names, examples: Record<string, Obj[]>, make: boolean, warn: Warn): Promise<Added> {
  const out: Added = { list: [], ids: [], changes: [] };
  for (const [key, rows] of Object.entries(examples)) {
    const known = names.byKey('bases', key);
    if (!known || known.archived || !rows.length) continue;
    if ((await tx`select 1 from rows where base_id = ${known.id} and deleted_at is null limit 1`).length) continue;
    const s = await openBase(tx, user, known.id, 'create').catch((e) => { if (e instanceof AppError && e.status === 403) return null; throw e; });
    if (!s) {
      warn('note', tr('Примеры в базе «{name}» не появятся: создавать в ней строки вам нельзя', { name: known.name }), `bases.${key}`);
      continue;
    }
    const by = titleField(s.base.titleField, s.fields);
    const title = names.key(`bases/${known.id}/fields`, by?.id ?? '');
    const called = (row: Obj, i: number) => String((title && row[title]) || tr('№ {no}', { no: i + 1 }));
    const done: string[] = [];
    for (const [i, row] of rows.entries()) {
      const data = await valuesOf(tx, s, names, row);
      if (make) {
        try {
          out.ids.push(await savepoint(tx, async (sp) => {
            needWritable(s, data);
            await checkRefs(sp, user, s.fields, data);
            return (await createRow(sp, s.base.id, data, { userId: user.id, silent: true, batch: true }, { ownerId: user.id, teamId: user.teamId })).id;
          }));
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
          warn('note', tr('Пример «{row}» в базе «{name}» не появится. {why}', { row: called(row, i), name: known.name, why: [e.message, ...Object.values(e.fields ?? {})].join('. ') }), `bases.${key}`);
          continue;
        }
      }
      done.push(called(row, i));
    }
    if (!done.length) continue;
    out.list.push({ base: `bases.${key}`, name: known.name, rows: done });
    if (!make) continue;
    out.changes.push(change('add', key, known.name, done));
    await emit(tx, 'push', { userIds: 'all', topic: `rows:${known.id}` });
  }
  return out;
}

export interface Undone { gone: string[]; back: string[]; changes: Change[] }
/**
 * Откат установки убирает её примеры, но только нетронутые: поправленный или уже нужный другим строкам и заявкам остаётся. Откат отката их возвращает.
 * leaving: базы, которые исчезнут следом, об их строках скажет само удаление.
 */
export async function undoExamples(tx: Db, user: SessionUser, names: Names, o: { drop: string[]; back: string[] }, leaving: string[], warn: Warn): Promise<Undone> {
  const out: Undone = { gone: [], back: [], changes: [] };
  const list = o.drop.length ? await tx`select r.*, b.name as base, b.title_field from rows r join bases b on b.id = r.base_id and b.archived_at is null where r.id = any(${o.drop}::uuid[]) and r.deleted_at is null order by r.no` : [];
  for (const [baseId, rows] of Map.groupBy(list, (r) => r.base_id as string)) {
    const key = names.key('bases', baseId)!;
    const by = titleField(rows[0].title_field, (await tx<{ id: string; type: string }[]>`select id, type from fields where base_id = ${baseId} and archived_at is null order by position`) as unknown as FieldDef[]);
    const called = (r: (typeof rows)[number]) => String((by && r.data[by.id]) || tr('№ {no}', { no: r.no }));
    // Заявка или строка, которая не из этих же примеров, уже опирается на пример: без него в ней осталась бы пустая ссылка.
    const busy = new Set((await tx<{ id: string }[]>`select x.id from unnest(${rows.map((r) => r.id)}::uuid[]) x(id)
      where exists (select 1 from request_rows q where q.row_id = x.id) or exists (select 1 from operations p where p.partner_row_id = x.id)
        or exists (select 1 from fields f join rows r on r.base_id = f.base_id where f.type = 'link' and f.archived_at is null and f.config ->> 'linkBaseId' = ${baseId} and r.deleted_at is null
          and not r.id = any(${o.drop}::uuid[]) and r.data @> jsonb_build_object(f.id, jsonb_build_array(x.id)))`).map((x) => x.id));
    const may = (r: (typeof rows)[number]) => { try { needBase(user, baseId, 'remove', toRow(r)); return true; } catch { return false; } };
    const [drop, stay] = [rows.filter((r) => r.version === 1 && !busy.has(r.id) && may(r)), rows.filter((r) => r.version !== 1 || busy.has(r.id) || !may(r))];
    for (const r of drop) await deleteRow(tx, r.id, { userId: user.id, silent: true, batch: true });
    if (drop.length) {
      out.gone.push(...drop.map((r) => r.id as string));
      out.changes.push(change('remove', key, rows[0].base, drop.map(called)));
      await emit(tx, 'push', { userIds: 'all', topic: `rows:${baseId}` });
    }
    if (stay.length && !leaving.includes(key)) warn('note', tr('В базе «{name}» останутся примеры, которые уже поправили или используют: {list}', { name: rows[0].base, list: stay.map((r) => quoted(called(r))).join(', ') }), `bases.${key}`);
  }
  const lost = o.back.length ? await tx<{ id: string; base_id: string; base: string }[]>`select r.id, r.base_id, b.name as base from rows r join bases b on b.id = r.base_id and b.archived_at is null where r.id = any(${o.back}::uuid[]) and r.deleted_at is not null order by r.no` : [];
  for (const [baseId, rows] of Map.groupBy(lost, (r) => r.base_id)) {
    const titles: string[] = [];
    for (const r of rows) {
      try {
        const row = await savepoint(tx, (sp) => restoreRow(sp, r.id, { userId: user.id, silent: true, batch: true }));
        const by = titleField(null, (await tx<{ id: string; type: string }[]>`select f.id, f.type from fields f join bases b on b.id = f.base_id where f.base_id = ${baseId} and f.archived_at is null order by f.id is distinct from b.title_field, f.position`) as unknown as FieldDef[]);
        titles.push(String((by && row.data[by.id]) || tr('№ {no}', { no: row.no })));
        out.back.push(r.id);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
      }
    }
    if (titles.length) out.changes.push(change('add', names.key('bases', baseId)!, rows[0].base, titles));
    await emit(tx, 'push', { userIds: 'all', topic: `rows:${baseId}` });
  }
  return out;
}
