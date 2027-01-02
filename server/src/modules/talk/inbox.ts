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
import { emptyInbox, type DialogDetail, type InboxFilters, type InboxList, type InboxSettings, type LinkedBase, type ReplyTemplate, type RequestClient, type RowContact, type Takers } from '@crm/shared/talk';
import { startBaseId } from '@crm/shared/tree';
import { read } from '../../core/read.ts';
import { loadUser, me, need, needInbox, type SessionUser } from '../../core/access.ts';
import { doorPeople, openAccounts } from '../../core/accounts.ts';
import { allChannels, listChannels, loadInbox, mergeDialogs, queueMessage, replyContact, retryMessage } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { movePlaces } from '../../core/merge.ts';
import { loadPhoneRule } from '../../core/phones.ts';
import { createRow, loadFields } from '../../core/rows.ts';
import type { Db, Fragment } from '../../db.ts';
import { attachFiles, checkRefs, countUnique, needWritable, openBase, openRow } from '../bases/common.ts';
import { mergePair } from '../bases/doubles.ts';
import { mayUseFiles } from '../bases/files.ts';
import { published } from '../engine/defs.ts';
import { openStart } from '../engine/drafts.ts';
import { requestSight, seesSql } from '../engine/read.ts';
import { atomic } from '../engine/run.ts';
import { startRequest } from '../engine/start.ts';
import { addressCover, HIDDEN_NAME, namesFor } from '../guard/address.ts';
import { contactsOf, dialogForRequest, dialogsSql, doorNames, fillTemplate, firstFor, messagesOf, newRow, openAddress, openDialog, PAGE, rowOf, seesMessage, similarRows, titleSql, titlesOf, toCard, waysOf, waysSql, type DialogRow } from './dialogs.ts';
import { clientValues, teamCrowd } from './events.ts';
import { addNote, linkedOf, notesOf, twinsOf } from './notes.ts';
import { channelsNow } from './ready.ts';
import { extrasOf, freshSql, markSeen, NOTHING, seenAll } from './unread.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const outgoing = z.object({
  text: z.string().max(100_000).default(''), files: z.array(uuid).max(20).default([]), contactId: uuid.nullish(), replyTo: uuid.nullish(), templateId: uuid.nullish(),
  /** Только для почты. Без темы ответ продолжит прежнюю. */
  subject: z.string().max(300).nullish(),
  /** Одобренный сервисом шаблон вместо текста: GET /inbox/templates. */
  template: z.object({ id: z.string().min(1).max(200), values: z.array(z.string().max(1000)).max(30).default([]) }).nullish(),
  /** Метка нажатия: с той же меткой второе сообщение не появится. */
  press: z.string().regex(/^[\w-]{8,64}$/).optional(),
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

/** Кусок сообщения вокруг найденного слова. */
function around(text: string, word: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(word.toLowerCase());
  const from = Math.max(0, at - 30);
  return `${from ? '…' : ''}${flat.slice(from, from + 140)}`;
}
const changed = (tx: Db, id: string) => emit(tx, 'push', { userIds: 'all', topic: `inbox:${id}` });

export default async function inbox(app: FastifyInstance) {
  const { sql } = app;

  async function detail(db: Db, u: SessionUser, d: DialogRow): Promise<DialogDetail> {
    const how = { robot: !!u.key };
    const contacts = await contactsOf(db, d.id, how);
    const cover = await addressCover(db, u);
    const row = await rowOf(db, u, d.row_id);
    const fresh = row ? null : await newRow(db, u, d, contacts);
    // Заявки клиента, а не только те, что начались из этой переписки.
    const requests = await db`select r.id, r.no, r.title, r.status from requests r where (r.dialog_id = ${d.id} or r.row_id = ${d.row_id}) and ${(await seesSql(db, u)).where} order by r.created_at desc limit 50`;
    const { newFrom, ...extra } = (await extrasOf(db, u, [d.id])).get(d.id) ?? NOTHING;
    const doors = [...new Map(contacts.filter((c) => c.several).map((c) => [`${c.channel} ${c.account}`, { channel: c.channel, name: c.account }])).values()];
    return {
      ...toCard(d, { channels: [...new Set(contacts.map((c) => c.channel))], ...(doors.length ? { doors } : {}) }, cover, (await titlesOf(db, u, [d.row_id])).get(d.row_id ?? '')), ...extra, newFrom, notes: await notesOf(db, d.id), twins: await twinsOf(db, u, d, cover), contacts: contacts.map(cover.contact), ...(await messagesOf(db, u, d.id)), row, similar: row ? [] : await similarRows(db, u, contacts),
      requests: requests.map((r) => ({ id: r.id, no: r.no, title: r.title, status: r.status })), replyVia: await replyContact(db, d.id, null, how), newRow: fresh && { ...fresh, data: coverData(await loadFields(db, fresh.baseId), fresh.data) },
    };
  }
  /** Общая часть ответа клиенту: заготовка, проверка файлов, очередь. */
  async function send(tx: Db, u: SessionUser, d: DialogRow, b: z.infer<typeof outgoing>, requestId: string | null) {
    let { text } = b;
    // Текст шаблона собирает сама очередь: другого текста вместе с ним сервис не примет.
    if (b.template) return queueMessage(tx, { dialogId: d.id, contactId: b.contactId, text: '', userId: u.id, robot: !!u.key, requestId, template: b.template, press: b.press });
    if (b.templateId) {
      const [t] = await tx<{ text: string }[]>`select text from reply_templates where id = ${b.templateId} and archived_at is null`;
      if (!t) throw missing('Такой заготовки больше нет');
      text = await fillTemplate(tx, u, d, t.text);
    } else if (textRefs(text).length) throw bad('В тексте осталась незаполненная подстановка в фигурных скобках. Замените её словами');
    if (b.files.length && (await mayUseFiles(tx, u, b.files)) < new Set(b.files).size) throw bad('Один из файлов вам недоступен, загрузите его заново');
    const subject = oneLine(b.subject ?? '');
    return queueMessage(tx, { dialogId: d.id, contactId: b.contactId, text, files: b.files, replyTo: b.replyTo, userId: u.id, robot: !!u.key, requestId, press: b.press, ...(subject ? { meta: { mail: { subject } } } : {}) });
  }

  // ——— Список и диалог ———

  app.get('/inbox', async (req): Promise<InboxList> => {
    const u = needInbox(req);
    const flag = z.enum(['0', '1']).default('0').transform((x) => x === '1');
    const q = read(z.object({
      tab: z.enum(['waiting', 'mine', 'all', 'closed', 'any']).default('all'), search: z.string().trim().max(200).default(''), offset: z.coerce.number().int().min(0).default(0),
      channel: z.string().max(200).optional(), account: z.string().max(200).optional(), assignee: z.union([z.literal('none'), uuid]).optional(), unread: flag, failed: flag,
    }), req.query);
    const { where } = dialogsSql(sql, u);
    const like = `%${q.search.replace(/[\\%_]/g, '\\$&')}%`;
    const cover = await addressCover(sql, u);
    const byCard = q.search ? await titleSql(sql, u, like) : null;
    // Адрес с точками ищется только целиком. Именем диалога может быть сам адрес, поэтому и такое имя тоже.
    const phone = phoneFrom(q.search, await loadPhoneRule(sql));
    const byAddress = cover.any ? sql`c.address in (${q.search.toLowerCase()}, ${phone || q.search}) or c.phone = ${phone || null}` : sql`c.address ilike ${like} or c.label ilike ${like} or c.phone ilike ${phone ? `%${phone}%` : like}`;
    const safe = (column: Fragment) => (cover.any ? sql`(${column} ilike ${like} and ${column} !~ ${HIDDEN_NAME})` : sql`${column} ilike ${like}`);
    const { join, fresh } = freshSql(sql, u);
    // «Без ответа»: сверху те, у кого срок ответа ближе. У почты срока нет, но и ей пора ответить за сутки. Кому обычный ответ уже не отправить, те внизу.
    const order = q.tab === 'waiting' ? sql`coalesce(w.until <= now(), false), coalesce(w.until, d.waiting_since + interval '1 day'), d.waiting_since` : sql`d.last_at desc`;
    const list = await sql<(DialogRow & { ways: { channel: string; account: string }[] })[]>`select d.*, ${waysSql(sql).column} from dialogs d ${join} ${q.tab === 'waiting' ? sql`left join lateral (select c.until from contacts c where c.dialog_id = d.id order by c.last_in_at desc nulls last limit 1) w on true` : sql``} where ${where}
      ${q.tab === 'waiting' ? sql`and d.status = 'open' and d.waiting_since is not null` : q.tab === 'mine' ? sql`and d.assignee_id = ${u.id} and d.status = 'open'` : q.tab === 'closed' ? sql`and d.status = 'closed'` : q.tab === 'any' ? sql`` : sql`and d.status = 'open'`}
      ${q.channel ? sql`and exists (select 1 from contacts c where c.dialog_id = d.id and c.channel = ${q.channel} ${q.account === undefined ? sql`` : sql`and c.account = ${q.account}`})` : sql``}
      ${q.assignee === 'none' ? sql`and d.assignee_id is null` : q.assignee ? sql`and d.assignee_id = ${q.assignee}` : sql``} ${q.unread ? sql`and ${fresh}` : sql``}
      ${q.failed ? sql`and exists (select 1 from client_messages m where m.dialog_id = d.id and m.status = 'failed' and m.removed_at is null)` : sql``}
      ${q.search ? sql`and (${safe(sql`d.name`)} ${byCard ? sql`or ${byCard.where}` : sql``} or exists (select 1 from contacts c where c.dialog_id = d.id and (${byAddress} or ${safe(sql`c.name`)} or ${safe(sql`c.label`)})) or exists (select 1 from client_messages m where m.dialog_id = d.id and (m.text ilike ${like} or m.meta -> 'mail' ->> 'subject' ilike ${like})))` : sql``}
      order by ${order}, d.id limit ${PAGE + 1} offset ${q.offset}`;
    const [{ waiting }] = await sql<{ waiting: number }[]>`select count(*) as waiting from dialogs d where ${where} and d.status = 'open' and d.waiting_since is not null`;
    const page = list.slice(0, PAGE);
    const extras = await extrasOf(sql, u, page.map((d) => d.id));
    const titles = await titlesOf(sql, u, page.map((d) => d.row_id));
    const names = await doorNames(sql);
    const asks = new Set((await Promise.all(allChannels().map((c) => c.asks?.(sql, page.map((d) => d.id)) ?? []))).flat());
    // Слово нашлось в самой переписке: показываем, где, и открываем диалог сразу на этом месте.
    const hits = q.search ? await sql<{ dialog_id: string; id: string; text: string }[]>`select distinct on (dialog_id) dialog_id, id, text from client_messages where dialog_id = any(${page.map((d) => d.id)}::uuid[]) and removed_at is null and text ilike ${like} order by dialog_id, at desc, id desc` : [];
    const hit = new Map(hits.map((h) => [h.dialog_id, { id: h.id, text: around(h.text, q.search) }]));
    return {
      waiting, more: list.length > PAGE,
      items: page.map((d) => {
        const { newFrom: _, ...extra } = extras.get(d.id) ?? NOTHING;
        return { ...toCard(d, waysOf(d.ways, names), cover, titles.get(d.row_id ?? '')), ...extra, ...(asks.has(d.id) ? { asks: true as const } : {}), ...(q.search ? { hit: hit.get(d.id) ?? null } : {}) };
      }),
    };
  });
  app.get('/inbox/filters', async (req): Promise<InboxFilters> => {
    const u = needInbox(req);
    const { where } = dialogsSql(sql, u);
    const used = await sql<{ channel: string; account: string }[]>`select distinct channel, account from contacts`;
    const names = await openAccounts(sql, u.access);
    const people = await sql<{ id: string }[]>`select distinct d.assignee_id as id from dialogs d where d.assignee_id is not null and ${where}`;
    return {
      people: people.map((x) => x.id),
      channels: listChannels().filter((c) => used.some((x) => x.channel === c.id)).map((c) => {
        const accounts = names.filter((n) => n.channel === c.id && used.some((x) => x.channel === c.id && x.account === n.account)).map(({ account, name }) => ({ account, name }));
        return { id: c.id, name: c.name, icon: c.icon, accounts: accounts.length > 1 ? accounts : [] };
      }),
    };
  });
  app.get('/inbox/channels', async (req) => {
    me(req);
    return channelsNow(sql);
  });
  app.get('/inbox/:id', async (req): Promise<DialogDetail> => {
    const u = needInbox(req);
    return detail(sql, u, await openDialog(sql, u, read(one, req.params).id));
  });
  app.get('/inbox/:id/messages', async (req) => {
    const u = needInbox(req);
    const d = await openDialog(sql, u, read(one, req.params).id);
    const q = read(z.object({ before: uuid.optional(), /** То, что было сразу после этого сообщения. */ after: uuid.optional(), /** Дойти до этого сообщения: давняя цитата, найденное слово. */ to: uuid.optional() }), req.query);
    if (!q.before && !q.to && !q.after) throw bad('Укажите, какие сообщения нужны: before, after или to');
    if (q.after && (q.before || q.to)) throw bad('Укажите что-то одно: after или before и to');
    return messagesOf(sql, u, d.id, q);
  });
  /** Кому этот диалог можно передать: у кого есть «Входящие». Остальных в списке нет, чтобы не узнавать об этом после нажатия. */
  app.get('/inbox/:id/takers', async (req): Promise<Takers> => {
    const u = needInbox(req);
    const d = await openDialog(sql, u, read(one, req.params).id);
    const list = await sql<{ id: string; admin: boolean }[]>`select u.id, bool_or(r.is_admin) as admin from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id left join grants g on g.role_id = r.id and g.object = 'inbox'
      where u.status = 'active' and (r.is_admin or coalesce(g.rights ->> 'scope', 'none') <> 'none') group by u.id`;
    const doors = await sql<{ channel: string; account: string }[]>`select distinct channel, account from contacts where dialog_id = ${d.id}`;
    const open = await Promise.all(doors.map((x) => doorPeople(sql, x.channel, x.account)));
    return { ids: list.map((x) => x.id), strangers: list.filter((x) => !x.admin && open.some((who) => who && !who.has(x.id))).map((x) => x.id) };
  });
  app.get('/inbox/:id/linked', async (req): Promise<LinkedBase[]> => {
    const u = needInbox(req);
    const d = await openDialog(sql, u, read(one, req.params).id);
    return d.row_id ? linkedOf(sql, u, d.row_id) : [];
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
      if (!u.key) await seenAll(tx, u.id, d.id);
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
      await retryMessage(tx, id, { robot: !!u.key });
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
  /** Передать сотруднику, команде или вернуть в общие. note: заметка тому, кто возьмёт, клиент её не увидит. */
  app.post('/inbox/:id/pass', async (req) => {
    const u = needInbox(req);
    const b = read(z.object({ userId: uuid.nullable().default(null), teamId: uuid.nullable().default(null), note: z.string().trim().max(2000, 'Заметка слишком длинная').default('') }), req.body);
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
      if (b.note) await addNote(tx, { dialogId: d.id, userId: u.id, toUserId: b.userId, toTeamId: b.teamId, text: b.note });
      /** Имя глазами того, кому придёт уведомление. */
      const named = async (ids: string[], tell: (to: string[], name: string) => Promise<void>) => { for (const [name, to] of await namesFor(tx, ids, d)) await tell(to, name); };
      const note = b.note.replace(/\s+/g, ' ').slice(0, 300);
      if (b.userId && b.userId !== u.id) {
        // Диалог мог быть уже прочитан раньше, а теперь отвечать на него этому человеку.
        await markSeen(tx, b.userId, d.id, null);
        await named([b.userId], (to, name) => notify(tx, to, note ? phrase('{who} передаёт вам диалог: {name}. «{note}»', { who: u.name, name, note }) : phrase('{who} передаёт вам диалог: {name}', { who: u.name, name }), `/inbox/${d.id}`, 'client'));
      }
      // Клиент ждёт, а команда о нём ещё не знает: ей диалог сам на глаза не попадётся.
      if (!b.userId && b.teamId && b.teamId !== d.team_id && d.waiting_since)
        await named((await teamCrowd(tx, d.id, b.teamId)).filter((id) => id !== u.id), (to, name) => notify(tx, to, phrase('{who} передаёт команде «{team}» диалог: {name}', { who: u.name, team: team!.name, name }), `/inbox/${d.id}`, 'client'));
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
  /** Один человек писал с разных адресов: диалог dialogId вливается в этот. rows: и карточки клиентов тоже, если они разные. */
  app.post('/inbox/:id/merge', async (req) => {
    const u = needInbox(req);
    const { id } = read(one, req.params);
    const { dialogId, rows } = read(z.object({ dialogId: uuid, rows: z.boolean().default(false) }), req.body);
    await atomic(sql, async (tx) => {
      const [into, from] = [await openDialog(tx, u, id), await openDialog(tx, u, dialogId)];
      if (rows && into.row_id && from.row_id && into.row_id !== from.row_id) {
        // Остаётся карточка этого диалога, пустые поля дополняются из второй. Вернуть её можно из корзины базы.
        const { merge } = await mergePair(tx, u, into.row_id, from.row_id);
        await movePlaces(tx, [{ merge, from: from.row_id, to: into.row_id }]);
      }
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
      const [n] = await tx<{ id: string }[]>`insert into dialogs (name, assignee_id, assigned_at, team_id, last_at, last_text, last_out, in_at)
        select ${c.name || c.label || c.address}, ${d.assignee_id}, now(), ${d.team_id}, coalesce(max(at), now()), coalesce((array_agg(left(text, 200) order by at desc))[1], ''), coalesce((array_agg(not incoming order by at desc))[1], false), max(created_at) filter (where incoming)
        from client_messages where contact_id = ${contactId} returning id`;
      await tx`insert into dialog_reads (dialog_id, user_id, seen_at) select ${n.id}, user_id, seen_at from dialog_reads where dialog_id = ${d.id}`;
      await tx`update contacts set dialog_id = ${n.id}, apart = true where id = ${contactId}`;
      await tx`update client_messages set dialog_id = ${n.id}, request_id = null where contact_id = ${contactId}`;
      await audit(tx, { userId: u.id, action: 'split', entity: 'dialog', entityId: n.id, title: c.name || c.label || c.address });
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
      const [m] = await tx`select m.*, c.channel, c.account, c.address, c.phone, c.name as contact_name from client_messages m join contacts c on c.id = m.contact_id where m.dialog_id = ${d.id} and m.incoming and m.kind = 'text' order by m.at desc limit 1`;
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
    const cover = await addressCover(sql, u);
    const first = (await firstFor(sql, r.row_id, u, d && { dialogId: d.id, shared: true })).map(({ channel, address, label, account, accountName, template, wait }) => ({ channel, address: label ? cover.name(label) : cover.address(channel, address), account, accountName, template, ...(wait ? { wait } : {}) }));
    const how = { robot: !!u.key };
    if (!d) return { available: first.length > 0, dialogId: null, name: '', contacts: [], messages: [], first, replyVia: null, canWrite: writes };
    const { messages } = await messagesOf(sql, u, d.id, { ...(d.seen ? {} : { requestId: id }), locked: !writes && !d.seen });
    const contacts = await contactsOf(sql, d.id, how);
    // Телефон и почта могут быть скрыты от того, кто видит только заявку: ему хватает имени и канала.
    if (!d.seen) return { available: true, dialogId: null, name: cover.name(contacts.find((c) => c.name)?.name ?? ''), contacts: contacts.map((c) => ({ ...c, address: '', name: cover.name(c.name), label: '', phone: '' })), messages, first, replyVia: await replyContact(sql, d.id, id, how), canWrite: writes };
    return { available: true, dialogId: d.id, name: cover.dialog(d), contacts: contacts.map(cover.contact), messages, first, replyVia: await replyContact(sql, d.id, id, how), canWrite: true };
  });
  app.post('/inbox/request/:id', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(outgoing.extend({ first: z.object({ channel: z.string().max(200), address: z.string().max(500), account: z.string().max(200).default('') }).optional() }), req.body);
    return atomic(sql, async (tx) => {
      const { writes, r, d } = await clientOf(tx, u, id);
      if (!writes && !d?.seen) throw forbidden('Писать клиенту могут те, кто работает с заявкой');
      const cover = await addressCover(tx, u);
      // Диалог у клиента уже есть, а нашего номера среди его адресов нет: значит, пишем первыми с этого номера.
      const ways = b.first && (!d || b.first.account) ? await firstFor(tx, r.row_id, u, d && { dialogId: d.id, shared: true }) : [];
      const first = ways.find((x) => x.channel === b.first!.channel && x.account === b.first!.account && [x.address, x.label, cover.name(x.label), cover.address(x.channel, x.address)].includes(b.first!.address));
      if (!d && b.first && !first) throw bad('Этого адреса нет в строке клиента');
      const userId = inboxScope(u.access) === 'none' ? null : u.id;
      if (first) {
        const at = await openAddress(tx, r.row_id!, first, { userId, requestId: id, into: d?.id ?? null });
        if (!r.dialog_id) await tx`update requests set dialog_id = ${at.dialogId} where id = ${id}`;
        const [own] = await tx<DialogRow[]>`select * from dialogs where id = ${at.dialogId} for update`;
        return send(tx, u, own, { ...b, contactId: at.contactId }, id);
      }
      const dialogId = await dialogForRequest(tx, id, { dialogId: r.dialog_id ?? null, rowId: r.row_id, userId });
      if (!dialogId) throw bad('Писать некуда: клиент ещё не писал, а в его строке нет адреса, на который можно написать первыми');
      const [fresh] = await tx<DialogRow[]>`select * from dialogs where id = ${dialogId} for update`;
      return send(tx, u, fresh, b, id);
    });
  });

  // ——— Написать из карточки строки ———

  /** Какими каналами можно написать клиенту этой строки. Самого адреса в ответе нет: он может быть скрыт. */
  app.get('/rows/:id/contact', async (req): Promise<RowContact> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const s = await openRow(sql, u, id, 'view');
    if (inboxScope(u.access) === 'none') return { channels: [], dialogId: null };
    const [d] = await sql<{ id: string }[]>`select d.id from dialogs d where d.row_id = ${s.row.id} and ${dialogsSql(sql, u).where} order by d.last_at desc limit 1`;
    const first = await firstFor(sql, s.row.id, u, d ? { dialogId: d.id } : null);
    // Один и тот же аккаунт подходит и по телефону, и по нику: здесь выбирают только канал, поэтому хватает первого.
    return { channels: listChannels().flatMap((c) => first.filter((x, i) => x.channel === c.id && first.findIndex((y) => y.channel === x.channel && y.account === x.account) === i).map((x) => ({ id: c.id, name: c.name, icon: c.icon, account: x.account, accountName: x.accountName, template: x.template, ...(x.wait ? { wait: x.wait } : {}) }))), dialogId: d?.id ?? null };
  });
  app.post('/rows/:id/contact', async (req) => {
    const u = needInbox(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ channel: z.string().max(200), account: z.string().max(200).default(''), text: z.string().trim().max(100_000).default(''), template: outgoing.shape.template }), req.body);
    if (!b.text && !b.template) throw bad('Напишите сообщение', { text: 'Напишите сообщение' });
    return atomic(sql, async (tx) => {
      const s = await openRow(tx, u, id, 'view');
      // Диалог ведёт другой сотрудник: openDialog ниже откажет, и второй диалог с тем же клиентом не появится.
      const [old] = await tx<{ id: string; seen: boolean }[]>`select d.id, ${dialogsSql(tx, u).where} as seen from dialogs d where d.row_id = ${s.row.id} order by seen desc, d.last_at desc limit 1`;
      const ways = (await firstFor(tx, s.row.id, u, old?.seen && b.account ? { dialogId: old.id } : null)).filter((x) => x.channel === b.channel);
      const first = ways.find((x) => x.account === b.account) ?? (b.account ? undefined : ways[0]);
      if (!first) throw bad('Написать этим каналом не получится: в строке нет подходящего адреса');
      const at = await openAddress(tx, s.row.id, first, { userId: u.id, requestId: null, into: old?.id ?? null });
      const d = await openDialog(tx, u, at.dialogId, true);
      await send(tx, u, d, outgoing.parse({ text: b.text, template: b.template, contactId: at.contactId }), null);
      return { dialogId: d.id };
    });
  });

  // ——— Звонок ———

  /** Карточка звонка: её видит тот, кому звонят, и тот, кому открыт диалог. */
  app.get('/inbox/calls/:id', async (req) => {
    const u = me(req);
    const [m] = await sql`select m.id, m.dialog_id, m.call, m.incoming, c.id as contact_id, c.channel, c.address, c.phone, d.no, d.name, d.row_id, ${dialogsSql(sql, u).where} as seen from client_messages m join contacts c on c.id = m.contact_id join dialogs d on d.id = m.dialog_id where m.id = ${read(one, req.params).id} and m.kind = 'call'`;
    if (!m || (!m.seen && !m.call.userIds.includes(u.id))) throw missing('Такого звонка нет');
    const row = await rowOf(sql, u, m.row_id);
    // Номер можно подделать, поэтому найденная по нему строка только подсказка, пока канал его не подтвердил.
    const similar = row ? [] : await similarRows(sql, u, [{ channel: m.channel, address: m.address, phone: m.phone ?? '' }]);
    const cover = await addressCover(sql, u);
    return { id: m.id, dialogId: m.seen ? m.dialog_id : null, name: cover.dialog(m as unknown as DialogRow), address: cover.address(m.channel, m.address), incoming: m.incoming, call: m.call, row, similar };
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
    if (b.dialogId) return { text: await fillTemplate(sql, u, await openDialog(sql, u, b.dialogId), t.text, true) };
    if (!b.requestId) throw bad('Укажите диалог или заявку');
    const { r, d } = await clientOf(sql, u, b.requestId);
    return { text: await fillTemplate(sql, u, d ?? { name: '', row_id: r.row_id }, t.text, true) };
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
