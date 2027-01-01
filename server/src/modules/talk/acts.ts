// Что сотрудник делает с сообщением после отправки: правит, удаляет у клиента, ставит отклик. И отметки «прочитано» и «печатает».
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { USUAL_REACTIONS, type ActKind, type MessageTemplate, type ReadyTemplate } from '@crm/shared/talk';
import { can, inboxScope } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { me, needInbox, type SessionUser } from '../../core/access.ts';
import { findAccount, opensTo, type Account } from '../../core/accounts.ts';
import { queueAct, queueRead, sendTyping } from '../../core/channel-acts.ts';
import { allChannels, getChannel, replyContact } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { tr } from '@crm/shared/i18n';
import { requestSight } from '../engine/read.ts';
import { atomic } from '../engine/run.ts';
import { dialogsSql, mayWith, openDialog, seesMessage } from './dialogs.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });

interface Found {
  id: string;
  dialog_id: string;
  request_id: string | null;
  step_id: string | null;
  status: string;
  name: string;
}
/** Сообщение, с которым этот сотрудник может сделать именно это. Кто заявку только видит, переписку не меняет. */
async function openMessage(tx: Db, u: SessionUser, id: string, kind: ActKind): Promise<Found> {
  const [m] = await tx`select m.*, c.channel, d.assignee_id, d.name from client_messages m join contacts c on c.id = m.contact_id join dialogs d on d.id = m.dialog_id where m.id = ${id} for update of m`;
  const sees = m && (await seesMessage(tx, u, m as never));
  if (!sees) throw missing('Такого сообщения нет');
  // Кто пишет клиенту из заявки, решает правило компании: свои сообщения он же и правит.
  if (!sees.dialog && !sees.works && (await choiceOf(tx, 'clientWrite')) !== 'sees') throw forbidden();
  if (!mayWith(u, m as never).includes(kind)) {
    if (m.removed_at) throw bad('Этого сообщения у клиента уже нет');
    throw bad(kind === 'react' ? 'Поставить отклик на это сообщение нельзя' : 'Изменить это сообщение у клиента нельзя: оно чужое, канал этого не умеет или прошло слишком много времени');
  }
  return m as unknown as Found;
}

export default async function acts(app: FastifyInstance) {
  const { sql } = app;

  app.patch('/inbox/messages/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { text } = read(z.object({ text: z.string().trim().min(1, 'Напишите текст').max(100_000) }), req.body);
    await atomic(sql, async (tx) => {
      const m = await openMessage(tx, u, id, 'edit');
      await queueAct(tx, { messageId: m.id, kind: 'edit', value: text, userId: u.id, robot: !!u.key });
    });
    return { ok: true };
  });
  /** Не ушло: отправка отменяется. Ушло: сообщение исчезает у клиента, а в переписке остаётся с отметкой. */
  app.delete('/inbox/messages/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const m = await openMessage(tx, u, id, 'remove');
      if (m.status === 'queued' || m.status === 'failed') {
        await tx`update client_messages set status = 'failed', error = ${tr('Отправку отменили')}, why = null, removed_at = now() where id = ${m.id}`;
        await tx`delete from sealed_messages where message_id = ${m.id}`;
        // Заявка, которая ждала судьбы сообщения, идёт в ветку «Не вышло».
        if (m.status === 'queued') await emit(tx, 'client_failed', { messageId: m.id });
        await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
      } else await queueAct(tx, { messageId: m.id, kind: 'remove', userId: u.id, robot: !!u.key });
      await audit(tx, { userId: u.id, action: 'delete', entity: 'dialog', entityId: m.dialog_id, title: m.name, data: { messageId: m.id } });
    });
    return { ok: true };
  });
  /** Пустой отклик снимает прежний. */
  app.put('/inbox/messages/:id/reaction', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const { emoji } = read(z.object({ emoji: z.string().max(40).nullable() }), req.body);
    await atomic(sql, async (tx) => {
      const m = await openMessage(tx, u, id, 'react');
      const [{ channel }] = await tx<{ channel: string }[]>`select c.channel from client_messages m join contacts c on c.id = m.contact_id where m.id = ${m.id}`;
      if (emoji && !(getChannel(channel)?.reactions ?? USUAL_REACTIONS).includes(emoji)) throw bad('Такой отклик этот канал не принимает');
      await queueAct(tx, { messageId: m.id, kind: 'react', value: emoji ?? '', userId: u.id, robot: !!u.key });
    });
    return { ok: true };
  });

  /** by: open, диалог просто открыли, и решает правило подключения; hand, нажали «Отметить прочитанным». marked: хоть один канал об этом узнает. */
  app.post('/inbox/:id/read', async (req) => {
    const u = needInbox(req);
    const { by } = read(z.object({ by: z.enum(['open', 'hand']).default('hand') }), req.body ?? {});
    return atomic(sql, async (tx) => {
      const d = await openDialog(tx, u, read(one, req.params).id);
      // Руководитель заглянул в чужой диалог, программа прочитала переписку: клиент ещё не дождался того, кто ему ответит.
      if (by === 'open' && (u.key || (d.assignee_id && d.assignee_id !== u.id))) return { marked: false };
      let marked = false;
      for (const c of await tx<{ id: string; channel: string; account: string }[]>`select id, channel, account from contacts where dialog_id = ${d.id}`) {
        const a = await findAccount(tx, c.channel, c.account);
        if (a?.archived_at || (by === 'open' && a?.reads !== 'open') || (u.key && getChannel(c.channel)?.oneByOne && !a?.robots)) continue;
        marked = (await queueRead(tx, c.id, u.id)) || marked;
      }
      return { marked };
    });
  });
  app.post('/inbox/:id/typing', async (req) => {
    const u = needInbox(req);
    const { contactId } = read(z.object({ contactId: uuid.nullish() }), req.body ?? {});
    const d = await openDialog(sql, u, read(one, req.params).id);
    const id = contactId ?? (await replyContact(sql, d.id));
    const [c] = id && !u.key ? await sql<{ id: string; channel: string; account: string; address: string }[]>`select id, channel, account, address from contacts where id = ${id} and dialog_id = ${d.id}` : [];
    if (c) sendTyping(sql, c, u.id);
    return { ok: true };
  });

  /** Одобренные шаблоны: для адреса, который уже есть в переписке (contactId), или для подключения, с которого пишут первыми (channel, account). */
  app.get('/inbox/templates', async (req): Promise<MessageTemplate[]> => {
    const u = me(req);
    const q = read(z.object({ contactId: uuid.optional(), requestId: uuid.optional(), channel: z.string().max(200).default(''), account: z.string().max(200).default('') }), req.query);
    let { channel, account } = q;
    if (q.contactId) {
      const [c] = await sql<{ channel: string; account: string; dialog_id: string; seen: boolean }[]>`select c.channel, c.account, c.dialog_id, ${dialogsSql(sql, u).where} as seen from contacts c join dialogs d on d.id = c.dialog_id where c.id = ${q.contactId}`;
      const mine = c && !c.seen && q.requestId ? (await sql`select 1 from requests where id = ${q.requestId} and dialog_id = ${c.dialog_id}`).length > 0 && !!(await requestSight(sql, u, q.requestId)) : !!c?.seen;
      if (!c || !mine) throw missing('Такого адреса в диалоге нет');
      ({ channel, account } = c);
    } else {
      const a = await findAccount(sql, channel, account);
      if (!a || a.archived_at || !opensTo(a, u.access)) throw missing('Такого подключения больше нет');
    }
    return (await getChannel(channel)?.templates?.(sql, account)) ?? [];
  });
  /** Все шаблоны сразу: из них выбирают в шаге процесса, где клиента ещё нет. */
  app.get('/inbox/templates/ready', async (req): Promise<ReadyTemplate[]> => {
    const u = me(req);
    const builds = can(u.access, 'processes') || u.access.roles.some((r) => r.admin || [...Object.values(r.kinds), ...Object.values(r.processes)].some((g) => g.edit));
    if (!builds && inboxScope(u.access) === 'none') throw forbidden();
    const out = new Map<string, ReadyTemplate>();
    for (const c of allChannels()) {
      if (!c.templates) continue;
      for (const a of await sql<Account[]>`select * from channel_accounts where channel = ${c.id} and archived_at is null order by created_at`) {
        if (opensTo(a, u.access)) for (const x of await c.templates(sql, a.account)) if (!out.has(`${c.id}:${x.id}`)) out.set(`${c.id}:${x.id}`, { ...x, channel: c.id, channelName: tr(c.name) });
      }
    }
    return [...out.values()];
  });
}
