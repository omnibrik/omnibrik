// Выданные строки глазами руководителя: у кого что на руках, добавить, забрать, передать.
import { z } from 'zod';
import { mark, phrase, tr } from '@crm/shared/i18n';
import type { IssueStep } from '@crm/shared/process';
import { isAdmin, leads } from '@crm/shared/rights';
import { locate } from '@crm/shared/tree';
import { bad, conflict, forbidden, missing } from '../../../core/errors.ts';
import { audit, emit, notify } from '../../../core/events.ts';
import { registerOperation, type OperationContext } from '../../../core/operations.ts';
import type { Db, Fragment } from '../../../db.ts';
import { loadDef } from '../../engine/defs.ts';
import { taken } from '../../engine/issue.ts';
import { findBase, findProcess, findTeam, findUser, nextOf, pageOutput, paging, ref, refSchema, time, whoIs } from '../names.ts';
import { findPerson } from './people.ts';
import { fromStrangers } from './strangers.ts';
import { keepPhrase } from '../../../core/lang.ts';

interface Issued {
  id: number;
  row_id: string;
  base_id: string;
  process_id: string;
  request_id: string;
  step_id: string;
  user_id: string;
  team_id: string | null;
  scope_key: string;
  status: 'active' | 'done' | 'returned';
  issued_at: Date;
  return_at: Date | null;
  /** Строка заявки. */
  no: number;
  version: number;
  request_team: string | null;
  request_no: number;
  title: string;
}
const cols = (db: Db) => db`i.*, x.no, r.version, r.team_id as request_team, r.no as request_no, r.title`;
/** Чужими выдачами распоряжаются руководитель команды заявки и администратор, как и в интерфейсе. Права берутся у владельца ключа: сам ключ уже проверен разрешением на процесс. */
const bossOf = (ctx: OperationContext, teamId: string | null) => isAdmin(ctx.caller.user.access) || leads(ctx.caller.user.access, teamId);
async function needBoss(ctx: OperationContext, id: number): Promise<Issued> {
  const [i] = await ctx.sql<Issued[]>`select ${cols(ctx.sql)} from issued_rows i join rows x on x.id = i.row_id join requests r on r.id = i.request_id where i.id = ${id} for update of i`;
  if (!i || !ctx.may('processes', i.process_id, 'read') || !bossOf(ctx, i.request_team)) throw missing(tr('Такой выданной строки нет, или она не открыта этому ключу'));
  ctx.need('processes', i.process_id);
  if (i.status !== 'active') throw conflict(i.status === 'done' ? tr('Строка № {no} уже отмечена готовой', { no: String(i.no) }) : tr('Строка № {no} уже вернулась в базу', { no: String(i.no) }));
  return i;
}
/** Те, кто смотрит заявку и свои задачи, увидят перемену сразу. */
async function show(ctx: OperationContext, requestId: string, userIds: string[]): Promise<void> {
  await emit(ctx.sql, 'push', { userIds: [...new Set(userIds)], topic: 'tasks' });
  await emit(ctx.sql, 'push', { userIds: 'all', topic: `request:${requestId}` });
}
const log = (ctx: OperationContext, i: { request_id: string; step_id: string }, text: string) =>
  ctx.sql`insert into request_log (request_id, step_id, user_id, kind, text, phrase) values (${i.request_id}, ${i.step_id}, ${ctx.user.id}, 'handover', ${text}, ${keepPhrase(ctx.sql, text)})`;
const idsInput = z.array(z.number().int().positive()).min(1).max(100).describe('id выдач из issued.list');

registerOperation({
  id: 'issued.list', title: mark('Кому что выдано'), about: mark('Строки, которые процессы выдали сотрудникам: у кого, из какой базы, по какой заявке, когда вернутся. Видны руководителю команды и администратору, остальным только свои.'), scope: 'processes', kind: 'read',
  words: mark('выданные строки на руках у кого клиенты лиды номера раздать распределение issued assigned rows'),
  input: z.object({ person: z.string().max(200).optional().describe('Сотрудник: имя, логин или id'), team: z.string().max(200).optional().describe('Команда заявки'), base: z.string().max(200).optional().describe('База: название или id'), process: z.string().max(200).optional().describe('Процесс: название или id'), state: z.enum(['active', 'done', 'returned']).default('active').describe('active: на руках, done: обработаны, returned: вернулись'), ...paging(200, 50) }),
  example: { person: 'Анна' },
  output: z.object({
    items: z.array(z.object({
      id: z.number().describe('id выдачи'), person: refSchema.nullable().describe('У кого'), base: refSchema.describe('База'), row: z.string().describe('id строки'), no: z.number().describe('Номер строки'), process: refSchema.describe('Процесс'),
      request: z.object({ id: z.string().describe('id заявки'), no: z.number().describe('Номер'), title: z.string().describe('Название') }).describe('Заявка'), issuedAt: time.describe('Когда выдана'), returnAt: time.nullable().describe('Когда вернётся сама'), state: z.string().describe('Состояние'),
    })).describe('Выдачи, свежее сверху'),
    ...pageOutput,
  }),
  run: async (q, ctx) => {
    const { sql } = ctx;
    const person = q.person ? await findPerson(ctx, q.person) : null;
    const team = q.team ? await findTeam(ctx, q.team) : null;
    const base = q.base ? await findBase(ctx, q.base) : null;
    const process = q.process ? await findProcess(ctx, q.process) : null;
    const { access } = ctx.caller.user;
    const open = (await sql<{ id: string }[]>`select id from processes`).filter((p) => ctx.may('processes', p.id, 'read')).map((p) => p.id);
    const where = sql`i.status = ${q.state} and i.process_id = any(${open}::uuid[]) and (${isAdmin(access)} or i.user_id = ${ctx.user.id} or r.team_id = any(${access.ledIds ?? []}::uuid[]))
      ${person ? sql`and i.user_id = ${person.id}` : sql``} ${team ? sql`and r.team_id = ${team.id}` : sql``} ${base ? sql`and i.base_id = ${base.base.id}` : sql``} ${process ? sql`and i.process_id = ${process.id}` : sql``}`;
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from issued_rows i join requests r on r.id = i.request_id where ${where}`;
    const list = await sql<(Issued & { base: string; process: string })[]>`select ${cols(sql)}, b.name as base, p.name as process from issued_rows i join rows x on x.id = i.row_id join requests r on r.id = i.request_id join bases b on b.id = i.base_id join processes p on p.id = i.process_id
      where ${where} order by i.id desc limit ${q.limit} offset ${q.offset}`;
    const names = await whoIs(ctx, list.map((i) => i.user_id));
    if (await fromStrangers(sql, { requests: list.map((i) => i.request_id) })) ctx.foreign();
    return {
      items: list.map((i) => ({
        id: Number(i.id), person: ref(names, i.user_id), base: { id: i.base_id, name: i.base }, row: i.row_id, no: Number(i.no), process: { id: i.process_id, name: i.process }, request: { id: i.request_id, no: Number(i.request_no), title: i.title },
        issuedAt: i.issued_at.toISOString(), returnAt: i.return_at?.toISOString() ?? null, state: i.status,
      })),
      total: n, next: nextOf(q.offset, list.length, n),
    };
  },
});

registerOperation({
  id: 'issued.give', title: mark('Выдать строки сотруднику'), about: mark('Добавляет строки базы к открытой заявке сотрудника, в которой он уже получает строки этой базы. Правило «не выдавать повторно» действует, отбор и дневной предел шага нет: строки выбирает руководитель. Если такой заявки нет, ответ подскажет, какой процесс запустить.'), scope: 'processes', kind: 'write',
  words: mark('раздать клиентов лиды номера назначить строки добавить на руки give assign rows leads'),
  input: z.object({ person: z.string().min(1).max(200).describe('Кому: имя, логин или id'), base: z.string().min(1).max(200).describe('База: название или id'), rows: z.array(z.union([z.guid(), z.number().int().positive()])).min(1).max(100).describe('Строки: номера или id'), process: z.string().max(200).optional().describe('Процесс, если сотрудник получает строки этой базы в нескольких') }),
  example: { person: 'Анна', base: 'Лиды', rows: [12, 15] },
  output: z.object({ issued: z.array(z.number()).describe('id новых выдач'), request: z.string().describe('id заявки'), person: refSchema.describe('Кому') }), trace: (out) => ({ request: out.request, user: out.person.id, issued: out.issued }), back: (out) => tr('Забрать обратно: write issued.return с issued: {list}', { list: JSON.stringify(out.issued) }),
  run: async (q, ctx) => {
    const { sql } = ctx;
    const to = await findUser(ctx, q.person);
    const { base } = await findBase(ctx, q.base);
    const process = q.process ? await findProcess(ctx, q.process) : null;
    // Правило повтора, срок возврата и ключ берутся у выдачи, которую сотрудник уже получил в этой заявке.
    const found = (await sql<Issued[]>`select distinct on (i.process_id, i.step_id) ${cols(sql)} from issued_rows i join rows x on x.id = i.row_id join requests r on r.id = i.request_id
      where i.user_id = ${to.id} and i.base_id = ${base.id} and r.status = 'active' ${process ? sql`and i.process_id = ${process.id}` : sql``} order by i.process_id, i.step_id, i.id desc`).filter((i) => ctx.may('processes', i.process_id, 'read') && bossOf(ctx, i.request_team));
    if (!found.length) {
      const list = (await sql<{ id: string; name: string }[]>`select p.id, p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published
        where p.archived_at is null and not p.is_block and jsonb_path_exists(v.def, '$.** ? (@.kind == "issue" && @.baseId == $b)', jsonb_build_object('b', ${base.id}::text)) order by p.name`).filter((p) => ctx.may('processes', p.id, 'read'));
      throw conflict(list.length ? tr('У сотрудника {name} нет вашей открытой заявки со строками этой базы. Строки выдают процессы: {list}. Пусть их запустит сам сотрудник, или запустите run requests.start, если получателя выбирает процесс', { name: to.name, list: list.map((p) => tr('«{name}»', { name: p.name })).join(', ') })
        : tr('Ни один процесс не выдаёт строки этой базы. Закрепить строки за сотрудником можно и без процесса: write rows.update с owner'));
    }
    if (found.length > 1) throw bad(tr('Сотрудник получает строки этой базы в нескольких процессах. Укажите process'));
    const from = found[0];
    ctx.need('processes', from.process_id);
    const step = locate((await loadDef(sql, from.process_id, from.version)).steps, from.step_id)?.step as IssueStep | undefined;
    if (step?.kind !== 'issue') throw conflict(tr('Процесс изменился: шага, который выдавал строки, больше нет'));
    const rows = await sql<{ id: string; no: number }[]>`select id, no from rows where base_id = ${base.id} and deleted_at is null and (id = any(${q.rows.filter((x) => typeof x === 'string')}::uuid[]) or no = any(${q.rows.filter((x) => typeof x === 'number')}::bigint[])) order by no for update`;
    if (rows.length < new Set(q.rows).size) throw missing(tr('Некоторых строк в базе «{name}» нет', { name: base.name }));
    // Строку, которую сам не видишь, не выдать.
    for (const r of rows) await ctx.call('GET', `/rows/${r.id}`);
    const busy = await sql<{ no: number }[]>`select r.no from rows r where r.id = any(${rows.map((r) => r.id)}::uuid[]) and ${taken(sql, sql`r.id` as unknown as Fragment, step, from.scope_key)} order by r.no`;
    if (busy.length) throw conflict(tr('Уже выданы, и правило процесса не даёт выдать их снова: {list}', { list: busy.map((r) => tr('№ {no}', { no: r.no })).join(', ') }));
    const returnAt = step.returnHours ? new Date(Date.now() + step.returnHours * 3_600_000) : null;
    const made = await sql<{ id: number }[]>`insert into issued_rows (row_id, base_id, process_id, request_id, step_id, user_id, team_id, scope_key, return_at)
      select x.id, ${base.id}, ${from.process_id}, ${from.request_id}, ${from.step_id}, ${to.id}, ${from.team_id}, ${from.scope_key}, ${returnAt} from unnest(${rows.map((r) => r.id)}::uuid[]) x(id) returning id`;
    await audit(sql, { userId: ctx.user.id, action: 'issue', entity: 'base', entityId: base.id, title: base.name, data: { requestId: from.request_id, rowIds: rows.map((r) => r.id), to: to.id } });
    await log(ctx, from, tr('{name}: руководитель добавил строки базы «{base}»: {list}', { name: to.name, base: base.name, list: rows.map((r) => tr('№ {no}', { no: r.no })).join(', ') }));
    if (to.id !== ctx.user.id) await notify(sql, [to.id], phrase('Руководитель добавил вам строки базы «{name}»: {n}', { name: base.name, n: rows.length }), `/requests/${from.request_id}`, 'rows');
    await show(ctx, from.request_id, [to.id, ctx.user.id]);
    return { issued: made.map((x) => Number(x.id)), request: from.request_id, person: { id: to.id, name: to.name } };
  },
});
registerOperation({
  id: 'issued.return', title: mark('Забрать выданные строки'), about: mark('Строки возвращаются в базу, их снова можно выдать. Введённое в них остаётся.'), scope: 'processes', kind: 'write', words: mark('отобрать вернуть лиды клиентов обратно take back'),
  input: z.object({ issued: idsInput }), example: { issued: [1] }, output: z.object({ returned: z.number().describe('Сколько вернулось') }), trace: (out, q) => ({ issued: q.issued, returned: out.returned }),
  run: async (q, ctx) => {
    const list = [];
    for (const id of new Set(q.issued)) {
      list.push(await needBoss(ctx, id));
      await ctx.whole('POST', `/issued/${id}/return`);
    }
    return { returned: list.length };
  },
});
registerOperation({
  id: 'issued.move', title: mark('Передать выданные строки'), about: mark('Отдаёт строки, которые уже на руках у одного сотрудника, другому: в той же заявке, со всем введённым. Задача остаётся у прежнего, её передаёт tasks.pass, и тогда строки переходят вместе с ней.'), scope: 'processes', kind: 'write', words: mark('переназначить лиды клиентов другому менеджеру передать hand over reassign'),
  input: z.object({ issued: idsInput, to: z.string().min(1).max(200).describe('Кому: имя, логин или id') }), example: { issued: [1], to: 'Анна' },
  output: z.object({ moved: z.number().describe('Сколько передано'), person: refSchema.describe('Кому') }), trace: (out, q) => ({ issued: q.issued, user: out.person.id }),
  run: async (q, ctx) => {
    const { sql } = ctx;
    const to = await findUser(ctx, q.to);
    const [who] = await sql<{ team_id: string | null; status: string }[]>`select team_id, status from users where id = ${to.id}`;
    if (who.status !== 'active') throw conflict(tr('{name} сейчас не работает в CRM', { name: to.name }));
    let moved = 0;
    for (const id of new Set(q.issued)) {
      const i = await needBoss(ctx, id);
      if (i.user_id === to.id) continue;
      const key = i.scope_key.replace(`user=${i.user_id}`, `user=${to.id}`);
      const [seen] = key === i.scope_key ? [] : await sql`select 1 from issued_rows where row_id = ${i.row_id} and scope_key = ${key} and status in ('active', 'done')`;
      if (seen) throw forbidden(tr('{name} уже работал со строкой № {no}, а процесс не выдаёт её одному человеку дважды', { name: to.name, no: String(i.no) }));
      await sql`update issued_rows set user_id = ${to.id}, team_id = ${who.team_id}, scope_key = ${key} where id = ${id}`;
      await log(ctx, i, tr('Строка № {no} передана: {name}', { no: i.no, name: to.name }));
      await show(ctx, i.request_id, [i.user_id, to.id, ctx.user.id]);
      if (to.id !== ctx.user.id) await notify(sql, [to.id], phrase('Вам передали строку № {no}: {title}', { no: String(i.no), title: i.title }), `/requests/${i.request_id}`, 'rows');
      moved++;
    }
    return { moved, person: { id: to.id, name: to.name } };
  },
});
