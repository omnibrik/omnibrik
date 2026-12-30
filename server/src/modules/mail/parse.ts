// Разбор чужого письма. Всё, что здесь прочитано, написал посторонний человек: ничему, кроме отметки своего почтового сервера, верить нельзя.
import { createHash, timingSafeEqual } from 'node:crypto';
import { simpleParser, type AddressObject, type Attachment, type ParsedMail } from 'mailparser';
import { tr } from '@crm/shared/i18n';
import { oneAddress, oneLine } from '@crm/shared/mail';
import { secretPrint } from '../../core/security.ts';

export const MAX_FILES = 20;
const MAX_TEXT = 40_000;
const MAX_HTML = 2 * 1024 * 1024;

// ——— Номера наших писем ———

/** По номеру ответ находит свою заявку, поэтому подобрать его нельзя: в нём подпись ключом сервера. */
const sign = (id: string) => secretPrint(`mail:${id}`).toString('hex').slice(0, 24);
export const ourId = (id: string, address: string): string => `<crm.${id}.${sign(id)}@${address.split('@')[1]}>`;
/** id сообщения, если письмо действительно отправили мы. */
export function fromOurId(messageId: string): string | null {
  const m = /^<crm\.([0-9a-f-]{36})\.([0-9a-f]{24})@/.exec(messageId);
  return m && timingSafeEqual(Buffer.from(m[2]), Buffer.from(sign(m[1]))) ? m[1] : null;
}

// ——— Заголовки ———

const text = (mail: ParsedMail, name: string): string => {
  const v = mail.headers.get(name);
  return typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '';
};
/** Все значения заголовка сверху вниз, без переносов. */
const raw = (mail: ParsedMail, name: string): string[] => mail.headerLines.filter((h) => h.key === name).map((h) => h.line.slice(h.line.indexOf(':') + 1).replace(/\r?\n[ \t]+/g, ' ').trim());
const people = (a: AddressObject | AddressObject[] | undefined) => [a ?? []].flat().flatMap((x) => x.value).flatMap((x) => x.group ?? [x]);
const ids = (value: string): string[] => value.match(/<[^<>\s]{3,400}>/g) ?? [];

/** Один домен или домен внутри другого: письма с mail.shop.com подписаны именем shop.com. */
const related = (a: string, b: string) => !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
export type Trust = 'passed' | 'failed' | 'unknown';
/**
 * Подтвердил ли наш почтовый сервер отправителя. Отметку ставит он сам, сверху письма; такую же строку ниже мог вписать кто угодно,
 * поэтому берётся только первая и только от сервера с ожидаемым именем.
 */
export function trustOf(lines: string[], checker: string, from: string): Trust {
  if (!checker) return 'unknown';
  const [line] = lines.filter((l) => {
    const server = l.split(';')[0].trim().split(/\s+/)[0].toLowerCase();
    return server === checker || server.endsWith(`.${checker}`);
  });
  if (!line) return 'unknown';
  const domain = from.split('@')[1] ?? '';
  // Пояснения в скобках пишет и отправитель: в них искать нельзя.
  const plain = line.replace(/\([^()]*\)/g, ' ').toLowerCase();
  const parts = plain.split(';').slice(1).map((p) => p.trim());
  const dmarc = parts.find((p) => p.startsWith('dmarc='));
  if (dmarc?.startsWith('dmarc=pass')) return 'passed';
  if (dmarc?.startsWith('dmarc=fail')) return 'failed';
  const passed = parts.some((p) => {
    const at = p.startsWith('dkim=pass') ? /header\.(?:i|d)=\S*?@?([^\s@]+)(?:\s|$)/.exec(p)?.[1] : p.startsWith('spf=pass') ? /smtp\.(?:mailfrom|from)=\S*?@?([^\s@]+)(?:\s|$)/.exec(p)?.[1] : undefined;
    return !!at && related(at, domain);
  });
  if (passed) return 'passed';
  return parts.some((p) => /^(spf|dkim)=(fail|softfail|permerror)/.test(p)) ? 'failed' : 'unknown';
}

/**
 * Кто писал. null: человек. reply: сама почта ответила на письмо (отпуск, недоставка), на такое отвечать нельзя никогда.
 * robot: программа прислала уведомление или рассылку.
 */
export function writerOf(mail: ParsedMail, from: string): null | 'reply' | 'robot' {
  const auto = text(mail, 'auto-submitted').toLowerCase();
  const type = String((mail.headers.get('content-type') as { value?: string } | undefined)?.value ?? '').toLowerCase();
  const back = raw(mail, 'return-path')[0];
  if (auto.startsWith('auto-replied') || type === 'multipart/report' || back === '<>' || /^(mailer-daemon|postmaster)@/.test(from)) return 'reply';
  if (['x-autoreply', 'x-autorespond', 'x-autoresponse', 'x-auto-reply'].some((h) => mail.headers.has(h)) || /^auto_reply/.test(text(mail, 'precedence').toLowerCase())) return 'reply';
  // Почта Microsoft помечает ответы об отпуске не заголовком, а темой.
  if (/^(automatic reply|autoreply|out of office|автоответ|автоматический ответ|вне офиса)\s*(:|$)/iu.test((mail.subject ?? '').trim())) return 'reply';
  if ((auto && auto !== 'no') || /^(bulk|junk|list)/.test(text(mail, 'precedence').toLowerCase()) || mail.headers.has('list') || /^(no-?reply|do-?not-?reply|noreply|notifications?)([+.-][^@]*)?@/.test(from)) return 'robot';
  return null;
}

// ——— Не доставлено ———

export interface Bounce {
  /** Номер нашего письма. */
  messageId: string;
  final: boolean;
  text: string;
}
/** Сообщение почтового сервера о том, что письмо не дошло: RFC 3464. */
export function bounceOf(mail: ParsedMail, source: Buffer): Bounce | null {
  const report = mail.attachments.find((a) => a.contentType === 'message/delivery-status');
  if (!report) return null;
  const status = report.content.toString('utf8');
  const action = /^action:\s*(\w+)/im.exec(status)?.[1]?.toLowerCase();
  if (action !== 'failed' && action !== 'delayed') return null;
  const why = /^diagnostic-code:\s*(?:[\w-]+;)?\s*(.+(?:\r?\n[ \t]+.+)*)/im.exec(status)?.[1] ?? /^status:\s*(\S+)/im.exec(status)?.[1] ?? '';
  // Исходное письмо приложено целиком или одними заголовками. Номер подписан, поэтому его можно искать прямо в тексте.
  const own = (source.toString('latin1').match(/<crm\.[0-9a-f-]{36}\.[0-9a-f]{24}@[^<>\s]{1,255}>/g) ?? []).find((x) => fromOurId(x));
  return own ? { messageId: own, final: action === 'failed', text: oneLine(why, 300) } : null;
}

// ——— Текст ———

const QUOTE = [
  /^\s*>/, /^-{2,}\s*(original message|исходное сообщение|пересылаемое сообщение|forwarded message)/i, /^_{10,}\s*$/,
  /^.{0,200}<[^<>\s]+@[^<>\s]+>.{0,40}(wrote|пишет|написал\(а\)|написал|написала)?\s*:\s*$/i, /^(on|le|am)\s.{5,200}\s(wrote|schrieb|a écrit)\s*:\s*$/i, /^.{0,200}\s(пишет|написал\(а\)|написала?)\s*:\s*$/i,
];
const OUTLOOK = /^(from|от|от кого)\s*:\s.+$/i;
/** Новый текст без прежней переписки под ним. Если человек писал прямо внутри чужого текста, письмо остаётся целиком. */
export function freshText(full: string): string {
  const lines = full.replace(/\r\n?/g, '\n').split('\n');
  // Длинная строка это обычный текст, а искать в ней подпись цитаты долго.
  const cut = lines.findIndex((l, i) => (l.length < 500 && QUOTE.some((q) => q.test(l))) || (OUTLOOK.test(l.trim()) && lines.slice(i + 1, i + 5).some((x) => /^(sent|to|subject|date|отправлено|дата|кому|тема)\s*:/i.test(x.trim()))));
  // Gmail переносит длинную строку «Имя <адрес> пишет:» на две.
  const from = cut > 0 && /^\s*>/.test(lines[cut]) && /[:：]\s*$/.test(lines[cut - 1] ?? '') ? cut - 1 : cut;
  const fresh = (from < 0 ? lines : lines.slice(0, from)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return fresh || full.trim();
}

// ——— Вложения ———

/** Открываются прямо в браузере, поэтому вид файла определяем по имени сами: отправитель мог написать любой. */
const SAFE: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', mp3: 'audio/mpeg', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  txt: 'text/plain', csv: 'text/csv', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip',
};
const DANGER = new Set('exe msi msix bat cmd com scr pif cpl js jse vbs vbe wsf wsh hta ps1 psm1 jar lnk url reg inf dll sys iso img vhd vhdx one chm html htm xhtml shtml svg xml mht mhtml docm xlsm pptm dotm xltm xlam apk dmg pkg app sh py rb pl php'.split(' '));
const extension = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name.trim())?.[1].toLowerCase() ?? '';
export interface LetterFile {
  name: string;
  mime: string;
  body: Buffer;
  /** Картинка внутри письма: её номер. */
  cid: string | null;
}
/** Файл, который может навредить, отмечен в имени: «счёт.exe» не должен выглядеть как обычный счёт. */
function fileOf(a: Attachment, i: number): LetterFile {
  const given = oneLine(a.filename ?? '', 150).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/^.*[\\/]/, '');
  const ext = extension(given);
  const inside = !!a.cid && (a.related || a.contentDisposition === 'inline') && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(a.contentType);
  const name = given || (inside ? `${i + 1}.${a.contentType.slice(6)}` : tr('Вложение {n}', { n: i + 1 }));
  return { name: DANGER.has(ext) ? tr('Опасный файл, не открывайте: {name}', { name }) : name, mime: inside ? a.contentType : (SAFE[ext] ?? 'application/octet-stream'), body: a.content, cid: inside ? a.cid! : null };
}
/** Картинка ли это на самом деле: по первым байтам. */
export function imageKind(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (/^GIF8[79]a/.test(b.toString('latin1', 0, 6))) return 'image/gif';
  return b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
}

// ——— Письмо целиком ———

export interface Letter {
  /** Отпечаток: по нему письмо узнаётся, если почта пришлёт его второй раз под другим номером. */
  mark: Buffer;
  messageId: string;
  replyTo: string[];
  from: string;
  name: string;
  to: string;
  cc: string;
  subject: string;
  at: Date | null;
  text: string;
  full: string;
  html: string | null;
  files: LetterFile[];
  notes: string[];
  trust: Trust;
  writer: null | 'reply' | 'robot';
  bounce: Bounce | null;
}
const hash = (x: string | Buffer) => createHash('sha256').update(x).digest();
/** null: отправителя нет, записывать нечего. */
export async function parseLetter(source: Buffer, checker: string): Promise<Letter | null> {
  const mail = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true, keepDeliveryStatus: true, maxHtmlLengthToParse: MAX_HTML, checksumAlgo: false });
  const [sender] = people(mail.from);
  const from = oneAddress(sender?.address);
  if (!from) return null;
  const own = ids(raw(mail, 'message-id')[0] ?? '')[0];
  const messageId = own ?? `<${hash(source).toString('hex')}@crm.invalid>`;
  const all = mail.attachments.filter((a) => a.contentType !== 'message/delivery-status');
  const notes: string[] = [];
  if (all.length > MAX_FILES) notes.push(tr('Во вложениях {n} {n|файл|файла|файлов}, сохранены первые {max}. Остальные смотрите в почте', { n: all.length, max: MAX_FILES }));
  const html = typeof mail.html === 'string' ? mail.html : null;
  if (html && html.length > MAX_HTML) notes.push(tr('Оформление письма слишком большое, показан только текст'));
  const full = (mail.text ?? '').replace(/\u0000/g, '').trim();
  return {
    mark: hash(own ? `${from}\n${own}` : source), messageId, from, name: oneLine(sender.name, 100), to: oneLine(people(mail.to).map((x) => x.address).join(', '), 1000), cc: oneLine(people(mail.cc).map((x) => x.address).join(', '), 1000),
    replyTo: [...new Set([...ids(raw(mail, 'in-reply-to')[0] ?? ''), ...ids(raw(mail, 'references')[0] ?? '').reverse()])].slice(0, 50),
    subject: oneLine(mail.subject ?? ''), at: mail.date ?? null, text: freshText(full).slice(0, MAX_TEXT), full: full.slice(0, 200_000), html: html && html.length <= MAX_HTML ? html : null,
    files: all.slice(0, MAX_FILES).filter((a) => a.content.length).map(fileOf), notes, trust: trustOf(raw(mail, 'authentication-results'), checker, from), writer: writerOf(mail, from), bounce: bounceOf(mail, source),
  };
}
