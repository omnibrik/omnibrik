// Отправка: сборка письма, предел в час и канал «Почта».
import type { Readable } from 'node:stream';
import MailComposer from 'nodemailer/lib/mail-composer';
import { mark, tr } from '@crm/shared/i18n';
import { marksToHtml, marksToText, oneAddress, oneLine, plainToHtml } from '@crm/shared/mail';
import { config } from '../../config.ts';
import { ChannelError, registerChannel, type Outgoing, type Sent } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError } from '../../core/errors.ts';
import type { Db, Sql } from '../../db.ts';
import { accessOf, boxFailed, pickBox, type Mailbox } from './boxes.ts';
import { mailOf } from './meta.ts';
import { explain, MailError, sendMime } from './net.ts';
import { clickUrl, LETTER_SUBJECT, pageUrl, personOf } from './optout.ts';
import { ourId } from './parse.ts';

/** Все вложения вместе. Почтовые сервисы принимают письма до 25 МБ, а в письме файл занимает на треть больше места. */
export const MAX_FILES_SIZE = 18 * 1024 * 1024;

export interface Draft {
  to: string;
  subject: string;
  html: string;
  text: string;
  messageId: string;
  /** Письмо написала программа: чужая почта не ответит на него автоответом. */
  auto?: boolean;
  /** На какое письмо отвечаем и вся цепочка до него. */
  replyTo?: string | null;
  refs?: string[];
  /** Ссылка «Отписаться». */
  token?: string | null;
  /** Ящик, от которого отписывает ссылка. Пусто: от всех. */
  offBox?: string | null;
  files?: { name: string; mime: string; body: Readable | Buffer }[];
}
const WRAP = (body: string) => `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:16px;font:15px/1.5 -apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1d1d1f">${body}</body></html>`;
/** Тему, имена и адреса очищаем ещё раз прямо здесь: сюда сходятся все пути, и перевод строки не должен дойти до заголовков ни по одному из них. */
export async function buildLetter(b: Pick<Mailbox, 'address' | 'sender'>, d: Draft): Promise<Buffer> {
  const to = oneAddress(d.to);
  if (!to) throw new MailError(tr('Адрес получателя записан неверно'), { final: true });
  const foot = d.token ? { text: tr('Вы получаете это письмо, потому что согласились на рассылку.'), link: tr('Отписаться'), url: pageUrl(d.token, d.offBox) } : null;
  const refs = [...(d.refs ?? []), ...(d.replyTo ? [d.replyTo] : [])].filter((x) => /^<[^<>\s]{3,400}>$/.test(x));
  const headers: { key: string; value: string | { prepared: boolean; value: string } }[] = [];
  if (d.auto) headers.push({ key: 'Auto-Submitted', value: 'auto-generated' }, { key: 'X-Auto-Response-Suppress', value: 'All' });
  if (d.token) {
    headers.push({ key: 'List-Unsubscribe', value: { prepared: true, value: `<${clickUrl(d.token, d.offBox)}>, <mailto:${b.address}?subject=${LETTER_SUBJECT}%20${d.token}>` } });
    // Почтовые сервисы нажимают эту кнопку сами и только по https (RFC 8058).
    if (config.secureCookies) headers.push({ key: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' });
  }
  const mail = new MailComposer({
    from: { name: oneLine(b.sender, 100), address: b.address }, to, subject: oneLine(d.subject) || tr('Без темы'), messageId: d.messageId, date: new Date(),
    text: foot ? `${d.text}\n\n—\n${foot.text} ${foot.link}: ${foot.url}` : d.text,
    html: WRAP(foot ? `${d.html}\n<p style="margin:24px 0 0;padding-top:12px;border-top:1px solid #d9d9de;font-size:13px;color:#6b6b70">${foot.text} <a href="${foot.url}" style="color:#6b6b70">${foot.link}</a></p>` : d.html),
    ...(refs.length ? { inReplyTo: d.replyTo ?? undefined, references: refs.join(' ') } : {}), headers, attachments: (d.files ?? []).map((f) => ({ filename: oneLine(f.name, 200), contentType: f.mime, content: f.body })),
    // Письмо собирается только из того, что передано: ни файлов сервера, ни адресов в интернете.
    disableFileAccess: true, disableUrlAccess: true,
  });
  return mail.compile().build();
}

// ——— Предел в час ———

/**
 * Записывает отправку заранее: два процесса сервера вместе не превысят предел.
 * auto: письмо написала система, поэтому оно подождёт. Ответы сотрудников и коды входа уходят всегда, но тоже считаются.
 */
async function reserve(sql: Sql, b: Mailbox, auto: boolean): Promise<{ id: number } | { wait: number }> {
  return (await sql.begin(async (tx) => {
    if (auto) {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`mail:${b.id}`}, 2))`;
      const [x] = await tx<{ wait: number }[]>`select ceil(extract(epoch from at + interval '1 hour' - now()))::int as wait from mail_sent where mailbox_id = ${b.id} and at > now() - interval '1 hour' order by at desc offset ${b.hourly - 1} limit 1`;
      if (x) return { wait: Math.max(x.wait, 1) };
    }
    const [r] = await tx<{ id: number }[]>`insert into mail_sent (mailbox_id) values (${b.id}) returning id`;
    return { id: r.id };
  })) as { id: number } | { wait: number };
}

/** Отдаёт письмо почтовому серверу. Ошибка: MailError. wait: предел исчерпан, секунд до следующей попытки. */
export async function post(sql: Sql, b: Mailbox, to: string, mime: Buffer, auto: boolean): Promise<{ wait: number } | null> {
  const place = await reserve(sql, b, auto);
  if ('wait' in place) return place;
  try {
    const access = accessOf(b);
    await sendMime(b.smtp, access, { from: b.address, to }, mime);
  } catch (e) {
    const why = e instanceof AppError ? new MailError(e.message, { final: true }) : explain(e, { address: b.address, login: b.login, password: '' }, 'open');
    // Возможно, письмо ушло: место в пределе за ним остаётся.
    if (!why.unsure) await sql`delete from mail_sent where id = ${place.id}`;
    if (why.login) await boxFailed(sql, b, why.message);
    throw why;
  }
  // Ошибку приёма отправка не снимает.
  if (b.status !== 'ok') await sql`update mailboxes set status = 'ok', error = null where id = ${b.id} and fails = 0`;
  return null;
}

// ——— Канал ———

const answer = (subject: string) => (/^(re|ответ)\s*:/i.test(subject) ? subject : `Re: ${subject}`);

/** Письмо процесса продолжает цепочку, только если клиент писал в этой же заявке. Иначе оно прицепилось бы к чужому разговору. */
const sameTalk = async (sql: Sql, m: Outgoing): Promise<boolean> => !!m.userId || !!m.replyTo
  || (await sql`select 1 from client_messages m join client_messages l on l.contact_id = m.contact_id and l.external_id = ${m.last!.externalId} and l.request_id = m.request_id where m.id = ${m.id}`).length > 0;


function sender(sql: Sql) {
  return async (m: Outgoing): Promise<Sent> => {
    const [b] = await sql<Mailbox[]>`select * from mailboxes where id::text = ${m.account} and archived_at is null`;
    if (!b) throw new ChannelError(tr('Почтового ящика, через который шла переписка, больше нет. Напишите клиенту с другого'), { fatal: true });
    const mail = mailOf(m.meta);
    const messageId = ourId(m.id, b.address);
    // Номер записывается до отправки: ответ или отказ могут прийти раньше, чем закончится наша транзакция.
    await sql`update client_messages set external_id = ${messageId} where id = ${m.id}`;

    let token: string | null = null;
    let offBox: string | null = null;
    if (mail.bulk) {
      const person = await personOf(sql, m.address, b.id);
      if (person.off) throw new ChannelError(tr('Получатель отписался от рассылок'), { fatal: true });
      token = person.token;
      if (person.own) offBox = b.id;
    }
    if (m.files.reduce((n, f) => n + f.size, 0) > MAX_FILES_SIZE) throw new ChannelError(tr('Вложения вместе больше {n} МБ, почта такое письмо не примет', { n: MAX_FILES_SIZE / 1024 / 1024 }), { fatal: true });
    const marks = mail.sealed ? m.text : mail.marks;
    const last = m.last && !mail.bulk && (await sameTalk(sql, m)) ? m.last : null;
    const before = last ? mailOf(last.meta) : null;
    try {
      const mime = await buildLetter(b, {
        to: m.address, messageId, token, offBox, auto: !m.userId, subject: mail.subject || (before?.subject ? answer(before.subject) : tr('Сообщение от {name}', { name: b.sender || b.name })),
        html: marks === undefined ? plainToHtml(m.text) : marksToHtml(marks), text: marks === undefined ? m.text : marksToText(marks), replyTo: last?.externalId ?? null, refs: before?.refs ?? [],
        files: m.files.map((f) => ({ name: f.name, mime: f.mime, body: f.open() })),
      });
      const held = await post(sql, b, m.address, mime, !m.userId);
      if (held) throw new ChannelError(tr('Ящик «{name}» уже отправил {n} {n|письмо|письма|писем} за час, письмо уйдёт позже', { name: b.name, n: b.hourly }), { retryAfter: held.wait });
    } catch (e) {
      if (!(e instanceof MailError)) throw e;
      if (e.login) {
        const [{ at }] = await sql<{ at: Date }[]>`select created_at as at from client_messages where id = ${m.id}`;
        // Сервер не принимает пароль: ждём, пока его поправят, но не дольше срока, который выбрала компания.
        throw new ChannelError(e.message, at.getTime() < Date.now() - (await choiceOf(sql, 'holdHours')) * 3_600_000 ? { fatal: true } : { retryAfter: 600 });
      }
      throw new ChannelError(e.message, { fatal: e.final || e.unsure });
    }
    return { externalId: messageId };
  };
}
const accountFor = async (db: Db, o: { userId: string | null; requestId: string | null }): Promise<string> => {
  const [r] = o.requestId ? await db<{ team_id: string | null }[]>`select team_id from requests where id = ${o.requestId}` : [];
  return (await pickBox(db, { userId: o.userId, teamId: r?.team_id ?? null })).id;
};
export const openChannel = (sql: Sql): void => registerChannel({
  id: 'mail', name: mark('Почта'), icon: 'mail', address: 'email', limits: { text: 100_000, files: 20, fileSize: MAX_FILES_SIZE }, first: true, last: true, page: '/settings/mail', send: sender(sql), account: accountFor,
  // Дату в письме ставит отправитель: чужие часы бывают сбиты на дни.
  senderClock: true,
  // Предел писем в час растягивает рассылку на дни. Отказ в пароле ждёт не дольше правила: об этом сказано выше.
  patient: true,
  ready: async (db) => (await db`select 1 from mailboxes where archived_at is null and secret is not null limit 1`).length > 0,
  async state(db) {
    const [x] = await db<{ n: number; bad: number; error: string | null }[]>`select count(*) as n, count(*) filter (where status = 'error') as bad, max(error) filter (where status = 'error') as error from mailboxes where archived_at is null`;
    if (!x.n) return { tone: 'off', text: tr('Не подключена') };
    return x.bad ? { tone: 'bad', text: x.error ?? tr('Не работает⟨подключение⟩') } : { tone: 'ok', text: tr('Подключено: {n} {n|ящик|ящика|ящиков}', { n: x.n }) };
  },
});
