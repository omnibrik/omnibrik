// Приём писем. Ящик в каждый момент читает один процесс сервера: он держит аренду в базе и продлевает её, пока читает.
// Место чтения сдвигается в одной транзакции с самим письмом, поэтому обрыв ничего не теряет и не повторяет.
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ImapFlow } from 'imapflow';
import { phrase, tr } from '@crm/shared/i18n';
import type { Json } from '@crm/shared/fields';
import { config } from '../../config.ts';
import { isClosed, tellAdmins } from '../../core/accounts.ts';
import { receive, setStatus } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { emit } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { storeFile } from '../bases/files.ts';
import { atomic, isBroken } from '../engine/run.ts';
import { accessOf, boxFailed, type Mailbox } from './boxes.ts';
import { explain, MAX_LETTER, openImap } from './net.ts';
import { LETTER_SUBJECT, optOut, tokenIn } from './optout.ts';
import { fromOurId, imageKind, parseLetter, type Letter } from './parse.ts';
import { keepPhrase } from '../../core/lang.ts';

/** Секунд между проверками. Обычно сервер сам говорит о новом письме раньше. */
const EVERY = 30;
const LEASE = 90;
const PORTION = 50;
const AT_ONCE = 4;
/** Сколько отдельных сбоев связи подряд считать поломкой ящика. */
const FAILS = 5;


/** Аренду забрал другой процесс: письмо прочитает он. */
class Lost extends Error {}
/** Пропала наша база, а не почта: ящик ни при чём. */
class NoBase extends Error {}

// ——— Соединения ———

interface Link {
  key: string;
  client: ImapFlow;
  used: number;
}
const links = new Map<string, Link>();
const keyOf = (b: Mailbox) => JSON.stringify([b.imap, b.login, b.secret?.toString('base64')]);
export function dropLink(id: string): void {
  links.get(id)?.client.close();
  links.delete(id);
}
/** Соединение живёт между проверками: частый вход почтовые сервисы считают подозрительным. */
async function linkOf(sql: Sql, b: Mailbox): Promise<ImapFlow> {
  const old = links.get(b.id);
  if (old?.client.usable && old.key === keyOf(b)) {
    old.used = Date.now();
    return old.client;
  }
  dropLink(b.id);
  const client = await openImap(b.imap!, accessOf(b));
  client.on('exists', () => void sql`update mailboxes set next_read_at = now() where id = ${b.id} and lease is null and fails = 0`.catch(() => {}));
  links.set(b.id, { key: keyOf(b), client, used: Date.now() });
  return client;
}

// ——— Одно письмо ———

/** Файлы сохраняются до транзакции: если она отменится, их через сутки уберёт общая уборка. */
async function keepFiles(sql: Sql, l: Letter): Promise<{ files: string[]; inline: Record<string, string>; notes: string[] }> {
  const out = { files: [] as string[], inline: {} as Record<string, string>, notes: [...l.notes] };
  for (const f of l.files) {
    const inside = f.cid && l.html?.includes(`cid:${f.cid}`) && imageKind(f.body);
    try {
      const { id } = await storeFile(sql, { name: f.name, mime: f.cid ? (imageKind(f.body) ?? 'application/octet-stream') : f.mime, body: Readable.from([f.body]) }, null);
      if (inside) out.inline[f.cid!] = id;
      else out.files.push(id);
    } catch (e) {
      if (isBroken(e)) throw e;
      console.error(tr('Вложение письма:'), e);
      out.notes.push(tr('Файл «{name}» не сохранился, смотрите его в почте', { name: f.name }));
    }
  }
  return out;
}

/** Два робота отвечают друг другу без остановки, и ни один об этом не предупреждает. */
async function isLoop(tx: Db, b: Mailbox, address: string): Promise<boolean> {
  const most = await choiceOf(tx, 'mailLoop');
  if (most === null) return false;
  const [c] = await tx<{ ins: number; outs: number }[]>`select count(*) filter (where m.incoming) as ins, count(*) filter (where not m.incoming and m.user_id is null) as outs
    from client_messages m join contacts c on c.id = m.contact_id where c.channel = 'mail' and c.account = ${b.id} and c.address = ${address} and m.created_at > now() - interval '1 hour'`;
  return c.ins >= most && c.outs >= most;
}

async function accept(tx: Db, b: Mailbox, l: Letter, kept: Awaited<ReturnType<typeof keepFiles>>): Promise<void> {
  if (l.bounce) {
    // Задержка это ещё не отказ: сервер попробует снова и сообщит, чем кончилось.
    if (l.bounce.final) await setStatus(tx, { channel: 'mail', externalId: l.bounce.messageId, status: 'failed', error: tr('Письмо не доставлено. Ответ почтового сервера: {text}', { text: l.bounce.text || tr('без объяснения') }) });
    return;
  }
  // Недоставка письма, которое отправляли мимо CRM.
  if (/^(mailer-daemon|postmaster)@/.test(l.from)) return;
  const token = tokenIn(l.subject);
  if (token && l.subject.trim().startsWith(LETTER_SUBJECT) && (await optOut(tx, token, 'letter', b.id))) return;
  // Письмо самой себе: копия своего же письма или переписка двух наших ящиков.
  if (fromOurId(l.messageId) || (await tx`select 1 from mailboxes where address = ${l.from} and archived_at is null`).length) return;

  const writer = l.writer ?? ((await isLoop(tx, b, l.from)) ? 'reply' : null);
  const doubt = l.trust === 'failed';
  const full = !!l.html || l.full !== l.text || Object.keys(kept.inline).length > 0 || kept.notes.length > 0;
  const refs = [...l.replyTo].reverse().slice(-10);
  const { messageId, dialogId, repeated } = await receive(tx, {
    channel: 'mail', account: b.id, address: l.from, name: l.name, text: l.text || (kept.files.length ? '' : l.subject || tr('(Пустое письмо)')), files: kept.files, externalId: l.messageId, ...(l.at ? { at: l.at } : {}), replyTo: l.replyTo,
    ...(l.trust === 'passed' ? { confirmed: { email: l.from } } : { unsure: true }), auto: !!writer, apart: isClosed(b), meta: { mail: { subject: l.subject, full, doubt, writer, refs } satisfies Record<string, Json> },
  });
  if (repeated) return;
  await tx`insert into mail_letters ${tx({ message_id: messageId, mailbox_id: b.id, sender: l.from, recipients: l.to, copies: l.cc, text: l.full, html: l.html, inline: tx.json(kept.inline), notes: tx.json(kept.notes) })}`;
  const inside = Object.values(kept.inline);
  if (inside.length) await tx`update files set used_at = now() where id = any(${inside}::uuid[])`;

  // Процесс написал не клиенту заявки, а другому человеку: его ответа в переписке заявки нет, поэтому он виден в её истории.
  const [r] = await tx<{ id: string; dialog_id: string | null }[]>`select r.id, r.dialog_id from client_messages m join requests r on r.id = m.request_id where m.id = ${messageId}`;
  if (r && r.dialog_id !== dialogId) {
    const text = tr('Ответ на письмо, {address}: {text}', { address: l.from, text: (l.text || l.subject).slice(0, 1500) });
    await tx`insert into request_log (request_id, kind, text, phrase) values (${r.id}, 'reply', ${text}, ${keepPhrase(tx, text)})`;
    await emit(tx, 'push', { userIds: 'all', topic: `request:${r.id}` });
  }
}

/** Сдвигает место чтения и записывает письмо одной транзакцией. uid null: место пока не двигать. */
async function take(sql: Sql, b: Mailbox, lease: string, uid: number | null, letter: Letter | null): Promise<void> {
  const seen = letter && (await sql`select 1 from mail_seen where mailbox_id = ${b.id} and mark = ${letter.mark}`).length > 0;
  const kept = letter && !seen ? await keepFiles(sql, letter) : null;
  await atomic(sql, async (tx) => {
    const [mine] = await tx`update mailboxes set last_uid = ${uid ?? tx`last_uid`}, lease_until = now() + make_interval(secs => ${LEASE}) where id = ${b.id} and lease = ${lease} and archived_at is null returning 1 as ok`;
    if (!mine) throw new Lost();
    if (!letter || !kept) return;
    const [fresh] = await tx`insert into mail_seen (mailbox_id, mark) values (${b.id}, ${letter.mark}) on conflict do nothing returning 1 as ok`;
    if (fresh) await accept(tx, b, letter, kept);
  });
}

async function takeUid(sql: Sql, client: ImapFlow, b: Mailbox, lease: string, uid: number, move: boolean): Promise<void> {
  const at = { uid: true };
  const info = await client.fetchOne(String(uid), { size: true }, at);
  // Письмо удалили, пока до него дошла очередь.
  if (!info) return take(sql, b, lease, move ? uid : null, null);
  const headers = async (why: string): Promise<Letter | null> => {
    const m = await client.fetchOne(String(uid), { headers: true }, at);
    const letter = m && m.headers ? await parseLetter(Buffer.concat([m.headers, Buffer.from('\r\n')]), b.checker) : null;
    return letter && { ...letter, text: why, full: '', html: null, files: [], notes: [why] };
  };
  let letter: Letter | null;
  if ((info.size ?? 0) > MAX_LETTER) letter = await headers(tr('Письмо больше {n} МБ, поэтому осталось в почте. Откройте его там', { n: MAX_LETTER / 1024 / 1024 }));
  else {
    const m = await client.fetchOne(String(uid), { source: true }, at);
    if (!m || !m.source) return take(sql, b, lease, move ? uid : null, null);
    letter = await parseLetter(m.source, b.checker).catch((e) => {
      console.error(tr('Почта, ящик {id}: письмо {uid} не разобралось:', { id: b.id, uid }), e);
      return headers(tr('Письмо не удалось разобрать. Откройте его в почте'));
    });
  }
  try {
    await take(sql, b, lease, move ? uid : null, letter);
  } catch (e) {
    if (e instanceof Lost) throw e;
    if (isBroken(e)) throw new NoBase(e instanceof Error ? e.message : '');
    // Одно неудачное письмо не должно остановить весь ящик. О нём узнаёт администратор.
    console.error(tr('Почта, ящик {id}: письмо {uid} не записалось:', { id: b.id, uid }), e);
    await tellAdmins(sql, phrase('Письмо в ящике «{name}» не удалось сохранить. Откройте его в почте: {subject}', { name: b.name, subject: letter?.subject || '…' }), '/settings/mail');
    await take(sql, b, lease, move ? uid : null, null);
  }
}

// ——— Один ящик ———

/** Письма после смены нумерации ищем с запасом: уже разобранные узнаются по отпечатку. */
const since = (b: Mailbox) => new Date((b.read_at ?? new Date()).getTime() - 2 * 86_400_000);
/** Забирает новые письма. Возвращает, сколько разобрано; null: ящик сейчас читает другой процесс. */
export async function readBox(sql: Sql, id: string): Promise<number | null> {
  const lease = randomUUID();
  const [b] = await sql<Mailbox[]>`update mailboxes set lease = ${lease}, lease_until = now() + make_interval(secs => ${LEASE})
    where id = ${id} and archived_at is null and secret is not null and imap is not null and (lease_until is null or lease_until < now()) returning *`;
  if (!b) return null;
  const alive = setInterval(() => void sql`update mailboxes set lease_until = now() + make_interval(secs => ${LEASE}) where id = ${id} and lease = ${lease}`.catch(() => {}), (LEASE / 3) * 1000);
  let n = 0;
  let more = false;
  try {
    const client = await linkOf(sql, b);
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      const box = client.mailbox;
      if (!box) throw Object.assign(new Error('closed'), { code: 'NoConnection' });
      const validity = String(box.uidValidity);
      // Старую почту не трогаем: в работу идут письма, которые пришли после подключения.
      if (b.last_uid === null) await sql`update mailboxes set uid_validity = ${validity}, last_uid = ${box.uidNext - 1} where id = ${id} and lease = ${lease}`;
      else {
        const last = b.last_uid;
        const same = b.uid_validity === validity;
        const found = (await client.search(same ? { uid: `${last + 1}:*` } : { since: since(b) }, { uid: true })) || [];
        // «N:*» всегда возвращает последнее письмо, даже если его номер меньше N.
        const uids = found.filter((x) => !same || x > last).sort((x, y) => x - y);
        more = same && uids.length > PORTION;
        for (const uid of same ? uids.slice(0, PORTION) : uids) {
          await takeUid(sql, client, b, lease, uid, same);
          n++;
        }
        if (!same) await sql`update mailboxes set uid_validity = ${validity}, last_uid = ${box.uidNext - 1} where id = ${id} and lease = ${lease}`;
      }
    } finally {
      lock.release();
    }
    await sql`update mailboxes set status = case when fails > 0 or status = 'new' then 'ok' else status end, error = case when fails > 0 then null else error end, fails = 0, read_at = now(), lease = null, lease_until = null,
      next_read_at = now() + make_interval(secs => ${more ? 0 : EVERY}) where id = ${id} and lease = ${lease}`;
  } catch (e) {
    dropLink(id);
    if (e instanceof Lost) return n;
    if (e instanceof NoBase || (e as Error).name === 'PostgresError') {
      console.error(tr('Почта, ящик {id}:', { id }), e);
      await sql`update mailboxes set lease = null, lease_until = null, next_read_at = now() + interval '10 seconds' where id = ${id} and lease = ${lease}`.catch(() => {});
      return n;
    }
    const why = explain(e, { address: b.address, login: b.login, password: '' }, 'open');
    // Неверный пароль повторяем редко: после нескольких неудач подряд почта закрывает ящик на время.
    const pause = why.login ? 1800 : Math.min(EVERY * 2 ** b.fails, 900);
    const [still] = await sql`update mailboxes set fails = fails + 1, lease = null, lease_until = null, next_read_at = now() + make_interval(secs => ${pause}) where id = ${id} and lease = ${lease} returning 1 as ok`;
    if (still && (why.login || b.fails + 1 >= FAILS)) await boxFailed(sql, b, why.message);
  } finally {
    clearInterval(alive);
  }
  return n;
}

// ——— По расписанию ———

const busy = new Map<string, Promise<unknown>>();
/** Ждёт начатые проверки: нужна тестам и остановке сервера. */
export const readIdle = async (): Promise<void> => void (await Promise.all(busy.values()));
let cleaned = 0;
export async function mailTick(sql: Sql): Promise<void> {
  // Пробная копия чужие письма не забирает: их должна получить настоящая.
  if (config.sandbox) return;
  for (const [id, l] of links) if (!busy.has(id) && l.used < Date.now() - 300_000) dropLink(id);
  const room = AT_ONCE - busy.size;
  if (room > 0) {
    const due = await sql<{ id: string }[]>`select id from mailboxes where archived_at is null and secret is not null and imap is not null and next_read_at <= now() and (lease_until is null or lease_until < now())
      and id <> all(${[...busy.keys()]}::uuid[]) order by next_read_at limit ${room}`;
    for (const { id } of due) busy.set(id, readBox(sql, id).catch((e) => console.error(tr('Почта, ящик {id}:', { id }), e)).finally(() => busy.delete(id)));
  }
  if (cleaned > Date.now() - 3_600_000) return;
  cleaned = Date.now();
  // Отпечатки нужны, пока сервер мог сменить нумерацию: столько же, сколько ищем назад, с большим запасом.
  await sql`delete from mail_seen s using mailboxes b where b.id = s.mailbox_id and s.at < coalesce(b.read_at, now()) - interval '60 days'`;
  await sql`delete from mail_sent where at < now() - interval '2 days'`;
}
export async function closeRead(): Promise<void> {
  await readIdle();
  for (const id of [...links.keys()]) dropLink(id);
}
