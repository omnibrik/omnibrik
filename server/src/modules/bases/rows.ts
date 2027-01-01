// Строки: запросы, правка, массовые действия, история, корзина.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { inTotals } from '@crm/shared/choose';
import { coverValue, isComputed, isCovered, kindOf, ownerFieldOf, type Json, type RowData } from '@crm/shared/fields';
import { can, inScope, isAdmin } from '@crm/shared/rights';
import { formulaDeps } from '@crm/shared/formula';
import { tr } from '@crm/shared/i18n';
import { currencyOf } from '@crm/shared/money';
import { read } from '../../core/read.ts';
import { me, needBase, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { mergedInto, unmergeRows } from '../../core/merge.ts';
import { createRow, deleteRow, holdBase, holdBatch, loadBase, loadRow, restoreRow, tellOwners, toRow, updateRow, type Given, type RowRecord, type Source } from '../../core/rows.ts';
import { afresh, type Db } from '../../db.ts';
import { atomic, savepoint } from '../engine/run.ts';
import { loadRules } from '../health/rules.ts';
import { needFresh } from '../auth/session.ts';
import { logView, needSeen, needViews, revealValue, takeViews } from '../guard/views.ts';
import { lengthsFor } from './agenda.ts';
import { eraseRows } from './trash.ts';
import { attachFiles, auditPersonal, checkRefs, countUnique, filterSchema, labelsFor, needWritable, openBase, openRow, pick, present, rowGroups, rowsOrder, rowsWhere, sortSchema, titleField, titleOf, type Sight } from './common.ts';

const id = z.object({ id: z.guid() });
const values = z.record(z.string().max(60), z.json());
const who = z.object({ ownerId: z.guid().nullable().optional(), teamId: z.guid().nullable().optional() });
const why = z.object({ reason: z.string().trim().max(500).default('') });
/** Компания может требовать причину удаления. */
async function needReason(db: Db, reason: string): Promise<void> {
  if (!reason && (await choiceOf(db, 'rowReason'))) throw bad('Напишите, почему удаляете строку: так решила компания', { reason: 'Напишите причину' });
}
/** Кто смотрит историю строки, решает компания. Нет: чьё это право, словами. */
async function historyClosed(db: Db, u: SessionUser, s: Pick<Sight, 'grant'>, row: Pick<RowRecord, 'ownerId' | 'teamId'>): Promise<string | null> {
  const rule = await choiceOf(db, 'rowHistory');
  if (rule === 'edit') return inScope(u.access, s.grant.edit, row.ownerId, row.teamId) ? null : tr('Историю видят те, кто может менять эту строку');
  return rule === 'bases' && !can(u.access, 'bases') && !can(u.access, 'audit') ? tr('Историю видят те, кто управляет базами или смотрит журнал') : null;
}
const mayErase = async (db: Db, u: SessionUser): Promise<boolean> => {
  const rule = await choiceOf(db, 'rowErase');
  return rule !== 'nobody' && (isAdmin(u.access) || (rule === 'bases' && can(u.access, 'bases')));
};
export const lookSchema = z.object({ filter: filterSchema.nullish(), sort: sortSchema.default([]), search: z.string().max(200).default('') });

async function checkOwner(db: Db, o: z.infer<typeof who>): Promise<void> {
  if (o.ownerId && !(await db`select 1 from users where id = ${o.ownerId} and status = 'active'`).length) throw bad('Такого сотрудника нет', { '@owner': 'Выберите из списка' });
  if (o.teamId && !(await db`select 1 from teams where id = ${o.teamId} and archived_at is null`).length) throw bad('Такой команды нет', { '@team': 'Выберите из списка' });
}

/** Правка одной строки внутри транзакции. */
async function edit(tx: Db, u: SessionUser, rowId: string, patch: z.infer<typeof who> & { data: RowData; version?: number }, source: Source): Promise<RowRecord> {
  if (!source.held) await holdBase(tx, (await loadRow(tx, rowId)).baseId);
  const s = await openRow(tx, u, rowId, 'edit', true);
  needWritable(s, patch.data);
  const lead = ownerFieldOf(s.base.fields);
  if (lead && patch.ownerId !== undefined && patch.ownerId !== s.row.ownerId && !s.writable.has(lead.id)) throw forbidden(s.fields.includes(lead) ? tr('За строку отвечает тот, кто выбран в поле «{name}», а менять его вам нельзя', { name: lead.name }) : 'Ответственного за эту строку задаёт поле, которое вам закрыто');
  countUnique(u, s, patch.data);
  await checkRefs(tx, u, s.fields, patch.data, s.row.data);
  const row = await updateRow(tx, rowId, patch.data, source, { version: patch.version, ownerId: patch.ownerId, teamId: patch.teamId });
  await attachFiles(tx, s.fields, patch.data);
  return row;
}
/** Вернуть строку может тот, кто мог её удалить. Объединённая возвращается вместе со всем, что от неё переехало. */
async function restore(tx: Db, u: SessionUser, rowId: string, source: Source): Promise<RowRecord> {
  const [r] = await tx`select * from rows where id = ${rowId}`;
  if (!r) throw missing('Строки нет в корзине');
  needBase(u, r.base_id, 'remove', toRow(r));
  const base = await loadBase(tx, r.base_id);
  const into = await mergedInto(tx, rowId);
  if (!into) return restoreRow(tx, rowId, source);
  needBase(u, r.base_id, 'edit', into);
  needBase(u, r.base_id, 'remove', into);
  const row = await unmergeRows(tx, rowId, source);
  await audit(tx, { userId: u.id, action: 'unmerge', entity: 'row', entityId: into.id, title: tr('{name}, № {no}', { name: base.name, no: into.no }), data: { other: rowId, no: row.no } });
  return row;
}
/** Строка, которую объединили с другой: старая ссылка на неё ведёт к главной, если человек её видит. */
async function follow(db: Db, u: SessionUser, rowId: string): Promise<{ id: string; baseId: string; no: number } | null> {
  const into = await mergedInto(db, rowId);
  if (!into) return null;
  const seen = await openRow(db, u, into.id, 'view').catch(() => null);
  return seen ? { id: into.id, baseId: into.baseId, no: into.no } : follow(db, u, into.id);
}

export default async function rows(app: FastifyInstance) {
  const { sql } = app;

  app.post('/bases/:id/query', async (req) => {
    const u = me(req);
    const q = read(lookSchema.extend({ group: z.string().max(60).nullish(), limit: z.number().int().min(0).max(500).default(100), offset: z.number().int().min(0).default(0), /** Поле записи на время: вместе со строками придёт, сколько минут длится каждая. */ lengths: z.string().max(60).optional() }), req.body);
    const s = await openBase(sql, u, read(id, req.params).id, 'view');
    const where = rowsWhere(sql, u, s, q);
    const { sql: order } = await rowsOrder(sql, s.fields, q.sort, q.group ?? undefined, s.open);
    const count = async () => (await afresh(sql<{ total: number }[]>`select count(*) as total from rows r where ${where}`))[0].total;
    // Поиск и свой порядок всё равно проходят по всем подходящим строкам, поэтому их число берётся оттуда же. Иначе страницу сразу даёт указатель, и считать отдельно быстрее.
    const once = q.search.trim() !== '' || q.sort.length > 0 || !!q.group;
    const [ids, counted, groups] = await Promise.all([
      afresh(sql<{ id: string; total?: number }[]>`select r.id ${once ? sql`, count(*) over () as total` : sql``} from rows r where ${where} order by ${order} limit ${q.limit} offset ${q.offset}`),
      once ? null : count(),
      q.group ? rowGroups(sql, s.fields, q.group, where) : undefined,
    ]);
    const total = counted ?? ids[0]?.total ?? (await count());
    const seen = await takeViews(sql, u, s.base, s.grant, 'list', ids.map((r) => r.id));
    if (seen.limit && !seen.ids.size) throw new AppError(429, 'limit', seen.limit.text);
    const found = new Map((seen.ids.size ? await sql`select * from rows where id = any(${[...seen.ids]}::uuid[])` : []).map((r) => [r.id as string, toRow(r)]));
    const list = ids.flatMap((r) => (found.has(r.id) ? [present(found.get(r.id)!, s.fields)] : []));
    if (list.length) await auditPersonal(sql, u, s, 'base', s.base.id, s.base.name);
    return { rows: list, total, groups, labels: await labelsFor(sql, u, s.fields, list.map((r) => r.data)), ...(q.lengths ? { lengths: await lengthsFor(sql, s, q.lengths, [...found.values()]) } : {}), ...(seen.limit ? { limit: seen.limit } : {}) };
  });

  /** Суммы по числовым полям. Деньги складываются отдельно по каждой валюте. */
  app.post('/bases/:id/totals', async (req) => {
    const u = me(req);
    const q = read(lookSchema.extend({ fields: z.array(z.string().max(60)).min(1).max(20) }), req.body);
    const s = await openBase(sql, u, read(id, req.params).id, 'view');
    const where = rowsWhere(sql, u, s, q);
    const out: Record<string, { currency: string | null; sum: number }[]> = {};
    // Сумма номеров ничего не значит: что складывать, решает автор поля.
    for (const f of s.fields.filter((x) => q.fields.includes(x.id) && inTotals(x))) {
      const kind = kindOf(f);
      if (kind !== 'money' && kind !== 'number') continue;
      // Число, посчитанное из сумм в разных валютах, складывать нельзя: валюта в нём уже потеряна.
      if (kind === 'number' && isComputed(f) && s.base.fields.some((x) => x.currencyField && formulaDeps(f.expr ?? '', s.base.fields).has(x.id))) continue;
      const own = f.currencyField ? sql`r.data ->> ${f.currencyField}` : sql`null::text`;
      const list = await afresh(sql<{ code: string | null; sum: number }[]>`select ${own} as code, sum((r.data ->> ${f.id})::numeric) as sum from rows r where ${where} and jsonb_typeof(r.data -> ${f.id}) = 'number' group by 1 order by 1 nulls first`);
      // Пустая валюта строки означает валюту поля, поэтому складывается с ней.
      const sums = new Map<string | null, number>();
      for (const x of list) {
        const code = kind === 'money' ? (x.code ?? currencyOf(f)) : null;
        sums.set(code, (sums.get(code) ?? 0) + x.sum);
      }
      out[f.id] = [...sums].map(([currency, sum]) => ({ currency, sum }));
    }
    return out;
  });

  /** id всех подходящих строк: для «Выбрать все». */
  app.post('/bases/:id/ids', async (req) => {
    const u = me(req);
    const q = read(lookSchema, req.body);
    const s = await openBase(sql, u, read(id, req.params).id, 'view');
    const { sql: order } = await rowsOrder(sql, s.fields, q.sort, undefined, s.open);
    const list = await afresh(sql<{ id: string }[]>`select r.id from rows r where ${rowsWhere(sql, u, s, q)} order by ${order} limit 5000`);
    return { ids: list.map((r) => r.id) };
  });

  app.get('/bases/:id/lookup', async (req) => {
    const u = me(req);
    const q = read(z.object({ q: z.string().max(200).default('') }), req.query).q.trim();
    // Только видимые строки, даже если поле стоит в форме процесса: движок принимает ровно такой же выбор.
    const s = await openBase(sql, u, read(id, req.params).id, 'view');
    const f = titleField(s.base.titleField, s.fields);
    // Ищем только по названию: остальное человеку в списке не видно.
    const only = { ...s, fields: f ? [f] : [] };
    const list = await afresh(sql`select r.id, r.no, r.data from rows r where ${rowsWhere(sql, u, only, { search: q })} order by r.created_at desc, r.id limit 30`);
    const seen = await takeViews(sql, u, s.base, s.grant, 'list', list.map((r) => r.id));
    if (seen.limit && !seen.ids.size) throw new AppError(429, 'limit', seen.limit.text);
    return list.filter((r) => seen.ids.has(r.id)).map((r) => ({ id: r.id, title: titleOf(s, r as never) }));
  });

  app.post('/bases/:id/rows', async (req) => {
    const u = me(req);
    const { data } = read(z.object({ data: values }), req.body);
    return sql.begin(async (tx) => {
      const s = await openBase(tx, u, read(id, req.params).id, 'create');
      needWritable(s, data);
      countUnique(u, s, data);
      await checkRefs(tx, u, s.fields, data);
      const row = await createRow(tx, s.base.id, data, { userId: u.id }, { ownerId: u.id, teamId: u.teamId });
      await attachFiles(tx, s.fields, data);
      return { row: present(row, s.fields), labels: await labelsFor(tx, u, s.fields, [row.data]) };
    });
  });

  app.get('/rows/:id', async (req) => {
    const u = me(req);
    const rowId = read(id, req.params).id;
    const s = await openRow(sql, u, rowId, 'view').catch(async (e) => {
      const into = e instanceof AppError && e.status === 404 ? await follow(sql, u, rowId) : null;
      if (!into) throw e;
      throw new AppError(404, 'merged', tr('Эту строку объединили со строкой № {no}', { no: String(into.no) }), { row: into.id });
    });
    const title = titleOf(s, s.row);
    await needViews(sql, u, s.base, s.grant, 'card', [s.row.id]);
    await logView(sql, u.id, { kind: 'card', baseId: s.base.id, rowId: s.row.id });
    await auditPersonal(sql, u, s, 'row', s.row.id, title);
    return {
      baseId: s.base.id, title, row: present(s.row, s.fields), labels: await labelsFor(sql, u, s.fields, [s.row.data]),
      can: { edit: inScope(u.access, s.grant.edit, s.row.ownerId, s.row.teamId), remove: inScope(u.access, s.grant.remove, s.row.ownerId, s.row.teamId), reveal: inScope(u.access, s.grant.reveal ?? 'none', s.row.ownerId, s.row.teamId), history: !(await historyClosed(sql, u, s, s.row)) },
    };
  });

  /** Одно скрытое значение целиком: секрет или телефон, у которого видна только часть. copy: скопировать, не показывая. */
  app.post('/rows/:id/reveal', async (req, reply) => {
    const u = me(req);
    const b = read(z.object({ field: z.string().max(60), copy: z.boolean().default(false) }), req.body);
    const s = await openRow(sql, u, read(id, req.params).id, 'view');
    const f = s.fields.find((x) => x.id === b.field);
    if (!f || !isCovered(f)) throw missing('Такого скрытого поля нет');
    if (!inScope(u.access, s.grant.reveal ?? 'none', s.row.ownerId, s.row.teamId)) throw forbidden('Открывать скрытое в этой строке вам нельзя. Это право даёт администратор в настройках роли');
    if (f.type === 'secret') needFresh(req);
    reply.header('cache-control', 'no-store');
    return revealValue(sql, u, { field: f, value: s.row.data[f.id], title: tr('{name}, № {no}', { name: s.base.name, no: s.row.no }), base: { place: s.base, grant: s.grant }, rowId: s.row.id }, b.copy);
  });

  app.patch('/rows/:id', async (req) => {
    const u = me(req);
    const b = read(who.extend({ data: values.default({}), version: z.number().int() }), req.body);
    const rowId = read(id, req.params).id;
    const seen = await openRow(sql, u, rowId, 'view');
    await needSeen(sql, u, seen.base, seen.grant, rowId);
    return sql.begin(async (tx) => {
      await checkOwner(tx, b);
      const row = await edit(tx, u, rowId, b, { userId: u.id });
      const s = await openBase(tx, u, row.baseId, 'view');
      return { row: present(row, s.fields), labels: await labelsFor(tx, u, s.fields, [row.data]) };
    });
  });

  app.delete('/rows/:id', async (req) => {
    const u = me(req);
    const { reason } = read(why, req.body ?? {});
    await sql.begin(async (tx) => {
      const s = await openRow(tx, u, read(id, req.params).id, 'remove', true);
      await needReason(tx, reason);
      await deleteRow(tx, s.row.id, { userId: u.id, reason });
      await audit(tx, { userId: u.id, action: 'delete', entity: 'row', entityId: s.row.id, title: tr('{name}, № {no}', { name: s.base.name, no: s.row.no }) });
    });
    return { ok: true };
  });
  app.post('/rows/:id/restore', async (req) => {
    const u = me(req);
    await sql.begin((tx) => restore(tx, u, read(id, req.params).id, { userId: u.id }));
    return { ok: true };
  });

  /** Стереть из корзины, не дожидаясь срока. */
  app.post('/rows/:id/erase', { config: { fresh: true } }, async (req) => {
    const u = me(req);
    const rowId = read(id, req.params).id;
    await sql.begin(async (tx) => {
      if (!(await mayErase(tx, u))) throw ruleSays(u.access, 'rowErase', 'Стереть строку раньше срока нельзя: она лежит в корзине, пока не сотрётся сама');
      const [r] = await tx`select * from rows where id = ${rowId} and deleted_at is not null for update`;
      if (!r) throw missing('Строки нет в корзине');
      needBase(u, r.base_id, 'view', toRow(r));
      needBase(u, r.base_id, 'remove', toRow(r));
      const base = await loadBase(tx, r.base_id);
      const [busy] = await tx<{ no: number }[]>`select no from requests where status in ('active', 'error') and id in (select id from requests where row_id = ${rowId} union select request_id from request_rows where row_id = ${rowId}) limit 1`;
      if (busy) throw conflict(tr('По этой строке идёт заявка № {no}. Сначала закончите или отмените её', { no: busy.no }));
      if ((await tx`select 1 from operations where partner_row_id = ${rowId} limit 1`).length) throw conflict('На эту строку записаны деньги, поэтому стереть её нельзя');
      await eraseRows(tx, [rowId]);
      await audit(tx, { userId: u.id, action: 'erase', entity: 'row', entityId: rowId, title: tr('{name}, № {no}', { name: base.name, no: r.no }) });
      await emit(tx, 'push', { userIds: 'all', topic: `rows:${r.base_id}` });
    });
    return { ok: true };
  });

  /** Над выбранными строками. Строка, с которой не вышло, не мешает остальным. */
  app.post('/bases/:id/bulk', async (req) => {
    const u = me(req);
    const b = read(who.extend({ ids: z.array(z.guid()).min(1).max(5000), action: z.enum(['edit', 'delete', 'restore']), data: values.default({}), ...why.shape }), req.body);
    const baseId = read(id, req.params).id;
    const s = await openBase(sql, u, baseId, b.action === 'edit' ? 'edit' : 'remove');
    if (b.action === 'edit') {
      needWritable(s, b.data);
      await checkOwner(sql, b);
      if (!Object.keys(b.data).length && b.ownerId === undefined && b.teamId === undefined) throw bad('Выберите, что изменить');
    }
    if (b.action === 'delete') await needReason(sql, b.reason);
    const source: Source = { userId: u.id, batch: true, reason: b.reason };
    const failed: { id: string; no: number | null; message: string }[] = [];
    const given: Given[] = [];
    let done = 0;
    const ids = [...new Set(b.ids)];
    // Пачками, чтобы не держать замки надолго. Порядок общий: два массовых действия не ждут друг друга по кругу.
    ids.sort();
    for (let i = 0; i < ids.length; i += 100) {
      const [ready, wrong, told] = [done, failed.length, given.length];
      // Заявка могла держать эти же строки в другом порядке: тогда база отменяет одну из двух, и пачка идёт заново.
      await atomic(sql, async (tx) => {
        done = ready;
        failed.length = wrong;
        given.length = told;
        const batch: Source = { ...source, held: await holdBatch(tx, s.base.id), given };
        const nos = new Map((await tx<{ id: string; no: number }[]>`select id, no from rows where base_id = ${s.base.id} and id = any(${ids.slice(i, i + 100)}::uuid[])`).map((r) => [r.id, r.no]));
        for (const rowId of ids.slice(i, i + 100)) {
          try {
            if (!nos.has(rowId)) throw missing('Такой строки нет');
            await savepoint(tx, async (sp) => {
              if (b.action === 'edit') await edit(sp, u, rowId, { data: b.data, ownerId: b.ownerId, teamId: b.teamId }, batch);
              else if (b.action === 'restore') await restore(sp, u, rowId, source);
              else {
                await openRow(sp, u, rowId, 'remove', true);
                await deleteRow(sp, rowId, batch);
              }
            });
            done++;
          } catch (e) {
            if (!(e instanceof AppError)) throw e;
            failed.push({ id: rowId, no: nos.get(rowId) ?? null, message: tr(e.message) });
          }
        }
        await emit(tx, 'push', { userIds: 'all', topic: `rows:${s.base.id}` });
      });
    }
    await tellOwners(sql, s.base.id, given);
    if (done) await audit(sql, { userId: u.id, action: b.action === 'edit' ? 'change' : b.action, entity: 'base', entityId: s.base.id, title: s.base.name, data: { rows: done, fields: Object.keys(b.data) } });
    return { done, failed: failed.length, errors: failed.slice(0, 50) };
  });

  // ——— История ———

  app.get('/rows/:id/history', async (req) => {
    const u = me(req);
    const s = await openRow(sql, u, read(id, req.params).id, 'view');
    const closed = await historyClosed(sql, u, s, s.row);
    if (closed) throw ruleSays(u.access, 'rowHistory', closed);
    // История показывает те же значения, что и карточка, поэтому и предел у них один.
    await needViews(sql, u, s.base, s.grant, 'card', [s.row.id]);
    await logView(sql, u.id, { kind: 'card', baseId: s.base.id, rowId: s.row.id });
    const list = await sql`select h.id, h.at, h.user_id, h.event, h.changes, h.reason, h.from_row, h.from_no, q.id as request_id, q.no as request_no
      from row_history h left join requests q on q.id = h.request_id where h.row_id = ${s.row.id} order by h.id desc limit 300`;
    const known = new Set([...s.fields.map((f) => f.id), '@owner', '@team', '@merged']);
    // Идём от нынешних значений назад, чтобы у каждой старой суммы была валюта того времени. У записей объединённой строки своя цепочка значений.
    const origins = [...new Set(list.flatMap((h) => (h.from_row ? [h.from_row as string] : [])))];
    const states = new Map<string | null, RowData>([[null, s.row.data], ...(origins.length ? await sql<{ id: string; data: RowData }[]>`select id, data from rows where id = any(${origins}::uuid[])` : []).map((r): [string, RowData] => [r.id, r.data])]);
    const codes = list.map((h) => {
      const state = states.get(h.from_row) ?? {};
      const past = { ...state, ...Object.fromEntries(Object.entries(h.changes as Record<string, [Json, Json]>).map(([k, v]) => [k, v[0]])) };
      const out = Object.fromEntries(s.fields.filter((f) => kindOf(f) === 'money').map((f) => [f.id, [currencyOf(f, past), currencyOf(f, state)]]));
      states.set(h.from_row, past);
      return out;
    });
    const items = list.map((h, i) => ({
      id: h.id, at: h.at, userId: h.user_id, event: h.event as string, reason: h.reason as string | null, requestId: h.request_id, requestNo: h.request_no, fromNo: h.from_no as number | null,
      changes: Object.entries(h.changes as Record<string, [Json, Json]>).filter(([k]) => known.has(k)).map(([field, [from, to]]) => {
        const f = s.fields.find((x) => x.id === field);
        return { field, from: coverValue(f, from) ?? null, to: coverValue(f, to) ?? null, currency: codes[i][field] };
      }),
    }));
    const data = items.flatMap((h) => [Object.fromEntries(h.changes.map((c) => [c.field, c.from])), Object.fromEntries(h.changes.map((c) => [c.field, c.to]))]) as RowData[];
    // Правка только скрытых полей не показывается вовсе: сам факт тоже сведение.
    return { items: items.filter((h) => h.event !== 'change' || h.changes.length), labels: await labelsFor(sql, u, s.fields, data) };
  });

  // Комментарии теперь это обсуждение строки, их прежние маршруты в modules/talk/discuss.ts.

  // ——— Корзина ———

  app.get('/bases/:id/trash', async (req) => {
    const u = me(req);
    const s = await openBase(sql, u, read(id, req.params).id, 'view');
    needBase(u, s.base.id, 'remove');
    const { trash } = (await loadRules(sql)).keep;
    const list = await sql`select r.*, gone.user_id as deleted_by, gone.reason,
        (select x.no from row_merges m join rows x on x.id = m.into_id where m.row_id = r.id and m.undone_at is null) as merged_no
      from rows r left join lateral (select h.user_id, h.reason from row_history h where h.row_id = r.id and h.event = 'delete' order by h.id desc limit 1) gone on true where r.base_id = ${s.base.id} and r.deleted_at > now() - make_interval(days => ${trash}) order by r.deleted_at desc limit 1000`;
    const mine = list.filter((r) => inScope(u.access, s.grant.view, r.owner_id, r.team_id) && inScope(u.access, s.grant.remove, r.owner_id, r.team_id));
    const fields = can(u.access, 'bases') ? await sql`select id, name, type, archived_at from fields where base_id = ${s.base.id} and archived_at is not null order by archived_at desc` : [];
    return {
      days: trash, erase: await mayErase(sql, u),
      rows: mine.map((r) => ({ id: r.id, no: r.no, title: titleOf(s, { no: r.no, data: pick(r.data, s.fields) }), deletedAt: r.deleted_at, deletedBy: r.deleted_by as string | null, reason: r.reason as string | null, mergedNo: r.merged_no as number | null })),
      fields: fields.map((f) => ({ id: f.id, name: f.name, type: f.type, deletedAt: f.archived_at })),
    };
  });
}
