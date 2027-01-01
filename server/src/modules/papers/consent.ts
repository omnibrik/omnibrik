// Согласие с документом по личной ссылке. Это простое подтверждение: человек, которому доступен указанный контакт, ввёл код из него.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { coverValue, isCovered, isEmpty, kindOf, type FieldDef } from '@crm/shared/fields';
import { phrase, tr, trIn } from '@crm/shared/i18n';
import { oneAddress } from '@crm/shared/mail';
import type { ConsentContact, ConsentState, ConsentView } from '@crm/shared/papers';
import { config } from '../../config.ts';
import { codeRefusal, getChannel, queueMessage, sendVia } from '../../core/channels.ts';
import { getSender, issueCode, readySenders, takeCode } from '../../core/codes.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { inLang } from '../../core/lang.ts';
import { queueSystemMail } from '../../core/mailer.ts';
import { newToken } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { filesDir } from '../bases/files.ts';
import { addressCover } from '../guard/address.ts';
import type { DocRecord } from './make.ts';

export type Way = 'sms' | 'email' | 'chat';
export interface Contact {
  way: Way;
  address: string;
  covered: boolean;
}
export interface ConsentRecord {
  id: string;
  document_id: string;
  token: string;
  way: Way;
  address: string;
  covered: boolean;
  waits: boolean;
  state: ConsentState;
  hash: Buffer;
  created_by: string | null;
  created_at: Date;
  expires_at: Date;
  sent: number;
  sent_at: Date | null;
  opened_at: Date | null;
  answered_at: Date | null;
  note: string;
  ip: string | null;
  agent: string | null;
  sheet_id: string | null;
}
const DAY = 86_400_000;

// ——— Куда приходит код ———

export async function openWays(db: Db): Promise<('email' | 'phone')[]> {
  return [...new Set((await readySenders(db)).flatMap((s) => (s.contact && (s.id === 'sms' || s.id === 'email') ? [s.contact] : [])))];
}
/** Почта или телефон → способ доставки. */
export async function contactFrom(db: Db, raw: unknown, covered = false): Promise<Contact> {
  const text = String(raw ?? '').trim();
  if (!text) throw bad('Некуда прислать код: у клиента пустой адрес');
  const ways = await openWays(db);
  if (text.includes('@')) {
    const address = oneAddress(text);
    if (!address) throw bad('Адрес почты записан неверно');
    if (!ways.includes('email')) throw bad('Код на почту прислать нельзя: почта системы не настроена');
    return { way: 'email', address, covered };
  }
  const phone = text.replace(/[\s().-]/g, '');
  if (!/^\+?[1-9]\d{7,14}$/.test(phone)) throw bad('Нужна почта или телефон с кодом страны, например +1 202 555 01 23');
  if (!ways.includes('phone')) throw bad('Код по SMS прислать нельзя: сервис SMS не подключён');
  return { way: 'sms', address: phone.startsWith('+') ? phone : `+${phone}`, covered };
}
/** Чат, в котором клиент писал последним. */
export async function chatContact(db: Db, dialogId: string | null): Promise<Contact | null> {
  if (!dialogId) return null;
  for (const c of await db<{ id: string; channel: string; address: string }[]>`select id, channel, address from contacts where dialog_id = ${dialogId} order by last_in_at desc nulls last, created_at desc`) {
    const channel = getChannel(c.channel);
    // Через канал «по одному» код не отправить, а без кода согласие не доказать. Отправка стоит или срок ответа вышел: код не дойдёт, и предложить стоит другой способ.
    if (!channel?.send || channel.address === 'phone' || channel.oneByOne || (channel.address !== 'email' && (await codeRefusal(db, c.id)) !== null)) continue;
    if (channel.address !== 'email') return { way: 'chat', address: c.id, covered: false };
    if ((await openWays(db)).includes('email')) return { way: 'email', address: c.address, covered: false };
  }
  return null;
}
const cover = (way: Way, address: string) => String(coverValue({ type: way === 'email' ? 'email' : 'phone', mask: way === 'email' ? 2 : 4 } as FieldDef, address));
/** Контакт словами. full: целиком, если он не из скрытого поля. */
export async function contactText(db: Db, c: Pick<ConsentRecord, 'way' | 'address' | 'covered'>, full = false): Promise<string> {
  if (c.way !== 'chat') return full && !c.covered ? c.address : cover(c.way, c.address);
  const [row] = await db<{ channel: string; name: string; label: string; address: string; phone: string }[]>`select channel, name, label, address, coalesce(phone, '') as phone from contacts where id = ${c.address}`;
  if (!row) return tr('чат удалён');
  // Телефон, скрытый в карточке клиента, скрыт и здесь.
  const k = (await addressCover(db)).contact(row);
  const address = k.label || k.address;
  const channel = getChannel(k.channel);
  return [channel ? tr(channel.name) : k.channel, k.name, full && address !== k.name ? address : ''].filter(Boolean).join(', ');
}
/** Почта, телефоны и чат, которые уже есть в строке или заявке. */
export async function contactsOf(db: Db, fields: FieldDef[], data: Record<string, unknown>, dialogId: string | null): Promise<(ConsentContact & { contact: () => Promise<Contact> })[]> {
  const ways = await openWays(db);
  const out: (ConsentContact & { contact: () => Promise<Contact> })[] = [];
  const chat = await chatContact(db, dialogId);
  if (chat) out.push({ id: 'chat', name: tr('Переписка с клиентом'), shown: await contactText(db, chat), contact: async () => chat });
  for (const f of fields) {
    const kind = kindOf(f);
    const value = data[f.id];
    if ((kind !== 'email' && kind !== 'phone') || !ways.includes(kind) || isEmpty(value as never) || typeof value !== 'string') continue;
    out.push({ id: f.id, name: f.name, shown: isCovered(f) ? String(coverValue(f, value)) : value, contact: () => contactFrom(db, value, isCovered(f)) });
  }
  return out;
}

// ——— Просьба ———

export const linkOf = (token: string): string => `/agree/${token}`;
export const consentScope = (id: string): string => `paper:${id}`;

/** Просит согласие. sent: ссылку отправила сама система, иначе её отправляет сотрудник. */
export async function askConsent(tx: Db, d: DocRecord, to: Contact, o: { userId: string | null; until?: Date; waits?: boolean }): Promise<{ consent: ConsentRecord; sent: boolean }> {
  if (d.status !== 'ready' || !d.pdf_id || !d.pdf_hash) throw bad('Согласиться можно только с готовым документом в PDF. Включите PDF в шаблоне и создайте документ заново');
  const [newer] = await tx`select 1 from documents where first_id = ${d.first_id} and edition > ${d.edition}`;
  if (newer) throw bad('Есть более новая версия этого документа. Попросите согласие с ней');
  const [given] = await tx<{ state: ConsentState; waits: boolean }[]>`select state, waits from document_consents where document_id = ${d.id} and (state = 'agreed' or (state = 'open' and waits)) limit 1`;
  if (given?.state === 'agreed') throw bad('С этим документом клиент уже согласился');
  if (given && !o.waits) throw bad('Ответа на этот документ уже ждёт заявка');
  await tx`update document_consents set state = 'closed', answered_at = now() where document_id = ${d.id} and state = 'open'`;
  const [c] = await tx<ConsentRecord[]>`insert into document_consents ${tx({
    document_id: d.id, token: newToken(), way: to.way, address: to.address, covered: to.covered, waits: !!o.waits, hash: d.pdf_hash, created_by: o.userId, expires_at: o.until ?? new Date(Date.now() + (await choiceOf(tx, 'consentDays')) * DAY),
  })} returning *`;
  const company = await companyName(tx, d);
  let sent = true;
  if (to.way === 'email') {
    await queueSystemMail(tx, { address: to.address, lang: d.lang }, {
      subject: d.title, text: [phrase('{company} просит вас посмотреть документ «{title}» и ответить, согласны ли вы с ним.', { company, title: d.title }), phrase('Ссылка личная. Не пересылайте её другим.')],
      link: { name: phrase('Открыть документ'), url: linkOf(c.token) },
    });
  } else if (to.way === 'chat') {
    const [k] = await tx<{ dialog_id: string }[]>`select dialog_id from contacts where id = ${to.address}`;
    if (!k) throw bad('Чата с клиентом больше нет');
    await queueMessage(tx, { dialogId: k.dialog_id, contactId: to.address, userId: o.userId, requestId: d.request_id, text: trIn(d.lang, 'Посмотрите документ «{title}» и ответьте, согласны ли вы с ним: {link}', { title: d.title, link: new URL(linkOf(c.token), config.publicUrl).href }) });
  } else sent = false;
  await audit(tx, { userId: o.userId, action: 'ask_consent', entity: 'document', entityId: d.id, title: d.title });
  return { consent: c, sent };
}
export async function companyName(db: Db, d: Pick<DocRecord, 'company_id'>): Promise<string> {
  const [c] = await db<{ name: string }[]>`select name from companies where ${d.company_id ? db`id = ${d.company_id}` : db`main`}`;
  return c?.name ?? '';
}
export async function viewConsent(db: Db, c: ConsentRecord, showLink: boolean): Promise<ConsentView> {
  const live = c.state === 'open' && c.expires_at.getTime() > Date.now();
  return {
    id: c.id, state: c.state === 'open' && !live ? 'closed' : c.state, contact: await contactText(db, c), link: live && showLink ? new URL(linkOf(c.token), config.publicUrl).href : null, createdAt: c.created_at.toISOString(), expiresAt: c.expires_at.toISOString(),
    openedAt: c.opened_at?.toISOString() ?? null, answeredAt: c.answered_at?.toISOString() ?? null, note: c.note, ip: c.ip, sheet: c.sheet_id,
  };
}

// ——— Ответ клиента ———

/** Просьба и документ по личной ссылке. live: ответить ещё можно. */
export async function findConsent(db: Db, token: string, lock = false): Promise<{ c: ConsentRecord; d: DocRecord; live: boolean; state: ConsentState }> {
  const [c] = await db<ConsentRecord[]>`select * from document_consents where token = ${token} ${lock ? db`for update` : db``}`;
  const [d] = c ? await db<DocRecord[]>`select * from documents where id = ${c.document_id}` : [];
  if (!c || !d) throw missing('Ссылка не работает. Проверьте, что скопировали её целиком');
  // Заявку, которая ждала ответа, могли закрыть: соглашаться больше не с чем.
  const [gone] = c.waits && c.state === 'open' ? await db`select 1 from requests where id = ${d.request_id} and status not in ('active', 'error')` : [];
  const live = c.state === 'open' && !gone && c.expires_at.getTime() > Date.now();
  return { c, d, live, state: c.state === 'open' && !live ? 'closed' : c.state };
}
const notNow = () => conflict('Ответить на этот документ уже нельзя: просьбу закрыли, вышел срок или вы уже ответили');

export async function sendConsentCode(sql: Sql, token: string): Promise<void> {
  const { c, d, live } = await findConsent(sql, token);
  if (!live) throw notNow();
  // До того, как потрачена попытка: код в этот чат сейчас не попадёт, а человек ждал бы его зря.
  if (c.way === 'chat' && (await codeRefusal(sql, c.address)) !== null) throw conflict('Прислать код в этот чат сейчас нельзя. Напишите туда любое сообщение и попросите код ещё раз. Не помогло: попросите ссылку, для которой код придёт на почту или телефон');
  const most = await choiceOf(sql, 'consentCodes');
  const [mine] = await sql`update document_consents set sent = sent + 1, sent_at = now() where id = ${c.id} and state = 'open' and sent < ${most} and (sent_at is null or sent_at < now() - interval '1 minute') returning id`;
  if (!mine) throw new AppError(429, 'wait', c.sent >= most ? 'Код присылали слишком много раз. Попросите новую ссылку' : 'Код уже отправлен. Новый можно попросить через минуту');
  const code = await issueCode(sql, consentScope(c.id));
  const text = trIn(d.lang, 'Код для согласия с документом «{title}»: {code}. Никому его не сообщайте.', { title: d.title, code });
  try {
    if (c.way !== 'chat') {
      const sender = getSender(c.way);
      if (!sender || !(await sender.ready(sql))) throw bad('Прислать код сейчас нельзя. Напишите тому, кто прислал вам ссылку');
      await inLang(d.lang, () => sender.send(sql, { address: c.address, code, text }));
    } else {
      const [k] = await sql<{ channel: string; account: string; address: string; name: string }[]>`select channel, account, address, name from contacts where id = ${c.address}`;
      const channel = k && getChannel(k.channel);
      if (!channel?.send) throw bad('Прислать код сейчас нельзя. Напишите тому, кто прислал вам ссылку');
      // Мимо очереди сообщений: код не должен лежать в переписке, где его прочитает сотрудник.
      await sendVia(sql, channel, { id: randomUUID(), address: k.address, account: k.account, name: k.name, text, files: [], replyTo: null, last: null, meta: {}, requestId: d.request_id, userId: null }, c.address);
    }
  } catch (e) {
    await sql`update document_consents set sent_at = null where id = ${c.id}`;
    if (e instanceof AppError) throw e;
    console.error(tr('Код для согласия не отправлен:'), e instanceof Error ? e.message : tr('неизвестная ошибка'));
    throw new AppError(502, 'send', 'Код не отправился. Попробуйте ещё раз через минуту');
  }
}

/** Отпечаток файла, который лежит на диске сейчас. null: файла нет. */
export async function hashOnDisk(db: Db, fileId: string | null): Promise<Buffer | null> {
  const [f] = fileId ? await db<{ path: string }[]>`select path from files where id = ${fileId}` : [];
  if (!f) return null;
  const hash = createHash('sha256');
  try {
    for await (const part of createReadStream(resolve(filesDir(), f.path))) hash.update(part as Buffer);
  } catch {
    return null;
  }
  return hash.digest();
}
/** Код проверяется вне транзакции: её отмена вернула бы потраченную попытку. */
export async function checkConsent(sql: Sql, token: string, code: string): Promise<void> {
  const { c, d, live } = await findConsent(sql, token);
  if (!live) throw notNow();
  const now = await hashOnDisk(sql, d.pdf_id);
  if (!now?.equals(c.hash)) {
    if (c.created_by) await notify(sql, [c.created_by], phrase('Файл документа «{title}» изменился после отправки клиенту, поэтому согласие не принято. Создайте новую версию', { title: d.title }), placeOf(d));
    throw conflict('Файл документа изменился после того, как вам прислали ссылку. Согласие с ним не принимается, попросите новую ссылку');
  }
  if (!(await takeCode(sql, consentScope(c.id), code))) throw bad('Код не подошёл или устарел. Проверьте его или попросите новый', { code: 'Код не подошёл' });
}
/** Записывает ответ ровно один раз. Возвращает документ, чтобы сдвинуть его заявку. */
export async function recordAnswer(tx: Db, token: string, a: { agree: boolean; note: string; ip: string; agent: string }): Promise<{ c: ConsentRecord; d: DocRecord }> {
  const found = await findConsent(tx, token, true);
  if (!found.live) throw notNow();
  const [c] = await tx<ConsentRecord[]>`update document_consents set state = ${a.agree ? 'agreed' : 'refused'}, answered_at = now(), note = ${a.note}, ip = ${a.ip}, agent = ${a.agent.slice(0, 400)} where id = ${found.c.id} and state = 'open' returning *`;
  if (!c) throw notNow();
  const { d } = found;
  await audit(tx, { userId: null, action: a.agree ? 'agree' : 'refuse', entity: 'document', entityId: d.id, title: d.title, data: { ip: a.ip } });
  if (c.created_by && !c.waits) await notify(tx, [c.created_by], a.agree ? phrase('Клиент согласился с документом «{title}»', { title: d.title }) : phrase('Клиент не согласился с документом «{title}»', { title: d.title }), placeOf(d));
  await touched(tx, d);
  return { c, d };
}
export const placeOf = (d: Pick<DocRecord, 'request_id' | 'row_id'>): string | undefined => (d.request_id ? `/requests/${d.request_id}` : undefined);
/** Экраны с документами этой строки и заявки обновятся. */
export async function touched(tx: Db, d: Pick<DocRecord, 'request_id' | 'row_id'>): Promise<void> {
  if (d.request_id) await emit(tx, 'push', { userIds: 'all', topic: `request:${d.request_id}` });
  await emit(tx, 'push', { userIds: 'all', topic: 'papers' });
}
