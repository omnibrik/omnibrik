// Договор каналов переписки. Почта, Телеграм, чат на сайте, расширения и внешний API подключаются одинаково:
//   registerChannel({ id, name, icon, address, limits, send })   канал объявляет себя при запуске модуля
//   receive(tx, { channel, address, name, text, files, externalId, at })   пришло сообщение или звонок
//   setStatus(tx, { channel, externalId, status })   канал узнал, что доставлено или прочитано
// Всё остальное (диалоги, права, «Входящие», заявки, повторы) делает эта сторона, каналу о ней знать не нужно.
import { createReadStream, type ReadStream } from 'node:fs';
import { resolve } from 'node:path';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { phoneFrom, phoneKey, type PhoneRule } from '@crm/shared/phones';
import { emptyInbox, type AddressKind, type Call, type ChannelView, type InboxSettings } from '@crm/shared/talk';
import { config } from '../config.ts';
import type { Db, Sql } from '../db.ts';
import { bad, missing, nowhere } from './errors.ts';
import { emit } from './events.ts';
import { outside } from './outside.ts';
import { loadPhoneRule, phoneKeySql } from './phones.ts';
import { openSecret, sealSecret } from './security.ts';

export interface OutgoingFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  open: () => ReadStream;
}
export interface Outgoing {
  /** Неповторимый номер нашего сообщения: если сервис умеет, передайте его как ключ от повторов. */
  id: string;
  address: string;
  /** Через какой наш ящик, номер или бот. */
  account: string;
  name: string;
  text: string;
  files: OutgoingFile[];
  /** На какое сообщение отвечаем: externalId. */
  replyTo: string | null;
  /** Последнее входящее этого разговора и то, что канал прислал вместе с ним: тема письма, заголовки. null: пишем первыми. */
  last: { externalId: string; meta: Record<string, Json> } | null;
  /** То, что канал сам положил к этому сообщению в queueMessage: тема письма, оформление. */
  meta: Record<string, Json>;
  requestId: string | null;
  /** Сотрудник, который отвечает; null: процесс. */
  userId: string | null;
}
export interface Sent {
  externalId?: string | null;
  /** По умолчанию sent. */
  status?: 'sent' | 'delivered' | 'read';
}
export interface Channel {
  /** Латиницей, хранится в данных: mail, telegram, site. */
  id: string;
  /** Для людей, по-русски, через mark(). */
  name: string;
  /** Имя из набора значков интерфейса. */
  icon: string;
  /** Что за адреса в канале. По phone и email клиент сам находится в базе. */
  address: AddressKind;
  limits: { /** Знаков в сообщении. */ text: number; files: number; /** Байт в одном файле. */ fileSize: number };
  /** Можно писать первым, пока клиент ещё не писал. */
  first?: boolean;
  /** Готов ли канал начать переписку прямо сейчас: например, подключён ли хоть один ящик. Нет функции: готов всегда. */
  ready?: (db: Db) => Promise<boolean>;
  /** Выбирать для первого сообщения только после остальных каналов: почта есть у всех, а свой канал компания подключила намеренно. */
  last?: boolean;
  /**
   * Отправляет одно сообщение. Работает вне транзакции и не дольше 90 секунд.
   * Ошибка: throw new ChannelError('Понятный текст', { fatal } | { retryAfter }). Любая другая ошибка считается сбоем связи, и отправка повторится.
   * Без send канал только принимает.
   */
  send?: (m: Outgoing) => Promise<Sent | void>;
  /** Через какой ящик или бот начинать переписку первым. */
  account?: (db: Db, o: { userId: string | null; requestId: string | null }) => Promise<string>;
}
export class ChannelError extends Error {
  /** Повторять бесполезно: адреса нет, нас заблокировали. */
  fatal: boolean;
  /** Секунд до следующей попытки, если сервис назвал их сам. */
  retryAfter: number | null;
  constructor(message: string, o: { fatal?: boolean; retryAfter?: number } = {}) {
    super(message);
    this.fatal = o.fatal ?? false;
    this.retryAfter = o.retryAfter ?? null;
  }
}

const channels = new Map<string, Channel>();
export const registerChannel = (c: Channel): void => void channels.set(c.id, c);
export const removeChannel = (id: string): void => void channels.delete(id);
export const getChannel = (id: string): Channel | undefined => channels.get(id);
export const listChannels = (): ChannelView[] =>
  [...channels.values()].map((c) => ({ id: c.id, name: tr(c.name), icon: c.icon, sends: !!c.send, first: !!c.send && !!c.first, address: c.address, limits: c.limits }));

/** Каналы, которыми можно написать первым, в том порядке, в котором их стоит пробовать. */
export async function firstChannels(db: Db): Promise<Channel[]> {
  const out: Channel[] = [];
  for (const c of channels.values()) if (c.send && c.first && (!c.ready || (await c.ready(db)))) out.push(c);
  return out.sort((a, b) => Number(!!a.last) - Number(!!b.last));
}

export async function loadInbox(db: Db): Promise<InboxSettings> {
  const [s] = await db<{ value: Partial<InboxSettings> }[]>`select value from settings where key = 'inbox'`;
  return { ...emptyInbox(), ...s?.value };
}

// ——— Приём ———

export interface Incoming {
  channel: string;
  /** Через какой наш ящик, номер или бот пришло. Нужен, только если их несколько. */
  account?: string;
  /** Адрес клиента: телефон, почта, ник или id чата. */
  address: string;
  name?: string;
  text?: string;
  /** id файлов, сохранённых через storeFile из modules/bases/files.ts. */
  files?: string[];
  /** Номер сообщения в канале. Повтор с тем же номером ничего не записывает, а звонок дополняет. */
  externalId: string;
  at?: Date | string;
  /** На какие наши сообщения отвечает клиент: externalId. По ним ответ находит свою заявку. */
  replyTo?: string[];
  /** Канал сам знает, о какой заявке пишут: клиент открыл её в кабинете. null: точно ни о какой. Не задано: заявку найдёт эта сторона. */
  requestId?: string | null;
  /** Только то, что канал проверил сам: Телеграм прислал контакт, письмо прошло SPF и DKIM. По ним диалоги одного человека сводятся сами. */
  confirmed?: { phone?: string; email?: string };
  /** Пригодится каналу для ответа, вернётся в Outgoing.last. */
  meta?: Record<string, Json>;
  /** Писали мы, но мимо CRM: например, с телефона. */
  out?: boolean;
  /** Автоответ или рассылка: не запускает процессы и не считается ответом клиента. */
  auto?: boolean;
  /** Отправителя канал не подтвердил: к заявке сообщение относится, только если это ответ на наше (replyTo). */
  unsure?: boolean;
  /** Не сводить с другими диалогами этого же человека: наш ящик открыт не всем. */
  apart?: boolean;
  call?: Partial<Call>;
}
export interface Received {
  messageId: string;
  dialogId: string;
  /** Такое сообщение уже было. */
  repeated: boolean;
}
/** Событие очереди. Обрабатывает modules/talk: назначение, процессы, уведомления. */
export interface ClientEvent {
  messageId: string;
  /** Диалог новый или был закрыт. */
  opened: boolean;
  auto: boolean;
}

const clean = (text: string | undefined, max: number) => (text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
/** typed: номер написал человек, а не прислал сервис. Местный номер тогда получает код страны. */
export function plainAddress(kind: AddressKind, raw: string, rule: PhoneRule | null, typed = false): string {
  const s = clean(raw, 500);
  return kind === 'phone' ? (typed ? phoneKey : phoneFrom)(s, rule) : kind === 'email' ? s.toLowerCase() : kind === 'nick' ? s.replace(/^@/, '').toLowerCase() : s;
}

/** db должен быть транзакцией: сообщение, диалог и событие пишутся вместе. */
export async function receive(tx: Db, m: Incoming): Promise<Received> {
  const channel = channels.get(m.channel);
  if (!channel) throw bad(tr('Канала «{name}» нет. Сначала его нужно подключить', { name: m.channel }));
  const rule = await loadPhoneRule(tx);
  const address = plainAddress(channel.address, m.address, rule);
  if (!address) throw bad('Не указан адрес клиента');
  const externalId = clean(m.externalId, 500);
  if (!externalId) throw bad('Не указан номер сообщения в канале (externalId)');
  const account = m.account ?? '';
  const text = clean(m.text, 50_000);
  const files = [...new Set(m.files ?? [])];
  if (!m.call && !text && !files.length) throw bad('Пустое сообщение');
  const name = clean(m.name, 200);
  const phone = m.confirmed?.phone ? phoneFrom(m.confirmed.phone, rule) : null;
  const email = m.confirmed?.email ? plainAddress('email', m.confirmed.email, rule) : null;

  // Замок по адресу: два первых сообщения одного человека не создадут два диалога.
  await tx`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([channel.id, account, address])}, 1))`;
  let [contact] = await tx`select * from contacts where channel = ${channel.id} and account = ${account} and address = ${address}`;
  if (contact) {
    const [old] = await tx`select id, kind, dialog_id, call from client_messages where contact_id = ${contact.id} and external_id = ${externalId} for update`;
    if (old) {
      if (m.call && old.kind === 'call') await updateCall(tx, old as never, m.call, files);
      return { messageId: old.id, dialogId: old.dialog_id, repeated: true };
    }
  }
  const twin = m.apart ? null : await sameClient(tx, phone, email, contact?.dialog_id ?? null);
  let fresh = false;
  if (!contact) {
    let dialogId = twin;
    if (!dialogId) {
      const [d] = await tx<{ id: string }[]>`insert into dialogs (name) values (${name || address}) returning id`;
      dialogId = d.id;
      fresh = true;
    }
    [contact] = await tx`insert into contacts (dialog_id, channel, account, address, name, apart) values (${dialogId}, ${channel.id}, ${account}, ${address}, ${name}, ${!!m.apart}) returning *`;
  } else if (twin && !contact.apart && (await mayMerge(tx, contact.dialog_id, twin))) {
    await mergeDialogs(tx, contact.dialog_id, twin);
    contact.dialog_id = twin;
  }
  await tx`update contacts set name = coalesce(nullif(${name}, ''), name), phone = coalesce(${phone}, phone), email = coalesce(${email}, email),
    last_in_at = ${m.out ? contact.last_in_at : new Date()} where id = ${contact.id}`;
  const dialogId: string = contact.dialog_id;
  const [dialog] = await tx`select * from dialogs where id = ${dialogId} for update`;
  if (!dialog.row_id) {
    const settings = await loadInbox(tx);
    const found = await findRows(tx, settings, { phone, email });
    // Две строки с одним телефоном: выбрать должен человек.
    if (found.length === 1) await tx`update dialogs set row_id = ${found[0]} where id = ${dialogId}`;
  }

  const now = new Date();
  const at = m.at ? new Date(m.at) : now;
  const call = m.call ? fullCall(m.call) : null;
  const replyTo = (m.replyTo ?? []).slice(0, 100);
  const [quoted] = replyTo.length ? await tx`select id, request_id from client_messages where dialog_id = ${dialogId} and external_id = any(${replyTo}) order by at desc limit 1` : [];
  const requestId = m.requestId !== undefined ? m.requestId : (quoted?.request_id ?? (m.unsure ? null : await talkingRequest(tx, dialogId)));
  const [saved] = await tx<{ id: string }[]>`insert into client_messages ${tx({
    dialog_id: dialogId, contact_id: contact.id, incoming: !m.out, kind: call ? 'call' : 'text', text, call: call && tx.json(call as never), request_id: requestId, external_id: externalId,
    reply_to: quoted?.id ?? null, meta: tx.json((m.meta ?? {}) as never), status: m.out ? 'sent' : 'received', at: Number.isNaN(at.getTime()) || at > now ? now : at,
  })} returning id`;
  await keepFiles(tx, saved.id, [...files, ...(call?.recording ? [call.recording] : [])]);

  const opened = !m.out && (fresh || dialog.status === 'closed');
  const waits = !m.out && !m.auto && (!call || call.missed);
  await tx`update dialogs set status = ${m.out ? dialog.status : 'open'}, waiting_since = ${m.out ? null : waits ? tx`coalesce(waiting_since, now())` : tx`waiting_since`},
    last_at = now(), last_out = ${!!m.out}, last_text = ${brief(text, files.length, !!call)} where id = ${dialogId}`;
  if (!m.out) await emit(tx, 'client_message', { messageId: saved.id, opened, auto: !!m.auto } satisfies ClientEvent);
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${dialogId}` });
  return { messageId: saved.id, dialogId, repeated: false };
}

const brief = (text: string, files: number, call: boolean) => text.replace(/\s+/g, ' ').slice(0, 200) || (call ? tr('Звонок') : files ? tr('Файл') : '');
const fullCall = (c: Partial<Call>): Call => ({ state: c.state ?? 'ended', seconds: Math.max(0, Math.round(c.seconds ?? 0)), missed: c.missed ?? false, recording: c.recording ?? null, userIds: c.userIds ?? [] });

/** Телефония присылает звонок несколько раз: зазвонил, взяли трубку, закончился, готова запись. */
async function updateCall(tx: Db, old: { id: string; dialog_id: string; call: Call }, patch: Partial<Call>, files: string[]): Promise<void> {
  const call = fullCall({ ...old.call, ...patch });
  await tx`update client_messages set call = ${tx.json(call as never)} where id = ${old.id}`;
  await keepFiles(tx, old.id, [...files, ...(call.recording ? [call.recording] : [])]);
  if (call.missed && !old.call.missed) {
    await tx`update dialogs set waiting_since = coalesce(waiting_since, now()) where id = ${old.dialog_id}`;
    await emit(tx, 'client_message', { messageId: old.id, opened: false, auto: false } satisfies ClientEvent);
  }
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${old.dialog_id}` });
}

async function keepFiles(tx: Db, messageId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await tx`insert into client_files (message_id, file_id, position) select ${messageId}, f.id, array_position(${ids}::uuid[], f.id) from files f where f.id = any(${ids}::uuid[]) on conflict do nothing`;
  await tx`update files set used_at = coalesce(used_at, now()) where id = any(${ids}::uuid[])`;
}

/** Другой диалог, где тот же человек подтвердил этот телефон или почту. */
async function sameClient(tx: Db, phone: string | null, email: string | null, except: string | null): Promise<string | null> {
  if (!phone && !email) return null;
  const list = await tx<{ dialog_id: string }[]>`select distinct dialog_id from contacts where (phone = ${phone} or email = ${email}) and not apart and dialog_id is distinct from ${except} limit 2`;
  return list.length === 1 ? list[0].dialog_id : null;
}
/** Диалоги уже связаны с разными строками: значит, человек решил, что это разные клиенты. */
async function mayMerge(tx: Db, a: string, b: string): Promise<boolean> {
  const list = await tx<{ row_id: string }[]>`select distinct row_id from dialogs where id in (${a}, ${b}) and row_id is not null`;
  return list.length < 2;
}
export async function mergeDialogs(tx: Db, from: string, into: string): Promise<void> {
  const both = await tx`select * from dialogs where id in (${from}, ${into}) order by id for update`;
  const [a, b] = [both.find((d) => d.id === from), both.find((d) => d.id === into)];
  if (!a || !b || from === into) throw missing('Такого диалога нет');
  await tx`update contacts set dialog_id = ${into} where dialog_id = ${from}`;
  await tx`update client_messages set dialog_id = ${into} where dialog_id = ${from}`;
  await tx`update requests set dialog_id = ${into} where dialog_id = ${from}`;
  await tx`update timers set payload = payload || jsonb_build_object('dialogId', ${into}::text) where done_at is null and kind = 'reply' and payload ->> 'dialogId' = ${from}`;
  const last = a.last_at > b.last_at ? a : b;
  const waiting = [a.waiting_since, b.waiting_since].filter((x): x is Date => !!x).sort((x, y) => x.getTime() - y.getTime())[0] ?? null;
  await tx`update dialogs set row_id = ${b.row_id ?? a.row_id}, assignee_id = ${b.assignee_id ?? a.assignee_id}, assigned_at = ${b.assigned_at ?? a.assigned_at}, team_id = ${b.team_id ?? a.team_id},
    status = ${a.status === 'open' || b.status === 'open' ? 'open' : 'closed'}, waiting_since = ${waiting}, last_at = ${last.last_at}, last_text = ${last.last_text}, last_out = ${last.last_out} where id = ${into}`;
  await tx`delete from dialogs where id = ${from}`;
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${into}` });
}

/** Строки базы клиентов с таким телефоном, почтой или ником. phone: цифры с кодом страны. */
export async function findRows(db: Db, s: InboxSettings, by: { phone?: string | null; email?: string | null; nick?: string | null }): Promise<string[]> {
  if (!s.baseId) return [];
  const none = db`false`;
  const phone = by.phone && s.phoneField ? db`${phoneKeySql(db, db`r.data ->> ${s.phoneField}`, await loadPhoneRule(db))} = ${by.phone}` : none;
  const email = by.email && s.emailField ? db`lower(r.data ->> ${s.emailField}) = ${by.email}` : none;
  const nick = by.nick && s.nickField ? db`ltrim(lower(r.data ->> ${s.nickField}), '@') = ${by.nick}` : none;
  return (await db<{ id: string }[]>`select r.id from rows r where r.base_id = ${s.baseId} and r.deleted_at is null and (${phone} or ${email} or ${nick}) order by r.created_at limit 5`).map((r) => r.id);
}

/** О какой заявке сейчас идёт разговор: по последнему нашему сообщению, а если его не было, самая новая открытая. Заявка могла спросить и не своего клиента: пока она ждёт ответа, разговор о ней. */
async function talkingRequest(db: Db, dialogId: string): Promise<string | null> {
  const [r] = await db<{ id: string }[]>`select r.id from requests r
      left join lateral (select max(m.at) as at from client_messages m where m.request_id = r.id and m.dialog_id = ${dialogId} and not m.incoming) x on true
    where r.id in (select id from requests where dialog_id = ${dialogId} union select request_id from timers where kind = 'reply' and done_at is null and payload ->> 'dialogId' = ${dialogId})
      and r.status in ('active', 'error') order by x.at desc nulls last, r.created_at desc limit 1`;
  return r?.id ?? null;
}

/**
 * К какой заявке относится ответ, если её не назвали. Клиент ждёт его там, где спросил: в той же заявке, даже закрытой, или в общей переписке кабинета.
 * Если после его слов появилась новая заявка, разговор уже о ней.
 */
async function answeredRequest(db: Db, dialogId: string, contact: { id: string; channel: string }, replyTo: string | null): Promise<string | null> {
  const [last] = await db<{ request_id: string | null; newer: boolean }[]>`select m.request_id, exists (select 1 from requests r where r.dialog_id = ${dialogId} and r.status in ('active', 'error') and r.created_at > m.at) as newer
    from client_messages m where m.dialog_id = ${dialogId} and m.kind = 'text' and ${replyTo ? db`m.id = ${replyTo}` : db`m.contact_id = ${contact.id} and m.incoming`} order by m.at desc limit 1`;
  // Кабинет сам говорит, где написано сообщение. В остальных каналах пустая заявка значит только «неизвестно».
  if (last && (replyTo || !last.newer) && (last.request_id || contact.channel === 'portal')) return last.request_id;
  return talkingRequest(db, dialogId);
}

// ——— Отправка ———

export interface NewMessage {
  dialogId: string;
  /** Не выбран: туда, откуда клиент писал в последний раз. */
  contactId?: string | null;
  text: string;
  files?: string[];
  /** id сообщения этого же диалога. */
  replyTo?: string | null;
  userId: string | null;
  requestId?: string | null;
  stepId?: string | null;
  /** Настоящий текст, если в нём есть секрет для клиента. В text вместо секрета точки: его увидят в переписке. */
  sealed?: string | null;
  /** Вернётся каналу в Outgoing.meta: тема письма, оформление. Секретам здесь не место. */
  meta?: Record<string, Json>;
}
/** Куда уйдёт ответ по умолчанию. */
export async function replyContact(db: Db, dialogId: string, requestId: string | null = null): Promise<string | null> {
  const list = await db<{ id: string; channel: string }[]>`select c.id, c.channel from contacts c
      left join lateral (select max(m.at) as at from client_messages m where m.contact_id = c.id and m.incoming and m.request_id = ${requestId}) x on true
    where c.dialog_id = ${dialogId} order by x.at desc nulls last, c.last_in_at desc nulls last, c.created_at desc`;
  return list.find((c) => channels.get(c.channel)?.send)?.id ?? null;
}

/** Ставит сообщение клиенту в очередь. Единственный путь наружу: внутреннее обсуждение лежит в другой таблице и сюда попасть не может. */
export async function queueMessage(tx: Db, m: NewMessage): Promise<{ id: string; contactId: string }> {
  const [dialog] = await tx`select id from dialogs where id = ${m.dialogId} for update`;
  if (!dialog) throw missing('Такого диалога нет');
  const contactId = m.contactId ?? (await replyContact(tx, m.dialogId, m.requestId ?? null));
  if (!contactId) throw nowhere('Ответить некуда: ни один канал этого клиента не принимает сообщения');
  const [contact] = await tx`select * from contacts where id = ${contactId} and dialog_id = ${m.dialogId}`;
  if (!contact) throw bad('Этот адрес не из диалога с клиентом');
  const channel = channels.get(contact.channel);
  if (!channel?.send) throw nowhere(tr('Через канал «{name}» отвечать нельзя', { name: channel ? tr(channel.name) : contact.channel }));
  const text = clean(m.text, 100_000);
  const files = [...new Set(m.files ?? [])];
  if (!text && !files.length) throw bad('Напишите сообщение');
  const sealed = m.sealed ? clean(m.sealed, 100_000) : null;
  if (Math.max(text.length, sealed?.length ?? 0) > channel.limits.text) throw bad(tr('Сообщение слишком длинное для канала «{name}»: не больше {n} {n|знака|знаков|знаков}', { name: tr(channel.name), n: channel.limits.text }));
  if (files.length > channel.limits.files) throw bad(tr('К сообщению в канале «{name}» можно приложить не больше {n} {n|файла|файлов|файлов}', { name: tr(channel.name), n: channel.limits.files }));
  if (files.length) {
    const inner = await tx`select 1 from talk_files where file_id = any(${files}::uuid[]) and own limit 1`;
    if (inner.length) throw bad('Этот файл из внутреннего обсуждения. Если клиенту можно его видеть, загрузите файл заново');
    const found = await tx<{ name: string; size: number }[]>`select name, size from files where id = any(${files}::uuid[])`;
    if (found.length < files.length) throw bad('Одного из файлов больше нет. Загрузите его заново');
    const big = found.find((f) => f.size > channel.limits.fileSize);
    if (big) throw bad(tr('Файл «{file}» слишком большой для канала «{name}»', { file: big.name, name: tr(channel.name) }));
  }
  if (m.replyTo) {
    const [quoted] = await tx`select 1 from client_messages where id = ${m.replyTo} and dialog_id = ${m.dialogId}`;
    if (!quoted) throw bad('Сообщения, на которое вы отвечаете, в этом диалоге нет');
  }
  const [saved] = await tx<{ id: string }[]>`insert into client_messages ${tx({
    dialog_id: m.dialogId, contact_id: contactId, incoming: false, text, user_id: m.userId, request_id: m.requestId ?? (await answeredRequest(tx, m.dialogId, contact as never, m.replyTo ?? null)), step_id: m.stepId ?? null, reply_to: m.replyTo ?? null, status: 'queued', meta: tx.json((m.meta ?? {}) as never),
  })} returning id`;
  if (sealed) await tx`insert into sealed_messages (message_id, value) values (${saved.id}, ${sealSecret(sealed)})`;
  await keepFiles(tx, saved.id, files);
  await tx`update dialogs set status = 'open', waiting_since = null, last_at = now(), last_out = true, last_text = ${brief(text, files.length, false)} where id = ${m.dialogId}`;
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialogId}` });
  return { id: saved.id, contactId };
}
/** Отправить ещё раз то, что не ушло. Решает человек: сообщение могло дойти. */
export async function retryMessage(tx: Db, id: string): Promise<void> {
  const [m] = await tx`update client_messages set status = 'queued', error = null, attempts = 0, next_at = now() where id = ${id} and status = 'failed' and not incoming returning dialog_id`;
  if (!m) throw bad('Повторить можно только сообщение, которое не ушло');
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
}

const RANK = ['queued', 'sending', 'failed', 'sent', 'delivered', 'read'];
/** Канал узнал судьбу сообщения. false: такого сообщения нет. Статус не идёт назад: «прочитано» не станет «доставлено». */
export async function setStatus(tx: Db, s: { channel: string; account?: string; address?: string; externalId: string; status: 'sent' | 'delivered' | 'read' | 'failed'; error?: string }): Promise<boolean> {
  const [m] = await tx`select m.id, m.status, m.dialog_id from client_messages m join contacts c on c.id = m.contact_id
    where c.channel = ${s.channel} and m.external_id = ${s.externalId} and not m.incoming ${s.account === undefined ? tx`` : tx`and c.account = ${s.account}`}
      ${s.address === undefined ? tx`` : tx`and c.address = ${plainAddress(channels.get(s.channel)?.address ?? 'id', s.address, await loadPhoneRule(tx))}`} order by m.at desc limit 1 for update of m`;
  if (!m) return false;
  const back = s.status === 'failed' ? ['delivered', 'read'].includes(m.status) : RANK.indexOf(s.status) <= RANK.indexOf(m.status);
  if (back) return true;
  await tx`update client_messages set status = ${s.status}, error = ${s.status === 'failed' ? clean(s.error, 500) || tr('Канал не доставил сообщение') : null} where id = ${m.id}`;
  if (s.status === 'failed') await emit(tx, 'client_failed', { messageId: m.id });
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
  return true;
}

/** Отдаёт сообщение каналу. Другого способа вызвать send нет: в пробной копии канал ничего не отправляет. */
export async function sendVia(db: Db, channel: Channel, m: Outgoing, contactId: string): Promise<Sent> {
  return outside<Sent>(db, async () => {
    // Вместо секрета здесь точки, как и в переписке.
    const [own] = await db<{ text: string }[]>`select text from client_messages where id = ${m.id}`;
    const subject = Object.values(m.meta).map((x) => (typeof x === 'object' && x !== null && 'subject' in x ? String(x.subject) : '')).find(Boolean);
    return {
      kind: 'message', to: [m.name, m.address].filter(Boolean).join(', '), title: [tr(channel.name), subject].filter(Boolean).join(': '),
      body: [own?.text ?? m.text, ...m.files.map((f) => tr('Файл: {name}', { name: f.name }))].filter(Boolean).join('\n'), requestId: m.requestId, contactId,
    };
  }, async () => (await channel.send!(m)) ?? {}, () => ({ externalId: `copy-${m.id}`, status: 'delivered' }));
}

const AT_ONCE = 8;
const TIMEOUT = 90_000;
/** Паузы между попытками, в секундах. После последней сообщение считается неотправленным. */
const PAUSES = [5, 30, 120, 600, 1800];
const busy = new Map<string, Promise<void>>();
/** Ждёт начатые отправки: нужна тестам и остановке сервера. */
export const channelsIdle = async (): Promise<void> => void (await Promise.all(busy.values()));

async function deliver(sql: Sql, id: string): Promise<void> {
  // Отметка ставится до отправки: второй процесс сервера это сообщение уже не возьмёт.
  const [m] = await sql`with x as (select id from client_messages where id = ${id} and status = 'queued' and next_at <= now() for update skip locked)
    update client_messages m set status = 'sending', attempts = attempts + 1, next_at = now() + interval '3 minutes' from x where m.id = x.id returning m.*`;
  if (!m) return;
  const [c] = await sql`select * from contacts where id = ${m.contact_id}`;
  const channel = channels.get(c.channel);
  let sent: Sent = {};
  let failure: { text: string; pause: number | null; free: boolean } | null = null;
  try {
    if (!channel?.send) throw new ChannelError(tr('Канал отключён'), { fatal: true });
    const files = await sql`select f.id, f.name, f.mime, f.size, f.path from client_files x join files f on f.id = x.file_id where x.message_id = ${id} order by x.position`;
    const [quoted] = m.reply_to ? await sql`select external_id from client_messages where id = ${m.reply_to}` : [];
    const [last] = await sql`select external_id, meta from client_messages where contact_id = ${m.contact_id} and incoming and kind = 'text'
      order by id = ${m.reply_to} desc nulls last, request_id = ${m.request_id} desc nulls last, at desc limit 1`;
    const [hidden] = await sql<{ value: Buffer }[]>`select value from sealed_messages where message_id = ${id}`;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => {
      timer = setTimeout(() => no(new ChannelError(tr('Канал не ответил вовремя, и неизвестно, дошло ли сообщение. Проверьте и нажмите «Повторить»'), { fatal: true })), TIMEOUT);
    });
    sent = await Promise.race([late, sendVia(sql, channel, {
      id, address: c.address, account: c.account, name: c.name, text: hidden ? openSecret(hidden.value) : m.text, replyTo: quoted?.external_id ?? null, last: last ? { externalId: last.external_id, meta: last.meta } : null, meta: m.meta, requestId: m.request_id, userId: m.user_id,
      files: files.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, open: () => createReadStream(resolve(config.dataDir, 'files', f.path)) })),
    }, c.id)]).finally(() => clearTimeout(timer));
  } catch (e) {
    const known = e instanceof ChannelError ? e : null;
    if (!known) console.error(tr('Канал {channel}:', { channel: c.channel }), e);
    const pause = known?.fatal ? null : (known?.retryAfter ?? PAUSES[m.attempts - 1] ?? null);
    failure = { text: known?.message ?? tr('Нет связи с каналом'), pause, free: known?.retryAfter != null };
  }
  await sql.begin(async (tx) => {
    if (!failure) {
      await tx`update client_messages set status = ${sent.status ?? 'sent'}, external_id = ${sent.externalId ?? null}, error = null where id = ${id} and status = 'sending'`;
      await tx`delete from sealed_messages where message_id = ${id}`;
      if (m.step_id && (await tx`select 1 from timers where request_id = ${m.request_id} and step_id = ${m.step_id} and kind = 'sent' and done_at is null limit 1`).length) await emit(tx, 'client_sent', { messageId: id });
    }
    // Паузу назначил сам сервис: попытка не считается.
    else if (failure.pause !== null) await tx`update client_messages set status = 'queued', error = ${failure.text}, attempts = attempts - ${failure.free ? 1 : 0}, next_at = now() + make_interval(secs => ${failure.pause}) where id = ${id} and status = 'sending'`;
    else {
      await tx`update client_messages set status = 'failed', error = ${failure.text} where id = ${id} and status = 'sending'`;
      await emit(tx, 'client_failed', { messageId: id });
    }
    await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
  });
}

/** Начинает отправку и сразу отпускает очередь событий: медленный канал не задерживает остальную работу. */
export async function channelTick(sql: Sql): Promise<void> {
  // Отметка и событие пишутся вместе: сервер мог упасть между ними, и заявка ждала бы судьбы сообщения вечно.
  await sql.begin(async (tx) => {
    const lost = await tx<{ id: string }[]>`update client_messages set status = 'failed', error = ${tr('Связь прервалась во время отправки, и неизвестно, дошло ли сообщение. Проверьте и нажмите «Повторить»')}
      where status = 'sending' and next_at < now() and id <> all(${[...busy.keys()]}::uuid[]) returning id`;
    for (const { id } of lost) await emit(tx, 'client_failed', { messageId: id });
  });
  const room = AT_ONCE - busy.size;
  if (room <= 0) return;
  // Сообщения одному адресу уходят по порядку: следующее ждёт, пока решится судьба прошлого.
  const due = await sql<{ id: string }[]>`select m.id from client_messages m where m.status = 'queued' and m.next_at <= now() and m.id <> all(${[...busy.keys()]}::uuid[])
    and not exists (select 1 from client_messages x where x.contact_id = m.contact_id and x.status in ('queued', 'sending') and x.id < m.id) order by m.next_at limit ${room}`;
  for (const { id } of due) {
    const work = deliver(sql, id)
      .catch((e) => console.error(tr('Отправка клиенту:'), e))
      .finally(() => busy.delete(id));
    busy.set(id, work);
  }
}
