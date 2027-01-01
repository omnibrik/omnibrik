// Похожие строки: поиск, подсказка при добавлении и объединение. Человек узнаёт только о тех строках и полях, которые видит и так.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isComputed, isCovered, isEmpty, parseValue, type FieldDef, type Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { doubleFields, JOIN_TYPES, MATCH_TYPES, matchKey } from '@crm/shared/match';
import type { PhoneRule } from '@crm/shared/phones';
import { inScope } from '@crm/shared/rights';
import { me, needBase, type SessionUser } from '../../core/access.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { AppError, bad, conflict, forbidden } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { lockPair, mergeRows, movePlaces, type Take } from '../../core/merge.ts';
import { loadPhoneRule, phoneKeySql } from '../../core/phones.ts';
import { read } from '../../core/read.ts';
import { toRow, type RowRecord } from '../../core/rows.ts';
import { afresh, type Db } from '../../db.ts';
import { takeViews } from '../guard/views.ts';
import { attachFiles, auditPersonal, labelsFor, openBase, openRow, present, rowsWhere, titleOf, type Sight } from './common.ts';

coverRoutes([{ op: 'rows.doubles' }, 'POST /data/bases/:id/doubles', 'POST /data/bases/:id/similar'], [{ op: 'rows.merge' }, 'POST /rows/:id/merge', 'POST /data/bases/:id/merge']);

const id = z.object({ id: z.guid() });
const lookFor = z.object({
  fields: z.array(z.string().max(60)).min(1, 'Выберите, по каким полям искать').max(5, 'Не больше пяти полей'),
  match: z.enum(['any', 'all']).default('any'),
});
/** Больше похожих строк в одной группе рядом не показать. Это почти всегда заглушка вроде «нет телефона». */
const GROUP = 20;
/** Сколько групп разбирается за один раз, когда ищутся только точные совпадения. */
const SCAN = 2000;

/** По закрытому точками полю искать нельзя: само совпадение рассказало бы, что в двух строках стоит одно и то же. */
function searchable(s: Sight, wanted: string[]): FieldDef[] {
  return wanted.map((x) => {
    const f = s.fields.find((y) => y.id === x);
    if (!f) throw bad('Одного из полей больше нет, либо оно вам недоступно');
    if (!MATCH_TYPES.includes(f.type)) throw bad(tr('По полю «{name}» похожие строки не ищутся', { name: f.name }));
    if (isCovered(f) && !s.open) throw bad(tr('Значения поля «{name}» скрыты: искать по нему похожие строки может тот, кому открыто скрытое во всех строках', { name: f.name }));
    return f;
  });
}
const keySql = (db: Db, f: FieldDef, rule: PhoneRule | null) => (f.type === 'phone' ? phoneKeySql(db, db`r.data ->> ${f.id}`, rule) : db`match_key(${f.type}, r.data ->> ${f.id})`);

/** Группы похожих строк: id по порядку создания. any: хватает одного совпавшего поля, и тогда строки сходятся в группу через общую соседку. */
async function findGroups(db: Db, u: SessionUser, s: Sight, fields: FieldDef[], match: 'any' | 'all', rule: PhoneRule | null): Promise<string[][]> {
  const where = rowsWhere(db, u, s, {});
  // Ключ из одного знака это прочерк или «0», а не примета строки.
  const by = (list: FieldDef[]) => afresh(db<{ ids: string[] }[]>`select array_agg(r.id order by r.created_at, r.id) as ids from rows r where ${where}
    and ${list.map((f, i) => db`${i ? db` and ` : db``}length(${keySql(db, f, rule)}) > 1`)} group by ${list.map((f, i) => db`${i ? db`, ` : db``}${keySql(db, f, rule)}`)} having count(*) > 1 limit 20000`);
  if (match === 'all' || fields.length === 1) return (await by(fields)).map((g) => g.ids).sort((a, b) => (a[0] < b[0] ? 1 : -1));
  const parent = new Map<string, string>();
  const root = (x: string): string => {
    let at = x;
    while (parent.get(at) !== at) at = parent.get(at)!;
    for (let y = x; y !== at; ) [y] = [parent.get(y)!, parent.set(y, at)];
    return at;
  };
  for (const f of fields) {
    for (const { ids } of await by([f])) {
      for (const x of ids) if (!parent.has(x)) parent.set(x, x);
      for (const x of ids.slice(1)) {
        const [a, b] = [root(ids[0]), root(x)].sort();
        parent.set(b, a);
      }
    }
  }
  return [...Map.groupBy([...parent.keys()], root).values()].map((g) => g.sort()).sort((a, b) => (a[0] < b[0] ? 1 : -1));
}

/** Можно ли объединить без вопросов: в каждом видимом поле значения совпадают или заполнены только у одной строки. Закрытое точками сравнить нельзя, поэтому ответ «нет». */
function exact(s: Sight, rows: RowRecord[], rule: PhoneRule | null): boolean {
  return s.fields.every((f) => {
    if (isComputed(f) || JOIN_TYPES.includes(f.type)) return true;
    const filled = rows.map((r) => r.data[f.id]).filter((v) => !isEmpty(v));
    return filled.length < 2 || (!(isCovered(f) && !s.open) && new Set(filled.map((v) => matchKey(f.type, v, rule))).size === 1);
  });
}
const mayMerge = (u: SessionUser, s: Sight, r: RowRecord) => inScope(u.access, s.grant.edit, r.ownerId, r.teamId) && inScope(u.access, s.grant.remove, r.ownerId, r.teamId);
const loadRows = async (db: Db, ids: string[]) => new Map((ids.length ? await db`select * from rows where id = any(${ids}::uuid[]) and deleted_at is null` : []).map((r) => [r.id as string, toRow(r)]));

/** Права и значения одной пары. Поля, которые сотруднику не видны или закрыты для правки, он не выбирает: они сохраняются сами. */
export async function mergePair(tx: Db, u: SessionUser, mainId: string, otherId: string, o: { take?: Record<string, Take>; owner?: Take; versions?: Record<string, number> } = {}): Promise<{ row: RowRecord; merge: string; no: number; s: Sight }> {
  if (mainId === otherId) throw bad('Это одна и та же строка');
  const [main, other] = await lockPair(tx, mainId, otherId);
  if (main.deletedAt || other.deletedAt) throw conflict('Одну из этих строк уже объединили или удалили. Обновите страницу');
  const s = await openRow(tx, u, main.id, 'edit');
  for (const r of [main, other]) {
    needBase(u, r.baseId, 'view', r);
    needBase(u, r.baseId, 'edit', r);
    needBase(u, r.baseId, 'remove', r);
    if (o.versions?.[r.id] !== undefined && o.versions[r.id] !== r.version) throw conflict('Пока вы сравнивали, одну из строк изменили. Обновите страницу и повторите');
  }
  const closed = Object.keys(o.take ?? {}).filter((x) => !s.writable.has(x));
  if (closed.length) throw forbidden(tr('Это поле нельзя менять: {names}', { names: closed.map((x) => s.fields.find((f) => f.id === x)?.name ?? tr('неизвестное поле')).join(', ') }));
  if (s.base.key === 'staff') {
    const [login] = await tx`select 1 from users where row_id = ${other.id} or id::text = ${String(other.data.st_user ?? '')}`;
    if (login) throw bad(tr('У карточки № {no} есть вход в систему, поэтому главной должна быть она', { no: String(other.no) }));
  }
  const { row, merge } = await mergeRows(tx, main, other, o.take ?? {}, { userId: u.id }, o.owner === 'other' ? { ownerId: other.ownerId, teamId: other.teamId } : {});
  await attachFiles(tx, s.base.fields, row.data);
  await audit(tx, { userId: u.id, action: 'merge', entity: 'row', entityId: main.id, title: tr('{name}, № {no}', { name: s.base.name, no: main.no }), data: { other: other.id, no: other.no } });
  return { row, merge, no: other.no, s };
}

export default async function doubles(app: FastifyInstance) {
  const { sql } = app;

  /** exact: только группы, которые можно объединить без вопросов. */
  app.post('/data/bases/:id/doubles', async (req) => {
    const u = me(req);
    const q = read(lookFor.extend({ exact: z.boolean().default(false), limit: z.number().int().min(1).max(100).default(20), offset: z.number().int().min(0).default(0) }), req.body);
    const s = await openBase(sql, u, read(id, req.params).id, 'view');
    const rule = await loadPhoneRule(sql);
    const all = await findGroups(sql, u, s, searchable(s, q.fields), q.match, rule);
    let found = all;
    if (q.exact) {
      found = [];
      const part = all.slice(0, SCAN).filter((g) => g.length <= GROUP);
      for (let i = 0; i < part.length; i += 200) {
        const rows = await loadRows(sql, part.slice(i, i + 200).flat());
        for (const g of part.slice(i, i + 200)) {
          const list = g.flatMap((x) => rows.get(x) ?? []);
          if (list.length > 1 && list.every((r) => mayMerge(u, s, r)) && exact(s, list, rule)) found.push(g);
        }
      }
    }
    const page = found.slice(q.offset, q.offset + q.limit);
    const seen = await takeViews(sql, u, s.base, s.grant, 'list', page.flatMap((g) => g.slice(0, GROUP)));
    if (seen.limit && !seen.ids.size) throw new AppError(429, 'limit', seen.limit.text);
    const rows = await loadRows(sql, [...seen.ids]);
    const groups = page.flatMap((g) => {
      const list = g.flatMap((x) => rows.get(x) ?? []);
      return list.length > 1 ? [{ rows: list.map((r) => ({ ...present(r, s.fields), title: titleOf(s, r), can: mayMerge(u, s, r) })), more: Math.max(0, g.length - GROUP), exact: g.length <= GROUP && exact(s, list, rule) }] : [];
    });
    if (groups.length) await auditPersonal(sql, u, s, 'base', s.base.id, s.base.name);
    return { groups, total: found.length, labels: await labelsFor(sql, u, s.fields, groups.flatMap((g) => g.rows.map((r) => r.data))), ...(seen.limit ? { limit: seen.limit } : {}) };
  });

  /** «Похоже, такой клиент уже есть»: похожие строки по значениям, которые сейчас вводят. */
  app.post('/data/bases/:id/similar', async (req) => {
    const u = me(req);
    const q = read(z.object({ data: z.record(z.string().max(60), z.json()), except: z.guid().nullish() }), req.body);
    const base = read(id, req.params).id;
    const s = await openBase(sql, u, base, 'create');
    if (s.grant.view === 'none') return { rows: [] };
    const rule = await loadPhoneRule(sql);
    const typed = doubleFields(s.fields, s.base.doubles).flatMap((f) => {
      const v = parseValue({ ...f, mask: undefined }, q.data[f.id] as Json);
      const key = v.ok ? matchKey(f.type, v.value, rule) : null;
      return key && key.length > 2 ? [{ f, key }] : [];
    });
    if (!typed.length) return { rows: [] };
    const hit = (x: (typeof typed)[number]) => sql`${keySql(sql, x.f, rule)} = ${x.key}`;
    const list = await afresh(sql`select r.*, array_remove(array[${typed.map((x, i) => sql`${i ? sql`, ` : sql``}case when ${hit(x)} then ${x.f.id}::text end`)}], null) as by from rows r
      where ${rowsWhere(sql, u, s, {})} and (${typed.map((x, i) => sql`${i ? sql` or ` : sql``}${hit(x)}`)}) and r.id is distinct from ${q.except ?? null} order by r.created_at, r.id limit 5`) as unknown as (Record<string, unknown> & { by: string[] })[];
    const seen = await takeViews(sql, u, s.base, s.grant, 'list', list.map((r) => r.id as string));
    return { rows: list.filter((r) => seen.ids.has(r.id as string)).map((r) => ({ id: r.id, no: r.no, title: titleOf(s, r as never), by: r.by.map((x) => s.fields.find((f) => f.id === x)!.name) })) };
  });

  /** Главная строка и вторая. take: у каких полей взять значение второй или сложить оба; остальные решаются сами. */
  app.post('/rows/:id/merge', async (req) => {
    const u = me(req);
    const take = z.enum(['main', 'other', 'both']);
    const b = read(z.object({ other: z.guid(), take: z.record(z.string().max(60), take).default({}), owner: z.enum(['main', 'other']).default('main'), version: z.number().int().optional(), otherVersion: z.number().int().optional() }), req.body);
    const main = read(id, req.params).id;
    return sql.begin(async (tx) => {
      const versions = { ...(b.version === undefined ? {} : { [main]: b.version }), ...(b.otherVersion === undefined ? {} : { [b.other]: b.otherVersion }) };
      const { row, merge, no, s } = await mergePair(tx, u, main, b.other, { take: b.take, owner: b.owner, versions });
      await movePlaces(tx, [{ merge, from: b.other, to: main }]);
      return { row: present(row, s.fields), labels: await labelsFor(tx, u, s.fields, [row.data]), other: { id: b.other, no } };
    });
  });

  /** Много групп сразу. Группа, в которой за это время появилось расхождение, остаётся как есть. */
  app.post('/data/bases/:id/merge', async (req) => {
    const u = me(req);
    const b = read(z.object({ groups: z.array(z.array(z.guid()).min(2).max(GROUP)).min(1).max(100) }), req.body);
    const s = await openBase(sql, u, read(id, req.params).id, 'edit');
    const errors: { id: string; message: string }[] = [];
    const rule = await loadPhoneRule(sql);
    let done = 0;
    for (let i = 0; i < b.groups.length; i += 20) {
      await sql.begin(async (tx) => {
        const pairs: { merge: string; from: string; to: string }[] = [];
        for (const [main, ...others] of b.groups.slice(i, i + 20)) {
          try {
            await tx.savepoint(async (sp) => {
              const made: typeof pairs = [];
              const rows = await loadRows(sp, [main, ...others]);
              // Строка вне области видимости ничем не отличается от удалённой: иначе ответ рассказал бы, совпадают ли её значения.
              if (rows.size <= others.length || [...rows.values()].some((r) => !inScope(u.access, s.grant.view, r.ownerId, r.teamId))) throw conflict('Одну из этих строк уже объединили или удалили');
              if ([...rows.values()].some((r) => r.baseId !== s.base.id)) throw bad('Объединить можно только строки одной базы');
              if (!exact(s, [...rows.values()], rule)) throw conflict('Значения этих строк расходятся. Объедините их вручную');
              for (const other of others) made.push({ merge: (await mergePair(sp, u, main, other)).merge, from: other, to: main });
              pairs.push(...made);
            });
            done++;
          } catch (e) {
            if (!(e instanceof AppError)) throw e;
            errors.push({ id: main, message: tr(e.message) });
          }
        }
        await movePlaces(tx, pairs);
      });
    }
    return { done, failed: errors.length, errors };
  });
}
