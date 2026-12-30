// Раздел «Входящие» и вкладка «Клиент» в заявке.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { coverData } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import { oneLine } from '@crm/shared/mail';
import { textRefs } from '@crm/shared/process';
import { can, inboxScope } from '@crm/shared/rights';
import type { StartReply } from '@crm/shared/runtime';
import { phoneFrom } from '@crm/shared/phones';
import { emptyInbox, type DialogDetail, type InboxList, type InboxSettings, type ReplyTemplate, type RequestClient } from '@crm/shared/talk';
import { startBaseId } from '@crm/shared/tree';
import { read } from '../../core/read.ts';
import { loadUser, me, need, needInbox, type SessionUser } from '../../core/access.ts';
import { listChannels, loadInbox, mergeDialogs, queueMessage, replyContact, retryMessage } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { loadPhoneRule } from '../../core/phones.ts';
import { createRow, loadFields } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { attachFiles, checkRefs, countUnique, needWritable, openBase, openRow } from '../bases/common.ts';
import { mayUseFiles } from '../bases/files.ts';
import { published } from '../engine/defs.ts';
import { openStart } from '../engine/drafts.ts';
import { requestSight, seesSql } from '../engine/read.ts';
import { atomic } from '../engine/run.ts';
import { startRequest } from '../engine/start.ts';
import { addressCover } from '../guard/address.ts';
import { contactsOf, dialogForRequest, dialogForRow, dialogsSql, fillTemplate, firstFor, messagesOf, newRow, openDialog, PAGE, rowOf, seesMessage, similarRows, toCard, type DialogRow } from './dialogs.ts';
import { clientValues, teamCrowd } from './events.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const outgoing = z.object({
  text: z.string().max(100_000).default(''), files: z.array(uuid).max(20).default([]), contactId: uuid.nullish(), replyTo: uuid.nullish(), templateId: uuid.nullish(),
  /** Только для почты. Без темы ответ продолжит прежнюю. */
  subject: z.string().max(300).nullish(),
});
const values = z.record(z.string().max(60), z.json());
const rule = z.object({
  channels: z.array(z.string().max(40)).max(50).default([]), words: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  to: z.discriminatedUnion('kind', [z.object({ kind: z.literal('owner') }), z.object({ kind: z.literal('role'), roleId: uuid }), z.object({ kind: z.literal('team'), teamId: uuid })]),
});
const field = z.string().max(60).nullable().default(null);
const settingsBody = z.object({
  baseId: uuid.nullable(), phoneField: field, emailField: field, nickField: field,
  assign: z.object({ mode: z.enum(['manual', 'round', 'rules']), roleId: uuid.nullable().default(null), rules: z.array(rule).max(50).default([]) }),
});
const template = z.object({ name: z.string().trim().min(1, 'Напишите название').max(100), text: z.string().trim().min(1, 'Напишите текст').max(10_000) });

const changed = (tx: Db, id: string) => emit(tx, 'push', { userIds: 'all', topic: `inbox:${id}` });

export default async function inbox(app: FastifyInstance) {
  const { sql } = app;

  async function detail(db: Db, u: SessionUser, d: DialogRow): Promise<DialogDetail> {
    const contacts = await contactsOf(db, d.id);
    const cover = await addressCover(db);
    const row = await rowOf(db, u, d.row_id);
    const fresh = row ? null : await newRow(db, u, d, contacts);
    const requests = await db`select r.id, r.no, r.title, r.status from requests r where r.dialog_id = ${d.id} and ${(await seesSql(db, u)).where} order by r.created_at desc limit 50`;
    return {
      ...toCard(d, [...new Set(contacts.map((c) => c.channel))], cover), contacts: contacts.map((c) => ({ ...c, address: cover.address(c.channel, c.address), name: cover.name(c.name) })), ...(await messagesOf(db, d.id)), row, similar: row ? [] : await similarRows(db, u, contacts),
      requests: requests.map((r) => ({ id: r.id, no: r.no, title: r.title, status: r.status })), replyVia: await replyContact(db, d.id), newRow: fresh && { ...fresh, data: coverData(await loadFields(db, fresh.baseId), fresh.data) },
    };
  }
  /** Общая часть ответа клиенту: заготовка, проверка файлов, очередь. */
  async function send(tx: Db, u: SessionUser, d: DialogRow, b: z.infer<typeof outgoing>, requestId: string | null) {
    let { text } = b;
    if (b.templateId) {
      const [t] = await tx<{ text: string }[]>`select text from reply_templates where id = ${b.templateId} and archived_at is null`;
      if (!t) throw missing('Такой заготовки больше нет');
      text = await fillTemplate(tx, u, d, t.text);
    } else if (textRefs(text).length) throw bad('В тексте осталась незаполненная подстановка в фигурных скобках. Замените её словами');
    if (b.files.length && (await mayUseFiles(tx, u, b.files)) < new Set(b.files).size) throw bad('Один из файлов вам недоступен, загрузите его заново');
    const subject = oneLine(b.subject ?? '');
    return queueMessage(tx, { dialogId: d.id, contactId: b.contactId, text, files: b.files, replyTo: b.replyTo, userId: u.id, requestId, ...(subject ? { meta: { mail: { subject } } } : {}) });
  }

  // ——— Список и диалог ———

  app.get('/inbox', async (req): Promise<InboxList> => {
    const u = needInbox(req);
    const q = read(z.object({ tab: z.enum(['waiting', 'mine', 'all', 'closed']).default('all'), search: z.string().trim().max(200).default(''), offset: z.coerce.number().int().min(0).default(0) }), req.query);
    const { where } = dialogsSql(sql, u);
    const like = `%${q.search.replace(/[\\%_]/g, '\\$&')}%`;
    const cover = await addressCover(sql);
    // Адрес с точками ищется только целиком. Именем диалога может быть сам адрес, поэтому и такое имя тоже.
    const phone = phoneFrom(q.search, await loadPhoneRule(sql));
    const byAddress = cover.any ? sql`c.address in (${q.search.toLowerCase()}, ${phone || q.search})` : sql`c.address ilike ${like}`;
    const byName = cover.any ? sql`(d.name ilike ${like} and d.name !~ '^\\+?[0-9 ()-]{7,}$' and d.name !~ '^\\S+@\\S+$')` : sql`d.name ilike ${like}`;
    const list = await sql<(DialogRow & { channels: string[] })[]>`select d.*, array(select distinct c.channel from contacts c where c.dialog_id = d.id) as channels from dialogs d where ${where}
      ${q.tab === 'waiting' ? sql`and d.status = 'open' and d.waiting_since is not null` : q.tab === 'mine' ? sql`and d.assignee_id = ${u.id} and d.status = 'open'` : q.tab === 'closed' ? sql`and d.status = 'closed'` : sql`and d.status = 'open'`}
      ${q.search ? sql`and (${byName} or exists (select 1 from contacts c where c.dialog_id = d.id and (${byAddress} or c.name ilike ${like})) or exists (select 1 from client_messages m where m.dialog_id = d.id and (m.text ilike ${like} or m.meta -> 'mail' ->> 'subject' ilike ${like})))` : sql``}
      order by ${q.tab === 'waiting' ? sql`d.waiting_since` : sql`d.last_at desc`}, d.id limit ${PAGE + 1} offset ${q.offset}`;
    const [{ waiting }] = await sql<{ waiting: number }[]>`select count(*) as waiting from dialogs d where ${where} and d.status = 'open' and d.waiting_since is not null`;
    return { items: list.slice(0, PAGE).map((d) => toCard(d, d.channels, cover)), waiting, more: list.length > PAGE };
  });
  app.get('/inbox/channels', async (req) => {
    me(req);
    return listChannels();
  });
  app.get('/inbox/:id', async (req): Promise<DialogDetail> => {
    const u = needInbox(req);
    return detail(sql, u, await openDialog(sql, u, read(one, req.params).id));
  });
  app.get('/inbox/:id/messages', async (req) => {
    const u = needInbox(req);
    const d = await openDialog(sql, u, read(one, req.params).id);
    return messagesOf(sql, d.id, read(z.object({ before: uuid }), req.query));
  });

  // ——— Ответ ———

  app.post('/inbox/:id/messages', async (req) => {
    const u = needInbox(req);
    const b = read(outgoing, req.body);
    return atomic(sql, async (tx) => {
      const d = await openDialog(tx, u, read(one, req.params).id, true);
      const sent = await send(tx, u, d, b, null);
      // Кто ответил на ничей диалог, тот его и ведёт.
      if (!d.assignee_id) await tx`update dialogs set assignee_id = ${u.id}, assigned_at = now() where id = ${d.id}`;
      return sent;
    });
  });
  app.post('/inbox/messages/:id/retry', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const [m] = await tx<{ dialog_id: string; request_id: string | null }[]>`select dialog_id, request_id from client_messages where id = ${id}`;
      const sees = m && (await seesMessage(tx, u, m));
      if (!sees) throw missing('Такого сообщения нет');
      if (!sees.dialog && !sees.works) throw forbidden();
      await retryMessage(tx, id);
    });
    return { ok: true };
  });

  // ——— Кто ведёт ———

  app.post('/inbox/:id/take', async (req) => {
    const u = needInbox(req);
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const [d] = await tx`select d.assignee_id, x.name, ${dialogsSql(tx, u).where} as seen from dialogs d left join users x on x.id = d.assignee_id where d.id = ${id} for update of d`;
      if (d?.assignee_id === u.id) return;
      if (d?.assignee_id) throw conflict(d.seen ? tr('Диалог уже ведёт {name}', { name: d.name }) : 'Диалог уже взял другой сотрудник');
      if (!d?.seen) throw missing('Такого диалога нет');
      await tx`update dialogs set assignee_id = ${u.id}, assigned_at = now(), status = 'open' where id = ${id}`;
      await changed(tx, id);
    });
    return { ok: true };
  });
  /** Передать сотруднику, команде или вернуть в общие. */
  app.post('/inbox/:id/pass', async (req) => {
    const u = needInbox(req);
    const b = read(z.object({ userId: uuid.nullable().default(null), teamId: uuid.nullable().default(null) }), req.body);
    await atomic(sql, async (tx) => {
      const d = await openDialog(tx, u, read(one, req.params).id, true);
      if (b.userId) {
        const to = await loadUser(tx, b.userId);
        if (!to) throw bad('Этот сотрудник не работает', { userId: 'Выберите другого' });
        if (inboxScope(to.access) === 'none') throw bad(tr('{name} не работает с «Входящими»', { name: to.name }), { userId: 'Выберите того, у кого есть право на «Входящие»' });
      }
      const [team] = b.teamId ? await tx<{ name: string }[]>`select name from teams where id = ${b.teamId} and archived_at is null` : [];
      if (b.teamId && !team) throw bad('Такой команды нет', { teamId: 'Выберите команду' });
      await tx`update dialogs set assignee_id = ${b.userId}, team_id = ${b.teamId}, assigned_at = ${b.userId ? tx`now()` : null} where id = ${d.id}`;
      const name = (await addressCover(tx)).name(d.name);
      if (b.userId && b.userId !== u.id) await notify(tx, [b.userId], phrase('{who} передаёт вам диалог: {name}', { who: u.name, name }), `/inbox/${d.id}`, 'client');
      // Клиент ждёт, а команда о нём ещё не знает: ей диалог сам на глаза не попадётся.
      if (!b.userId && b.teamId && b.teamId !== d.team_id && d.waiting_since)
        await notify(tx, (await teamCrowd(tx, d.id, b.teamId)).filter((id) => id !== u.id), phrase('{who} передаёт команде «{team}» диалог: {name}', { who: u.name, team: team!.name, name }), `/inbox/${d.id}`, 'client');
      await changed(tx, d.id);
    });
    return { ok: true };
  });
  for (const [path, status] of [['close', 'closed'], ['reopen', 'open']] as const) {
    app.post(`/inbox/:id/${path}`, async (req) => {
      const u = needInbox(req);
      await atomic(sql, async (tx) => {
        const d = await openDialog(tx, u, read(one, req.params).id, true);
        await tx`update dialogs set status = ${status}, waiting_since = ${status === 'closed' ? null : d.waiting_since} where id = ${d.id}`;
        await changed(tx, d.id);
      });
      return { ok: true };
    });
  }

  // ——— Клиент и его адреса ———

  /** rowId: связать с этой строкой. Без него создаётся новая, data дополняет имя и адреса из диалога. */
  app.post('/inbox/:id/row', async (req) => {
    const u = needInbox(req);
    const b = read(z.object({ rowId: uuid.nullish(), data: values.default({}) }), req.body);
    return atomic(sql, async (tx) => {
      const d = await openDialog(tx, u, read(one, req.params).id, true);
      const { baseId } = await loadInbox(tx);
      if (!baseId) throw bad('База клиентов ещё не выбрана. Её выбирают в настройках «Входящих»');
      let { rowId } = b;
      if (rowId) {
        const s = await openRow(tx, u, rowId, 'view');
        if (s.row.baseId !== baseId) throw bad('Эта строка не из базы клиентов');
      } else {
        const s = await openBase(tx, u, baseId, 'create');
        const known = (await newRow(tx, u, d, await contactsOf(tx, d.id)))?.data ?? {};
        // Форма вернула телефон с точками: это тот же номер, который ей и показали.
        const shown = coverData(s.fields, known);
        const data = { ...known, ...Object.fromEntries(Object.entries(b.data).filter(([k, v]) => !(k in known) || v !== shown[k])) };
        needWritable(s, data);
        countUnique(u, s, data);
        await checkRefs(tx, u, s.fields, data);
        rowId = (await createRow(tx, baseId, data, { userId: u.id }, { ownerId: u.id, teamId: u.teamId })).id;
        await attachFiles(tx, s.fields, data);
      }
      await tx`update dialogs set row_id = ${rowId} where id = ${d.id}`;
      await changed(tx, d.id);
      return { rowId };
    });
  });
  app.delete('/inbox/:id/row', async (req) => {
    const u = needInbox(req);
    await atomic(sql, async (tx) => {
      const d = await openDialog(tx, u, read(one, req.params).id, true);
      await tx`update dialogs set row_id = null where id = ${d.id}`;
      await changed(tx, d.id);
    });
    return { ok: true };
  });
  /** Один человек писал с разных адресов: диалог dialogId вливается в этот. */
  app.post('/inbox/:id/merge', async (req) => {
    const u = needInbox(req);
    const { id } = read(one, req.params);
    const { dialogId } = read(z.object({ dialogId: uuid }), req.body);
    await atomic(sql, async (tx) => {
      const [into, from] = [await openDialog(tx, u, id), await openDialog(tx, u, dialogId)];
      await mergeDialogs(tx, from.id, into.id);
      await audit(tx, { userId: u.id, action: 'merge', entity: 'dialog', entityId: into.id, title: into.name, data: { from: from.name } });
    });
    return { ok: true };
  });
  /** Свели по ошибке: адрес вместе со своими сообщениями снова отдельный диалог. */
  app.post('/inbox/:id/split', async (req) => {
    const u = needInbox(req);
    const { contactId } = read(z.object({ contactId: uuid }), req.body);
    return atomic(sql, async (tx) => {
      const d = await openDialog(tx, u, read(one, req.params).id, true);
      const contacts = await contactsOf(tx, d.id);
      const c = contacts.find((x) => x.id === contactId);
      if (!c) throw missing('Такого адреса в диалоге нет');
      if (contacts.length < 2) throw bad('В диалоге один адрес, отделять нечего');
      const [n] = await tx<{ id: string }[]>`insert into dialogs (name, assignee_id, assigned_at, team_id, last_at, last_text, last_out)
        select ${c.name || c.address}, ${d.assignee_id}, now(), ${d.team_id}, coalesce(max(at), now()), coalesce((array_agg(left(text, 200) order by at desc))[1], ''), coalesce((array_agg(not incoming order by at desc))[1], false)
        from client_messages where contact_id = ${contactId} returning id`;
      await tx`update contacts set dialog_id = ${n.id}, apart = true where id = ${contactId}`;
      await tx`update client_messages set dialog_id = ${n.id}, request_id = null where contact_id = ${contactId}`;
      await audit(tx, { userId: u.id, action: 'split', entity: 'dialog', entityId: n.id, title: c.name || c.address });
      await changed(tx, d.id);
      return { id: n.id };
    });
  });

  // ——— Заявка из диалога ———

  app.post('/inbox/:id/requests', async (req): Promise<StartReply> => {
    const u = needInbox(req);
    const b = read(z.object({ processId: uuid, data: values.default({}), teamId: uuid.nullish() }), req.body);
    const d = await openDialog(sql, u, read(one, req.params).id);
    const live = await published(sql, b.processId);
    const rowId = live && d.row_id && startBaseId(live.def) && (await openRow(sql, u, d.row_id, 'view').catch(() => null))?.row.baseId === startBaseId(live.def) ? d.row_id : null;
    const p = await openStart(sql, u, b.processId, rowId);
    if (b.teamId && b.teamId !== u.teamId && !(await sql`select 1 from teams where id = ${b.teamId} and archived_at is null`).length) throw bad('Такой команды нет', { teamId: 'Выберите команду' });
    const run = await atomic(sql, async (tx) => {
      const [m] = await tx`select m.*, c.channel, c.account, c.address, c.name as contact_name from client_messages m join contacts c on c.id = m.contact_id where m.dialog_id = ${d.id} and m.incoming and m.kind = 'text' order by m.at desc limit 1`;
      const run = await startRequest(tx, p, {
        data: b.data, strict: true, doer: { user: u }, starterId: u.id, teamId: b.teamId ?? u.teamId ?? p.def.teams?.[0] ?? null, actorId: u.id, rowId, dialogId: d.id, client: m ? await clientValues(tx, m as never) : undefined,
        how: tr('Заявка создана из переписки с клиентом'),
      });
      // Всё, на что ещё не ответили, относится к новой заявке.
      await tx`update client_messages set request_id = ${run.id} where dialog_id = ${d.id} and request_id is null and incoming
        and at > coalesce((select max(at) from client_messages where dialog_id = ${d.id} and not incoming and request_id is distinct from ${run.id}), '-infinity')`;
      await changed(tx, d.id);
      return run;
    });
    const [task] = await sql<{ id: string }[]>`select id from tasks where request_id = ${run.id} and status = 'open' and assignee_id = ${u.id} order by created_at limit 1`;
    return { requestId: run.id, no: run.no, taskId: task?.id ?? null };
  });

  /** Кто видит заявку, видит и переписку о ней. Остальную переписку клиента открывает только право на «Входящие». */
  async function clientOf(db: Db, u: SessionUser, id: string) {
    const sight = await requestSight(db, u, id);
    if (!sight) throw missing('Такой заявки нет или она вам недоступна');
    const [r] = await db<{ dialog_id: string | null; row_id: string | null }[]>`select dialog_id, row_id from requests where id = ${id}`;
    const [d] = r.dialog_id
      ? await db<(DialogRow & { seen: boolean })[]>`select d.*, ${dialogsSql(db, u).where} as seen from dialogs d where d.id = ${r.dialog_id}`
      : r.row_id ? await db<(DialogRow & { seen: boolean })[]>`select d.*, ${dialogsSql(db, u).where} as seen from dialogs d where d.row_id = ${r.row_id} order by last_at desc limit 1` : [];
    // Кто пишет клиенту из заявки, решает правило компании.
    return { writes: sight.works || (await choiceOf(db, 'clientWrite')) === 'sees', r, d: d ?? null };
  }
  app.get('/inbox/request/:id', async (req): Promise<RequestClient> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { writes, r, d } = await clientOf(sql, u, id);
    const cover = await addressCover(sql);
    const first = d ? [] : (await firstFor(sql, r.row_id, u)).map(({ channel, address }) => ({ channel, address: cover.address(channel, address) }));
    if (!d) return { available: first.length > 0, dialogId: null, name: '', contacts: [], messages: [], first, replyVia: null, canWrite: writes };
    const { messages } = await messagesOf(sql, d.id, d.seen ? {} : { requestId: id });
    const contacts = await contactsOf(sql, d.id);
    // Телефон и почта могут быть скрыты от того, кто видит только заявку: ему хватает имени и канала.
    if (!d.seen) return { available: true, dialogId: null, name: cover.name(contacts.find((c) => c.name)?.name ?? ''), contacts: contacts.map((c) => ({ ...c, address: '' })), messages, first, replyVia: await replyContact(sql, d.id, id), canWrite: writes };
    return { available: true, dialogId: d.id, name: cover.name(d.name), contacts: contacts.map((c) => ({ ...c, address: cover.address(c.channel, c.address), name: cover.name(c.name) })), messages, first, replyVia: await replyContact(sql, d.id, id), canWrite: true };
  });
  app.post('/inbox/request/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(outgoing.extend({ first: z.object({ channel: z.string().max(40), address: z.string().max(500) }).optional() }), req.body);
    return atomic(sql, async (tx) => {
      const { writes, r, d } = await clientOf(tx, u, id);
      if (!writes && !d?.seen) throw forbidden('Писать клиенту могут те, кто работает с заявкой');
      const cover = await addressCover(tx);
      const first = b.first && !d ? (await firstFor(tx, r.row_id, u)).find((x) => x.channel === b.first!.channel && [x.address, cover.address(x.channel, x.address)].includes(b.first!.address)) : undefined;
      if (!d && b.first && !first) throw bad('Этого адреса нет в строке клиента');
      const dialogId = await dialogForRequest(tx, id, { dialogId: r.dialog_id ?? null, rowId: r.row_id, first: first ?? b.first, userId: inboxScope(u.access) === 'none' ? null : u.id });
      if (!dialogId) throw bad('Писать некуда: клиент ещё не писал, а в его строке нет адреса, на который можно написать первым');
      const [fresh] = await tx<DialogRow[]>`select * from dialogs where id = ${dialogId} for update`;
      return send(tx, u, fresh, b, id);
    });
  });

  // ——— Написать из карточки строки ———

  /** Какими каналами можно написать клиенту этой строки. Самого адреса в ответе нет: он может быть скрыт. */
  app.get('/rows/:id/contact', async (req): Promise<{ channels: { id: string; name: string; icon: string }[]; dialogId: string | null }> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const s = await openRow(sql, u, id, 'view');
    if (inboxScope(u.access) === 'none') return { channels: [], dialogId: null };
    const [d] = await sql<{ id: string }[]>`select d.id from dialogs d where d.row_id = ${s.row.id} and ${dialogsSql(sql, u).where} order by d.last_at desc limit 1`;
    const first = d ? [] : await firstFor(sql, s.row.id, u);
    return { channels: listChannels().filter((c) => first.some((x) => x.channel === c.id)).map((c) => ({ id: c.id, name: c.name, icon: c.icon })), dialogId: d?.id ?? null };
  });
  app.post('/rows/:id/contact', async (req) => {
    const u = needInbox(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ channel: z.string().max(40), text: z.string().trim().min(1, 'Напишите сообщение').max(100_000) }), req.body);
    return atomic(sql, async (tx) => {
      const s = await openRow(tx, u, id, 'view');
      const first = (await firstFor(tx, s.row.id, u)).find((x) => x.channel === b.channel);
      if (!first) throw bad('Написать этим каналом не получится: в строке нет подходящего адреса');
      const dialogId = await dialogForRow(tx, s.row.id, { first, userId: u.id });
      if (!dialogId) throw bad('Писать некуда: в строке клиента нет адреса, на который можно написать первым');
      const d = await openDialog(tx, u, dialogId, true);
      await send(tx, u, d, { ...outgoing.parse({ text: b.text }) }, null);
      return { dialogId };
    });
  });

  // ——— Звонок ———

  /** Карточка звонка: её видит тот, кому звонят, и тот, кому открыт диалог. */
  app.get('/inbox/calls/:id', async (req) => {
    const u = me(req);
    const [m] = await sql`select m.id, m.dialog_id, m.call, m.incoming, c.id as contact_id, c.channel, c.address, d.name, d.row_id, ${dialogsSql(sql, u).where} as seen from client_messages m join contacts c on c.id = m.contact_id join dialogs d on d.id = m.dialog_id where m.id = ${read(one, req.params).id} and m.kind = 'call'`;
    if (!m || (!m.seen && !m.call.userIds.includes(u.id))) throw missing('Такого звонка нет');
    const row = await rowOf(sql, u, m.row_id);
    // Номер можно подделать, поэтому найденная по нему строка только подсказка, пока канал его не подтвердил.
    const similar = row ? [] : await similarRows(sql, u, [{ id: m.contact_id, channel: m.channel, address: m.address, name: '', sends: false }]);
    const cover = await addressCover(sql);
    return { id: m.id, dialogId: m.seen ? m.dialog_id : null, name: cover.name(m.name), address: cover.address(m.channel, m.address), incoming: m.incoming, call: m.call, row, similar };
  });

  // ——— Заготовки и настройки ———

  app.get('/inbox/replies', async (req): Promise<ReplyTemplate[]> => {
    me(req);
    return sql<ReplyTemplate[]>`select id, name, text from reply_templates where archived_at is null order by position, created_at`;
  });
  /** Текст заготовки с подставленными значениями: сотрудник поправит его перед отправкой. */
  app.post('/inbox/replies/:id/fill', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ dialogId: uuid.optional(), requestId: uuid.optional() }), req.body);
    const [t] = await sql<{ text: string }[]>`select text from reply_templates where id = ${id} and archived_at is null`;
    if (!t) throw missing('Такой заготовки больше нет');
    if (b.dialogId) return { text: await fillTemplate(sql, u, await openDialog(sql, u, b.dialogId), t.text) };
    if (!b.requestId) throw bad('Укажите диалог или заявку');
    const { r, d } = await clientOf(sql, u, b.requestId);
    return { text: await fillTemplate(sql, u, d ?? { name: '', row_id: r.row_id }, t.text) };
  });
  const checkText = async (db: Db, text: string) => {
    const { baseId } = await loadInbox(db);
    const known = baseId ? (await db<{ id: string }[]>`select id from fields where base_id = ${baseId} and archived_at is null`).map((f) => `client.${f.id}`) : [];
    const wrong = textRefs(text).find((r) => r !== 'name' && r !== 'me' && !known.includes(r));
    if (wrong) throw bad(tr('Подстановки «{name}» нет. Можно вставить имя клиента, имя сотрудника и поля базы клиентов', { name: wrong }), { text: 'Исправьте подстановку' });
  };
  app.post('/inbox/replies', async (req) => {
    const u = need(req, 'settings');
    const b = read(template, req.body);
    return sql.begin(async (tx) => {
      await checkText(tx, b.text);
      const [t] = await tx<{ id: string }[]>`insert into reply_templates (name, text, position) values (${b.name}, ${b.text}, (select coalesce(max(position), -1) + 1 from reply_templates)) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'reply', entityId: t.id, title: b.name });
      return { id: t.id };
    });
  });
  app.patch('/inbox/replies/:id', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const b = read(template.extend({ archived: z.boolean() }).partial(), req.body);
    await sql.begin(async (tx) => {
      const [t] = await tx`select * from reply_templates where id = ${id} for update`;
      if (!t) throw missing('Такой заготовки нет');
      if (b.text) await checkText(tx, b.text);
      await tx`update reply_templates set name = ${b.name ?? t.name}, text = ${b.text ?? t.text}, archived_at = ${b.archived === undefined ? t.archived_at : b.archived ? new Date() : null} where id = ${id}`;
      await audit(tx, { userId: u.id, action: b.archived ? 'archive' : 'change', entity: 'reply', entityId: id, title: b.name ?? t.name });
    });
    return { ok: true };
  });
  app.put('/inbox/replies/order', async (req) => {
    need(req, 'settings');
    const { ids } = read(z.object({ ids: z.array(uuid).max(1000) }), req.body);
    await sql.begin(async (tx) => {
      for (const [i, id] of ids.entries()) await tx`update reply_templates set position = ${i} where id = ${id}`;
    });
    return { ok: true };
  });

  app.get('/inbox/settings', async (req): Promise<InboxSettings> => {
    const u = me(req);
    const s = await loadInbox(sql);
    // Базу клиентов выбирает и конструктор процессов, остальное нужно только настройкам.
    if (can(u.access, 'settings')) return s;
    return { ...emptyInbox(), baseId: s.baseId, phoneField: s.phoneField, emailField: s.emailField, nickField: s.nickField };
  });
  app.put('/inbox/settings', async (req) => {
    const u = need(req, 'settings');
    const b = read(settingsBody, req.body);
    await sql.begin(async (tx) => {
      if (b.baseId) {
        const [base] = await tx`select id from bases where id = ${b.baseId} and archived_at is null`;
        if (!base) throw bad('Такой базы нет', { baseId: 'Выберите базу' });
        const fields = await tx<{ id: string; type: string }[]>`select id, type from fields where base_id = ${b.baseId} and archived_at is null`;
        for (const [key, types] of [['phoneField', ['phone', 'text']], ['emailField', ['email', 'text']], ['nickField', ['text']]] as const) {
          if (b[key] && !fields.some((f) => f.id === b[key] && (types as readonly string[]).includes(f.type))) throw bad('Одного из полей в этой базе нет или у него другой тип', { [key]: 'Выберите поле' });
        }
      } else if (b.phoneField || b.emailField || b.nickField) throw bad('Сначала выберите базу клиентов', { baseId: 'Выберите базу' });
      const roles = [b.assign.mode === 'round' ? b.assign.roleId : null, ...b.assign.rules.flatMap((r) => (r.to.kind === 'role' ? [r.to.roleId] : []))].filter((x): x is string => !!x);
      if (b.assign.mode === 'round' && !b.assign.roleId) throw bad('Выберите роль, между сотрудниками которой распределять диалоги', { roleId: 'Выберите роль' });
      if ((await tx`select 1 from roles where id = any(${roles}::uuid[])`).length < new Set(roles).size) throw bad('Одной из выбранных ролей больше нет');
      const teams = b.assign.rules.flatMap((r) => (r.to.kind === 'team' ? [r.to.teamId] : []));
      if ((await tx`select 1 from teams where id = any(${teams}::uuid[]) and archived_at is null`).length < new Set(teams).size) throw bad('Одной из выбранных команд больше нет');
      await tx`insert into settings (key, value) values ('inbox', ${tx.json(b as never)}) on conflict (key) do update set value = excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Входящие'), data: b });
      await emit(tx, 'push', { userIds: 'all', topic: 'inbox' });
    });
    return { ok: true };
  });
}
