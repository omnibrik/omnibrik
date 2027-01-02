// Что происходит с сообщением после отправки: правка, удаление, отклики, «прочитано» и «печатает», в обе стороны.
//   queueAct, queueRead   сделали мы: действие встаёт в очередь того же подключения и уходит в Channel.act
//   receiveAct            сделал клиент, или мы с телефона: канал рассказывает об этом сам
import type { Json } from '@crm/shared/fields';
import { mark, told, tr } from '@crm/shared/i18n';
import { textSize, type ActKind } from '@crm/shared/talk';
import { config } from '../config.ts';
import type { Db, Sql } from '../db.ts';
import { findAccount } from './accounts.ts';
import { begin, busyIds, ChannelError, failureOf, getChannel, inTime, keepFiles, offLimits, PAUSES, plainAddress, standing, tooOld, type Channel, type Failure } from './channels.ts';
import { choiceOf } from './choices.ts';
import { bad, missing } from './errors.ts';
import { emit } from './events.ts';
import { outside } from './outside.ts';
import { loadPhoneRule } from './phones.ts';

export interface Act {
  kind: ActKind;
  /** Неповторимый номер действия: ключ от повторов. */
  id: string;
  /** id этого сообщения в CRM (Outgoing.id). Пусто у «печатает». */
  messageId: string;
  account: string;
  address: string;
  /** Номер сообщения в канале. У «прочитано» последнее сообщение клиента: всё до него тоже прочитано. null только у «печатает». */
  externalId: string | null;
  /** Чьё это сообщение: клиента или наше. */
  incoming: boolean;
  /** edit: новый текст. react: отклик, пусто значит снять. */
  text: string;
  /** То, что канал сам положил к этому сообщению. */
  meta: Record<string, Json>;
  userId: string | null;
}
const TITLES: Record<ActKind, string> = { edit: mark('Правка сообщения'), remove: mark('Удаление сообщения'), react: mark('Отклик на сообщение'), read: mark('Отметка «прочитано»'), typing: mark('Отметка «печатает»') };

const pushDialog = (tx: Db, dialogId: string) => emit(tx, 'push', { userIds: 'all', topic: `inbox:${dialogId}` });

// ——— Мы ———

/** Умеет ли канал это и не вышел ли срок. at: когда сообщение отправлено. */
export function actInTime(channel: Channel | undefined, kind: ActKind, at: Date): boolean {
  const minutes = channel?.act ? channel.acts?.[kind] : undefined;
  return minutes !== undefined && (minutes === 0 || at.getTime() > Date.now() - minutes * 60_000);
}
/** Сервис больше не даст исправить это сообщение. done: сколько правок уже дошло. */
export const editsOver = (channel: Channel | undefined, done: number): boolean => channel?.edits !== undefined && done >= channel.edits;
/** Сколько правок сообщения уже дошло. m: таблица client_messages. */
export const editsDone = (db: Db) => db`(select count(*)::int from client_acts x where x.message_id = m.id and x.kind = 'edit' and x.status = 'done')`;
/** Права проверяет тот, кто зовёт. Прежнее такое же действие, которое ещё не ушло, заменяется. */
export async function queueAct(tx: Db, o: { messageId: string; kind: 'edit' | 'remove' | 'react'; value?: string; userId: string | null; /** Просит программа или ИИ-агент. */ robot?: boolean }): Promise<void> {
  const [m] = await tx`select m.id, m.at, m.dialog_id, m.contact_id, m.text, m.removed_at, m.react_out, c.channel, c.account, ${editsDone(tx)} as edits from client_messages m join contacts c on c.id = m.contact_id where m.id = ${o.messageId} for update of m`;
  if (!m) throw missing('Такого сообщения нет');
  if (m.removed_at) throw bad('Этого сообщения у клиента уже нет');
  const channel = getChannel(m.channel);
  const name = channel ? tr(channel.name) : m.channel;
  if (!channel?.act || channel.acts?.[o.kind] === undefined) throw bad(tr('Канал «{name}» этого не умеет', { name }));
  if (!actInTime(channel, o.kind, m.at)) throw bad(tr('Прошло слишком много времени: «{name}» этого уже не примет', { name }));
  if (o.kind === 'edit' && editsOver(channel, m.edits)) throw bad(tr('Это сообщение уже исправляли {n} {n|раз|раза|раз}: больше «{name}» не даёт', { name, n: m.edits }));
  const shut = offLimits(channel);
  if (shut !== null) throw bad(shut);
  const a = await findAccount(tx, m.channel, m.account);
  if (a?.archived_at) throw bad(tr('Подключение «{name}» отключено, и писать через него нельзя', { name: a.name }));
  if (o.robot && channel.oneByOne && !a?.robots) throw bad(tr('Процессам и программам нельзя писать через «{name}». Разрешить это может администратор в «Настройках», «Каналы»', { name }));
  const value = o.value ?? '';
  if (o.kind === 'edit' && textSize(value) > channel.limits.text) throw bad(tr('Сообщение слишком длинное для канала «{name}»: не больше {n} {n|знака|знаков|знаков}', { name, n: channel.limits.text }));
  await tx`delete from client_acts where message_id = ${m.id} and status in ('queued', 'failed') and kind = any(${o.kind === 'remove' ? ['remove', 'edit', 'react'] : [o.kind]})`;
  const [flying] = await tx`select 1 from client_acts where message_id = ${m.id} and kind = ${o.kind} and status = 'sending'`;
  // Нажали дважды или вернули как было.
  if (!flying && ((o.kind === 'edit' && value === m.text) || (o.kind === 'react' && value === (m.react_out ?? '')))) return pushDialog(tx, m.dialog_id);
  await tx`insert into client_acts (contact_id, message_id, kind, value, user_id) values (${m.contact_id}, ${m.id}, ${o.kind}, ${value}, ${o.userId})`;
  await pushDialog(tx, m.dialog_id);
}
/** Клиент увидит, что его сообщения прочитаны. Канал этого не умеет или новых сообщений не было: ничего не делает. true: отметка поставлена в очередь. */
export async function queueRead(tx: Db, contactId: string, userId: string | null): Promise<boolean> {
  const [c] = await tx`select id, channel, read_id from contacts where id = ${contactId}`;
  const channel = c && getChannel(c.channel);
  if (!channel?.act || channel.acts?.read === undefined) return false;
  const [last] = await tx<{ id: string }[]>`select id from client_messages where contact_id = ${contactId} and incoming and external_id is not null order by at desc, id desc limit 1`;
  if (!last || last.id === c.read_id) return false;
  await tx`delete from client_acts where contact_id = ${contactId} and kind = 'read' and status = 'queued'`;
  await tx`insert into client_acts (contact_id, message_id, kind, user_id) values (${contactId}, ${last.id}, 'read', ${userId})`;
  await tx`update contacts set read_id = ${last.id} where id = ${contactId}`;
  return true;
}

/** Другого способа вызвать act нет: в пробной копии канал ничего не делает. */
const actVia = (db: Db, channel: Channel, a: Act, contactId: string, name: string): Promise<void> =>
  outside<void>(db, () => ({ kind: 'message', to: [name, a.address].filter(Boolean).join(', '), title: `${tr(channel.name)}: ${tr(TITLES[a.kind])}`, body: a.text, contactId }), () => channel.act!(a), () => {});

const typed = new Map<string, number>();
/** Сервисы показывают «печатает» около пяти секунд. Не чаще этого и повторяем. */
const TYPING = 4000;
/** «Печатает» нужно сейчас или никогда, поэтому идёт мимо очереди, а сбой никого не беспокоит. */
export function sendTyping(sql: Db, c: { id: string; channel: string; account: string; address: string }, userId: string): void {
  const channel = getChannel(c.channel);
  if (config.sandbox || !channel?.act || channel.acts?.typing === undefined || (typed.get(c.id) ?? 0) > Date.now() - TYPING) return;
  if (typed.size > 5000) typed.clear();
  typed.set(c.id, Date.now());
  const { act } = channel;
  void (async () => {
    if ((await standing(sql, c)) === null) await inTime(act({ kind: 'typing', id: crypto.randomUUID(), messageId: '', account: c.account, address: c.address, externalId: null, incoming: false, text: '', meta: {}, userId }), () => new ChannelError(''));
  })().catch(() => {});
}

async function deliverAct(sql: Sql, id: string): Promise<void> {
  const [a] = await sql`with x as (select id from client_acts where id = ${id} and status = 'queued' and next_at <= now() for update skip locked)
    update client_acts a set status = 'sending', attempts = attempts + 1, next_at = now() + interval '3 minutes' from x where a.id = x.id returning a.*`;
  if (!a) return;
  const [m] = await sql`select m.dialog_id, m.external_id, m.incoming, m.meta, m.at, c.channel, c.account, c.address, c.name from client_messages m join contacts c on c.id = m.contact_id where m.id = ${a.message_id}`;
  if (!m) return;
  const channel = getChannel(m.channel);
  let failure: Failure | null = null;
  try {
    if (!channel?.act) throw new ChannelError(tr('Канал отключён'), { fatal: true });
    // Причина отказа, которая была раньше, остаётся на экране.
    if (await tooOld(sql, a.created_at)) throw new ChannelError(a.why ? tr(a.why.text, a.why.params) : (a.error ?? tr('Нет связи с каналом')), { fatal: true });
    const account = await findAccount(sql, m.channel, m.account);
    if (account?.archived_at) throw new ChannelError(tr('Подключение «{name}» отключено, и писать через него нельзя', { name: account.name }), { fatal: true });
    if (!m.external_id) throw new ChannelError(tr('Сообщение ещё не дошло до канала'), { fatal: true });
    await inTime(actVia(sql, channel, { kind: a.kind, id, messageId: a.message_id, account: m.account, address: m.address, externalId: m.external_id, incoming: m.incoming, text: a.value, meta: m.meta, userId: a.user_id }, a.contact_id, m.name),
      () => new ChannelError(tr('Канал не ответил вовремя')));
  } catch (e) {
    // Правка и удаление, в отличие от самого сообщения, повтора не боятся: клиент увидит одно и то же.
    failure = failureOf(e, m.channel, a.attempts);
  }
  await sql.begin(async (tx) => {
    if (failure) {
      await tx`update client_acts set status = ${failure.pause === null ? 'failed' : 'queued'}, error = ${failure.text}, why = ${tx.json(failure.why as never)}, attempts = attempts - ${failure.free ? 1 : 0}, next_at = now() + make_interval(secs => ${failure.pause ?? 0}) where id = ${id} and status = 'sending'`;
    } else {
      const [mine] = await tx`update client_acts set status = 'done', error = null where id = ${id} and status = 'sending' returning 1 as ok`;
      if (mine && a.kind === 'edit') await rewrite(tx, a.message_id, a.value, new Date());
      if (mine && a.kind === 'remove') await erase(tx, a.message_id, new Date(), false);
      if (mine && a.kind === 'react') await tx`update client_messages set react_out = ${a.value || null} where id = ${a.message_id}`;
    }
    if (a.kind !== 'read') await pushDialog(tx, m.dialog_id);
  });
}

/** Вторая половина channelTick: действия идут в очереди своего подключения, после самого сообщения и по порядку. */
export async function deliverActs(sql: Sql): Promise<void> {
  // Сервер остановился посреди действия: повторить его безопасно.
  await sql`update client_acts set status = case when attempts > ${PAUSES.length} then 'failed' else 'queued' end, error = ${tr('Нет связи с каналом')}, why = null, next_at = now() where status = 'sending' and next_at < now() and id <> all(${busyIds()}::uuid[])`;
  const due = await sql<{ id: string; channel: string; account: string }[]>`select a.id, c.channel, c.account from client_acts a join contacts c on c.id = a.contact_id join client_messages m on m.id = a.message_id
    where a.status = 'queued' and a.next_at <= now() and a.id <> all(${busyIds()}::uuid[]) and m.status not in ('queued', 'sending')
      and not exists (select 1 from client_acts x where x.message_id = a.message_id and x.status in ('queued', 'sending') and x.id < a.id) order by a.next_at, a.id limit 100`;
  for (const list of Map.groupBy(due, (x) => JSON.stringify([x.channel, x.account])).values()) {
    const why = await standing(sql, list[0]);
    if (why === null) for (const a of list) begin(a.id, a, () => deliverAct(sql, a.id));
    else await sql`update client_acts set error = ${told(why)}, why = ${sql.json(why as never)}, next_at = now() + interval '15 seconds', status = case when created_at < now() - make_interval(hours => ${await choiceOf(sql, 'holdHours')}) then 'failed' else 'queued' end where id = any(${list.map((x) => x.id)}::uuid[]) and status = 'queued'`;
  }
  // Сделанное хранить незачем: итог записан в самом сообщении.
  await sql`delete from client_acts where status = 'done' and next_at < now() - interval '1 day'`;
}

// ——— Итог в переписке ———

/** Если это последнее сообщение диалога, список «Входящих» показывает его начало. */
const shownLast = (tx: Db, id: string, text: string) => tx`update dialogs d set last_text = ${text} from client_messages m where m.id = ${id} and d.id = m.dialog_id
  and not exists (select 1 from client_messages x where x.dialog_id = d.id and (x.at, x.id) > (m.at, m.id))`;
async function rewrite(tx: Db, id: string, text: string, at: Date | null): Promise<void> {
  await tx`update client_messages set text = ${text}, edited_at = ${at} where id = ${id}`;
  await shownLast(tx, id, text.replace(/\s+/g, ' ').slice(0, 200));
}
/** wipe: стереть и у себя текст с файлами, а не только отметить. timer: исчезло само, и в переписке это видно. */
async function erase(tx: Db, id: string, at: Date, wipe: boolean | 'timer'): Promise<void> {
  await tx`update client_messages set removed_at = ${at} ${wipe ? tx`, text = '', meta = ${tx.json(wipe === 'timer' ? { hidden: 'timer' } : {})}` : tx``} where id = ${id}`;
  await shownLast(tx, id, tr('Сообщение удалено'));
  if (!wipe) return;
  const requests = (await tx<{ id: string }[]>`select r.id from requests r join client_messages m on m.id = ${id} and (r.dialog_id = m.dialog_id or r.id = m.request_id)`).map((r) => r.id);
  await letGo(tx, (await tx<{ file_id: string }[]>`delete from client_files where message_id = ${id} returning file_id`).map((f) => f.file_id), requests);
}
/** Файл, который уже взяла заявка или строка, остаётся им. Остальное уберёт обычная уборка файлов. */
async function letGo(tx: Db, files: string[], requests: string[]): Promise<void> {
  if (files.length) await tx`update files f set used_at = null, created_at = least(created_at, now() - interval '2 days') where f.id = any(${files}::uuid[]) and not exists (select 1 from file_links x where x.file_id = f.id) and not exists (select 1 from client_files x where x.file_id = f.id)
    and not exists (select 1 from talk_files x where x.file_id = f.id) and not exists (select 1 from requests r where r.id = any(${requests}::uuid[]) and strpos(r.steps::text, f.id::text) > 0)`;
}
/** Человек решил, что этой переписке здесь не место: адрес и всё, что через него писали, стираются совсем. Диалог остаётся, только если в нём есть другие адреса. */
export async function forgetContact(tx: Db, id: string): Promise<void> {
  const [c] = await tx<{ dialog_id: string }[]>`select dialog_id from contacts where id = ${id}`;
  if (!c) return;
  await tx`select 1 from dialogs where id = ${c.dialog_id} for update`;
  const requests = (await tx<{ id: string }[]>`select id from requests where dialog_id = ${c.dialog_id} or id in (select request_id from client_messages where contact_id = ${id})`).map((r) => r.id);
  const files = (await tx<{ file_id: string }[]>`delete from client_files x using client_messages m where m.id = x.message_id and m.contact_id = ${id} returning x.file_id`).map((f) => f.file_id);
  await tx`delete from contacts where id = ${id}`;
  await letGo(tx, files, requests);
  const [left] = await tx`select 1 from contacts where dialog_id = ${c.dialog_id} limit 1`;
  if (!left) {
    await tx`delete from dialogs where id = ${c.dialog_id}`;
    // «Написал клиент: Мария»: имя стёртого человека не должно остаться и в колокольчике.
    const told = await tx<{ user_id: string }[]>`delete from notifications where link = ${`/inbox/${c.dialog_id}`} returning user_id`;
    if (told.length) await emit(tx, 'push', { userIds: [...new Set(told.map((n) => n.user_id))], topic: 'notifications' });
  } else await tx`update dialogs d set last_text = coalesce(left(regexp_replace(m.text, '\\s+', ' ', 'g'), 200), ''), last_at = coalesce(m.at, d.last_at), last_out = coalesce(not m.incoming, d.last_out),
      waiting_since = case when d.waiting_since is null then null else (select min(x.at) from client_messages x where x.dialog_id = d.id and x.incoming and x.removed_at is null and x.created_at >= d.waiting_since) end
    from (select 1) one left join lateral (select text, at, incoming from client_messages where dialog_id = ${c.dialog_id} order by at desc, id desc limit 1) m on true where d.id = ${c.dialog_id}`;
  await pushDialog(tx, c.dialog_id);
}

// ——— Клиент ———

export interface IncomingAct {
  channel: string;
  account?: string;
  address: string;
  kind: 'edit' | 'remove' | 'react' | 'typing';
  /** Номер сообщения в канале. Не нужен только для «печатает». */
  externalId?: string;
  /** edit: новый текст. react: отклик, пусто значит сняли. */
  text?: string;
  at?: Date | string;
  /** Сделали мы, но мимо CRM: например, на телефоне. Клиент меняет только свои сообщения, мы только свои. */
  out?: boolean;
  /** Сообщение исчезло по таймеру сервиса: стираем и у себя, что бы ни решила компания. */
  wipe?: boolean;
  /** edit: это не правка. Сервис не сразу смог открыть сообщение, и вместо него стояла заглушка. */
  reveal?: boolean;
  /** edit вместе с reveal: вложения, id из storeFile. */
  files?: string[];
}
/** false: такого сообщения у нас нет. Повтор и опоздавшая старая правка ничего не меняют. */
export async function receiveAct(tx: Db, a: IncomingAct): Promise<boolean> {
  const channel = getChannel(a.channel);
  if (!channel) throw bad(tr('Канала «{name}» нет. Сначала его нужно подключить', { name: a.channel }));
  const shut = offLimits(channel);
  if (shut !== null) throw bad(shut);
  const address = plainAddress(channel.address, a.address, await loadPhoneRule(tx));
  const [c] = await tx`select id, dialog_id from contacts where channel = ${a.channel} and account = ${a.account ?? ''} and address = ${address}`;
  if (!c) return false;
  if (a.kind === 'typing') {
    if (!a.out) await emit(tx, 'push', { userIds: 'all', topic: `typing:${c.dialog_id}` });
    return true;
  }
  const [m] = await tx`select * from client_messages where contact_id = ${c.id} and external_id = ${a.externalId ?? null} and kind = 'text' for update`;
  if (!m) return false;
  if (a.kind !== 'react' && !a.wipe && m.incoming === !!a.out) return false;
  if (m.removed_at) return true;
  const said = a.at === undefined ? new Date() : new Date(a.at);
  const at = Number.isNaN(said.getTime()) ? new Date() : said;
  const text = (a.text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (a.kind === 'edit' && a.reveal) {
    await keepFiles(tx, m.id, a.files ?? []);
    await tx`update client_messages set meta = meta - array['hidden', 'words'] where id = ${m.id}`;
    await rewrite(tx, m.id, text.slice(0, 50_000), m.edited_at);
  } else if (a.kind === 'edit') {
    if (m.text === text || (m.edited_at && m.edited_at > at)) return true;
    if (!text && !(await tx`select 1 from client_files where message_id = ${m.id} limit 1`).length) return true;
    await rewrite(tx, m.id, text.slice(0, 50_000), at);
  } else if (a.kind === 'react') {
    const emoji = text.slice(0, 40) || null;
    if ((a.out ? m.react_out : m.react_in) === emoji) return true;
    await tx`update client_messages set ${tx({ [a.out ? 'react_out' : 'react_in']: emoji })} where id = ${m.id}`;
  } else {
    await erase(tx, m.id, at, a.wipe ? 'timer' : (m.incoming && !(await choiceOf(tx, 'clientGone'))));
    // Клиент убрал всё, на что ждал ответа: отвечать больше не на что.
    await tx`update dialogs d set waiting_since = null where id = ${c.dialog_id} and waiting_since is not null
      and not exists (select 1 from client_messages x where x.dialog_id = d.id and x.incoming and x.removed_at is null and x.created_at >= d.waiting_since)`;
  }
  await pushDialog(tx, c.dialog_id);
  return true;
}
