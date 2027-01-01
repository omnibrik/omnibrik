// Переписка клиента из кабинета. Для сотрудников это обычный диалог во «Входящих», канал «Кабинет клиента». Внутреннее обсуждение лежит в другой таблице и сюда не попадает.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mark, phrase, tr, type Phrase } from '@crm/shared/i18n';
import type { PortalFile, PortalMessage, PortalProcess, PortalSettings, PortalTalk } from '@crm/shared/portal';
import { ChannelError, receive, registerChannel, setStatus, type Outgoing } from '../../core/channels.ts';
import { bad, missing } from '../../core/errors.ts';
import { emit, on } from '../../core/events.ts';
import { mailReady, queueSystemMail } from '../../core/mailer.ts';
import { read } from '../../core/read.ts';
import { loadBase, loadRow, rowTitle } from '../../core/rows.ts';
import { openSecret, sealSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { limit, takeUpload } from '../engine/public.ts';
import { atomic } from '../engine/run.ts';
import { clientOf, needClient, type Client } from './session.ts';
import { loadPortal } from './settings.ts';
import { clientNames, isColleague, mine, openRequest, staffNames, supportName, type RequestRow } from './sight.ts';

const PAGE = 50;
export const LIMITS = { text: 10_000, files: 5, fileSize: 25 * 1024 * 1024 };
const HERE_MINUTES = 3;
/** Дальше письмо с ответом обрезается: целиком он есть в кабинете. */
const LETTER_TEXT = 3000;
const linkOf = (c: Client) => `portal:${c.rowId}`;

// ——— Диалог ———

/** Диалог клиента. Если с ним уже переписывались через другой канал, кабинет присоединяется к тому же диалогу. */
export async function clientDialog(tx: Db, c: Client): Promise<string> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`portal:${c.rowId}`}, 943))`;
  const [k] = await tx<{ id: string; dialog_id: string; row_id: string | null }[]>`select c.id, c.dialog_id, d.row_id from contacts c join dialogs d on d.id = c.dialog_id where c.channel = 'portal' and c.account = '' and c.address = ${c.rowId}`;
  if (k) {
    await tx`update contacts set last_in_at = now() where id = ${k.id}`;
    if (k.row_id === c.rowId) return k.dialog_id;
  }
  const name = rowTitle(await loadBase(tx, c.settings.baseId!), await loadRow(tx, c.rowId)).slice(0, 200);
  const [old] = await tx<{ id: string }[]>`select d.id from dialogs d where d.row_id = ${c.rowId} and not exists (select 1 from contacts x where x.dialog_id = d.id and x.apart) order by d.last_at desc limit 1`;
  const dialogId = old?.id ?? (await tx<{ id: string }[]>`insert into dialogs (name, row_id) values (${name}, ${c.rowId}) returning id`)[0].id;
  if (k) {
    // Сотрудник связал этот диалог с другим клиентом. Дальше человек пишет от себя, а прежние сообщения остаются там.
    await tx`update contacts set address = ${`${c.rowId}/${k.id}`} where id = ${k.id}`;
  }
  await tx`insert into contacts (dialog_id, channel, address, name, last_in_at) values (${dialogId}, 'portal', ${c.rowId}, ${name}, now())`;
  return dialogId;
}
/** Кто может писать в заявке. Что открыто коллеге по фирме, решает администратор, а пишет он всегда от своего имени. */
export const talkMode = (c: Client, r: Pick<RequestRow, 'owner'>, p: PortalProcess): 'none' | 'read' | 'write' => (!p.talk ? 'none' : isColleague(c, r) ? c.settings.firm.talk : 'write');

/** Сообщения одной ветки. Без заявки: всё, что не относится ни к одной заявке с перепиской. Берутся только сообщения самого кабинета: письма и Телеграм клиент читает там, где получил. */
function thread(db: Db, c: Client, requestId: string | null) {
  const talking = c.settings.processes.filter((p) => p.talk).map((p) => p.id);
  return requestId
    ? db`k.channel = 'portal' and split_part(k.address, '/', 1) = any(${c.rowIds}::text[]) and m.request_id = ${requestId}`
    : db`k.channel = 'portal' and split_part(k.address, '/', 1) = ${c.rowId} and (m.request_id is null or not exists (select 1 from requests r where r.id = m.request_id and r.process_id = any(${talking}::uuid[]) and ${mine(db, c).where}))`;
}
const SEEN = ['sent', 'delivered', 'read'];

export interface Line {
  id: string;
  incoming: boolean;
  address: string;
  user_id: string | null;
  text: string;
  at: Date;
  external_id: string | null;
  status: string;
  sealed: Buffer | null;
}
/** Общее для кабинета и чата на сайте: файлы, подписи сотрудников и настоящий текст вместо точек. */
export async function toMessages(db: Db, s: PortalSettings, list: Line[], o: { mine: (m: Line) => boolean; who: (m: Line) => string; open: boolean }): Promise<PortalMessage[]> {
  const files = list.length ? await db<(PortalFile & { message_id: string })[]>`select x.message_id, f.id, f.name, f.size from client_files x join files f on f.id = x.file_id where x.message_id = any(${list.map((m) => m.id)}::uuid[]) order by x.position` : [];
  const names = await staffNames(db, s, list.map((m) => m.user_id));
  return list.map((m) => ({
    id: m.id, mine: o.mine(m), who: m.incoming ? o.who(m) : m.user_id ? names.get(m.user_id)! : supportName(s), text: m.sealed && o.open ? openSecret(m.sealed) : m.text, at: m.at.toISOString(),
    files: files.filter((f) => f.message_id === m.id).map(({ id, name, size }) => ({ id, name, size })),
  }));
}
export async function markRead(db: Db, channel: string, list: Line[]): Promise<void> {
  for (const m of list) if (!m.incoming && m.external_id && (m.status === 'sent' || m.status === 'delivered')) await setStatus(db, { channel, externalId: m.external_id, status: 'read' });
}
async function readThread(sql: Sql, c: Client, requestId: string | null, before: string | null, away: boolean): Promise<PortalTalk> {
  const list = await sql<Line[]>`select m.id, m.incoming, split_part(k.address, '/', 1) as address, m.user_id, m.text, m.at, m.external_id, m.status, s.value as sealed from client_messages m join contacts k on k.id = m.contact_id left join portal_sealed s on s.message_id = m.id
    where ${thread(sql, c, requestId)} and m.kind = 'text' and m.removed_at is null and (m.incoming or m.status = any(${SEEN})) ${before ? sql`and (m.at, m.id) < (select at, id from client_messages where id = ${before})` : sql``} order by m.at desc, m.id desc limit ${PAGE + 1}`;
  const page = list.slice(0, PAGE).reverse();
  const own = page.filter((m) => m.address === c.rowId);
  if (!c.preview && !away) await sql.begin((tx) => markRead(tx, 'portal', own));
  const names = await clientNames(sql, c, page.filter((m) => m.incoming && m.address !== c.rowId).map((m) => m.address));
  return { messages: await toMessages(sql, c.settings, page, { mine: (m) => m.incoming && m.address === c.rowId, who: (m) => names.get(m.address) ?? '', open: !c.preview }), more: list.length > PAGE };
}
const unseen = (db: Db, c: Client) => db`split_part(k.address, '/', 1) = ${c.rowId} and m.kind = 'text' and m.removed_at is null and not m.incoming and m.status in ('sent', 'delivered')`;
/** Непрочитанное в общей переписке. */
export async function unreadCommon(db: Db, c: Client): Promise<number> {
  const [{ n }] = await db<{ n: number }[]>`select count(*)::int as n from client_messages m join contacts k on k.id = m.contact_id where ${thread(db, c, null)} and ${unseen(db, c)}`;
  return n;
}
/** Непрочитанное в заявках, сразу во всех. Заявки, где читать нечего, в ответ не попадают. */
export async function unreadBy(db: Db, c: Client, requestIds: string[]): Promise<Map<string, number>> {
  if (!requestIds.length) return new Map();
  const list = await db<{ id: string; n: number }[]>`select m.request_id as id, count(*)::int as n from client_messages m join contacts k on k.id = m.contact_id
    where k.channel = 'portal' and m.request_id = any(${requestIds}::uuid[]) and ${unseen(db, c)} group by m.request_id`;
  return new Map(list.map((x) => [x.id, x.n]));
}
/** Файл из переписки, которую клиент видит. */
export async function seesMessageFile(db: Db, c: Client, fileId: string): Promise<boolean> {
  const list = await db<{ request_id: string | null; address: string }[]>`select m.request_id, split_part(k.address, '/', 1) as address from client_files x join client_messages m on m.id = x.message_id join contacts k on k.id = m.contact_id
    where x.file_id = ${fileId} and k.channel = 'portal' and split_part(k.address, '/', 1) = any(${c.rowIds}::text[]) and m.removed_at is null and (m.incoming or m.status = any(${SEEN}))`;
  for (const m of list) {
    if (m.address === c.rowId) return true;
    if (m.request_id && (await openRequest(db, c, m.request_id).then((x) => talkMode(c, x.r, x.p) !== 'none', () => false))) return true;
  }
  return false;
}

export default async function talk(app: FastifyInstance) {
  const { sql } = app;
  openChannel(sql);
  const own = { config: { public: true }, preHandler: needClient };
  const place = async (c: Client, requestId: string | null | undefined, write: boolean): Promise<{ id: string; own: boolean } | null> => {
    if (!requestId) {
      if (!c.settings.talk) throw missing('Общей переписки в кабинете нет. Напишите в своей заявке');
      return null;
    }
    const { r, p } = await openRequest(sql, c, requestId);
    const mode = talkMode(c, r, p);
    if (mode === 'none' || (write && mode !== 'write')) throw missing(mode === 'none' ? 'В этой заявке переписки нет' : 'Переписку в этой заявке ведёт ваш коллега');
    return { id: r.id, own: !isColleague(c, r) };
  };

  app.get('/portal/messages', own, async (req): Promise<PortalTalk> => {
    const c = clientOf(req);
    const q = read(z.object({ request: z.guid().optional(), before: z.guid().optional() }), req.query);
    return readThread(sql, c, (await place(c, q.request, false))?.id ?? null, q.before ?? null, req.headers['x-away'] === '1');
  });
  app.post('/portal/messages/files', own, async (req) => {
    const c = clientOf(req);
    if (!c.settings.files) throw missing('Файлы к сообщениям здесь не прикладывают');
    limit(`portal-file:${c.rowId}`, 20);
    return takeUpload(sql, req, linkOf(c));
  });
  app.post('/portal/messages', own, async (req) => {
    const c = clientOf(req);
    limit(`portal-say:${c.rowId}`, 20);
    const b = read(z.object({ request: z.guid().nullish(), text: z.string().trim().max(LIMITS.text, 'Слишком длинное сообщение').default(''), files: z.array(z.guid()).max(LIMITS.files, 'Не больше пяти файлов').default([]) }), req.body);
    if (!b.text && !b.files.length) throw bad('Напишите сообщение');
    if (b.files.length && !c.settings.files) throw bad('Файлы к сообщениям здесь не прикладывают');
    const at = await place(c, b.request, true);
    const requestId = at?.id ?? null;
    await atomic(sql, async (tx) => {
      const dialogId = await clientDialog(tx, c);
      const files = b.files.length ? await tx`select file_id from link_files where file_id = any(${b.files}::uuid[]) and token = ${linkOf(c)}` : [];
      if (files.length < new Set(b.files).size) throw bad('Этот файл вам недоступен, загрузите его заново');
      // Сообщение коллеги не делает его хозяином заявки.
      if (at?.own) await tx`update requests set dialog_id = ${dialogId} where id = ${requestId} and dialog_id is null`;
      // На сообщение процесса, которого в кабинете не видно, отвечают в общей переписке: ответ должен дойти до своей заявки.
      const [last] = requestId ? [] : await tx<{ request_id: string | null }[]>`select m.request_id from client_messages m join contacts k on k.id = m.contact_id where ${thread(tx, c, null)} and not m.incoming order by m.at desc limit 1`;
      await receive(tx, { channel: 'portal', address: c.rowId, text: b.text, files: b.files, externalId: randomUUID(), requestId: requestId ?? last?.request_id ?? null });
    });
    return { ok: true };
  });
}

// ——— Канал ———

/** Настоящий текст с секретом клиент прочитает у себя, а в переписке у сотрудников остаются точки. */
export async function keepSealed(sql: Sql, m: Outgoing): Promise<void> {
  const [own] = await sql<{ text: string }[]>`select text from client_messages where id = ${m.id}`;
  if (own && own.text !== m.text) await sql`insert into portal_sealed (message_id, value) values (${m.id}, ${sealSecret(m.text)}) on conflict (message_id) do nothing`;
}
function openChannel(sql: Sql): void {
  registerChannel({
    id: 'portal', name: mark('Кабинет клиента'), icon: 'id-card', address: 'id', limits: LIMITS, page: '/settings/portal',
    // Клиент читает переписку прямо из CRM: исправленное и удалённое он увидит сам, передавать ничего не нужно.
    acts: { edit: 0, remove: 0 }, act: async () => {},
    state: async (db) => ((await loadPortal(db)).on ? { tone: 'ok', text: tr('Кабинет включён') } : { tone: 'off', text: tr('Кабинет выключен') }),
    async send(m) {
      const s = await loadPortal(sql);
      if (!s.on) throw new ChannelError(tr('Кабинет клиента выключен, и ответ прочитать негде'), { fatal: true });
      const [row] = await sql<{ closed: boolean }[]>`select c.closed_at is not null as closed from rows r left join portal_clients c on c.row_id = r.id where r.id::text = ${m.address.split('/')[0]} and r.deleted_at is null`;
      if (!row || row.closed) throw new ChannelError(row ? tr('Доступ в кабинет этому клиенту закрыт') : tr('Строки этого клиента больше нет'), { fatal: true });
      await keepSealed(sql, m);
      const [r] = m.requestId ? await sql<{ process_id: string }[]>`select process_id from requests where id = ${m.requestId}` : [];
      const inside = s.processes.some((p) => p.id === r?.process_id && p.talk);
      if (!inside && !s.talk) throw new ChannelError(tr('Общей переписки в кабинете нет, и ответ прочитать негде. Напишите клиенту из его заявки'), { fatal: true });
      const url = inside ? `/portal/requests/${m.requestId}` : '/portal/messages';
      if (s.letters.reply !== 'off') {
        // Секрет из ответа в письмо не попадает и тогда, когда в письме есть текст: берём его таким, каким он лежит в переписке.
        const [own] = s.letters.reply === 'text' ? await sql<{ text: string }[]>`select text from client_messages where id = ${m.id}` : [];
        const text = own?.text.trim() ? [phrase('{text}', { text: own.text.slice(0, LETTER_TEXT) })] : [phrase('В кабинете вас ждёт новое сообщение.')];
        await writeClient(sql, s, m.address.split('/')[0], { subject: phrase('Вам ответили'), text, url }, s.letters.reply === 'text' ? 0 : s.letters.minutes);
      }
      return { externalId: `p-${m.id}` };
    },
  });
}

// ——— Письма клиенту ———

/** Пишет клиенту, только если его сейчас нет в кабинете. Что именно писать, решает администратор: почта бывает общей. */
export async function writeClient(db: Db, s: PortalSettings, rowId: string, l: { subject: Phrase; text: Phrase[]; url: string }, everyMinutes = 0): Promise<boolean> {
  if (!s.on || !(await mailReady(db))) return false;
  const [k] = await db<{ email: string | null }[]>`select coalesce(c.email, r.data ->> ${s.emailField ?? ''}) as email from portal_clients c join rows r on r.id = c.row_id and r.deleted_at is null where c.row_id = ${rowId} and c.closed_at is null
    and (${everyMinutes} = 0 or c.told_at is null or c.told_at < now() - make_interval(mins => ${everyMinutes}))
    and not exists (select 1 from portal_sessions x where x.row_id = c.row_id and x.preview_by is null and x.seen_at > now() - make_interval(mins => ${HERE_MINUTES}))`;
  if (!k?.email) return false;
  await queueSystemMail(db, { address: k.email }, { subject: l.subject, text: l.text, link: { name: phrase('Открыть кабинет'), url: l.url } });
  await db`update portal_clients set told_at = now() where row_id = ${rowId}`;
  return true;
}
interface AskEvent {
  taskId: string;
  requestId: string;
  stepId: string;
}
/** Заявка дошла до шага, которого ждут от клиента. Письмо уходит через минуту: если клиент в кабинете, он увидит всё сам. */
on('external_task', async (tx, e: AskEvent) => {
  const s = await loadPortal(tx);
  if (s.on && s.letters.ask && s.processes.some((p) => p.answers.includes(e.stepId))) await emit(tx, 'portal_ask', e, new Date(Date.now() + 60_000));
});
on('portal_ask', async (tx, e: AskEvent) => {
  const s = await loadPortal(tx);
  const [t] = await tx<{ title: string; no: number; process_id: string; process_name: string; row_id: string | null; dialog_row: string | null; data: Record<string, unknown> }[]>`select t.title, r.no, r.process_id, p.name as process_name, r.row_id, d.row_id as dialog_row, r.data
    from tasks t join requests r on r.id = t.request_id join processes p on p.id = r.process_id left join dialogs d on d.id = r.dialog_id where t.id = ${e.taskId} and t.status = 'open'`;
  const p = t && s.processes.find((x) => x.id === t.process_id);
  if (!t || !p?.answers.includes(e.stepId)) return;
  const by = p.by ? t.data[p.by] : null;
  const ids = [t.row_id, t.dialog_row, Array.isArray(by) ? String(by[0]) : null].filter((x): x is string => !!x);
  const [row] = await tx<{ id: string }[]>`select r.id from unnest(${ids}::uuid[]) with ordinality x(id, i) join rows r on r.id = x.id and r.base_id = ${s.baseId} and r.deleted_at is null order by x.i limit 1`;
  if (row) await writeClient(tx, s, row.id, { subject: phrase('Нужен ваш ответ'), text: [s.numbers ? phrase('{name}, заявка № {no}: {title}', { name: p.name || t.process_name, no: t.no, title: t.title }) : phrase('{name}: {title}', { name: p.name || t.process_name, title: t.title })], url: `/portal/requests/${e.requestId}` });
});
