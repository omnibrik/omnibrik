// Почта: настройки ящиков, проверка адресов и простое форматирование писем. Общее для сервера и интерфейса.
import type { FieldDef } from './fields.ts';
import { live, mark } from './i18n.ts';
import type { NoticeKind } from './notices.ts';

// ——— Ящики ———

/** ssl: шифрование с первого байта, start: STARTTLS обязателен, none: только для сервера внутри своей сети. */
export const MAIL_TLS = live({ ssl: mark('SSL/TLS'), start: mark('STARTTLS'), none: 'Без шифрования' } as const);
export type MailTls = keyof typeof MAIL_TLS;
export interface MailServer {
  host: string;
  port: number;
  tls: MailTls;
}
export interface MailPreset {
  id: 'gmail' | 'icloud' | 'yahoo' | 'fastmail' | 'zoho' | 'gmx' | 'yandex' | 'mailru';
  name: string;
  smtp: MailServer;
  imap: MailServer;
  /** Чьей отметке о подлинности отправителя верить: конец имени сервера в заголовке Authentication-Results. */
  checker: string;
  /** Писем в час по умолчанию: заметно меньше предела самой почты. */
  hourly: number;
  /** Подходит и обычный пароль, отдельный для приложений не нужен. */
  plain?: boolean;
  /** Что сделать до подключения. */
  about: string;
  help: string;
}
export const MAIL_PRESETS: MailPreset[] = live([
  {
    id: 'gmail', name: 'Gmail', smtp: { host: 'smtp.gmail.com', port: 465, tls: 'ssl' }, imap: { host: 'imap.gmail.com', port: 993, tls: 'ssl' }, checker: 'google.com', hourly: 20,
    about: 'Обычный пароль Google не подойдёт. Включите в аккаунте двухэтапную аутентификацию, создайте пароль приложения из 16 знаков и вставьте его сюда. Из рабочего аккаунта создать такой пароль может быть нельзя: это решает администратор Google. Личный ящик отправляет не больше 500 писем в сутки, рабочий не больше 2000.',
    help: 'https://support.google.com/accounts/answer/185833',
  },
  {
    id: 'icloud', name: 'iCloud', smtp: { host: 'smtp.mail.me.com', port: 587, tls: 'start' }, imap: { host: 'imap.mail.me.com', port: 993, tls: 'ssl' }, checker: 'dmarc.icloud.com', hourly: 20,
    about: 'Обычный пароль Apple не подойдёт. Включите двухфакторную аутентификацию, на странице account.apple.com создайте пароль приложения и вставьте его сюда. За сутки iCloud отправляет не больше 1000 писем.',
    help: 'https://support.apple.com/102654',
  },
  {
    id: 'yahoo', name: 'Yahoo', smtp: { host: 'smtp.mail.yahoo.com', port: 465, tls: 'ssl' }, imap: { host: 'imap.mail.yahoo.com', port: 993, tls: 'ssl' }, checker: 'yahoo.com', hourly: 20,
    about: 'Обычный пароль не подойдёт. В безопасности аккаунта Yahoo создайте пароль приложения и вставьте его сюда. Некоторым аккаунтам Yahoo такой пароль создать не даёт.',
    help: 'https://help.yahoo.com/kb/SLN15241.html',
  },
  {
    id: 'fastmail', name: 'Fastmail', smtp: { host: 'smtp.fastmail.com', port: 465, tls: 'ssl' }, imap: { host: 'imap.fastmail.com', port: 993, tls: 'ssl' }, checker: 'messagingengine.com', hourly: 30,
    about: 'Обычный пароль не подойдёт. В настройках Fastmail, раздел «Privacy & Security», создайте пароль приложения с доступом к почте и вставьте его сюда. На тарифе Basic подключить почту к другой программе нельзя.',
    help: 'https://www.fastmail.com/help/articles/360058752854',
  },
  {
    id: 'zoho', name: 'Zoho', smtp: { host: 'smtp.zoho.com', port: 465, tls: 'ssl' }, imap: { host: 'imap.zoho.com', port: 993, tls: 'ssl' }, checker: 'zohomail.com', hourly: 20, plain: true,
    about: 'Сначала включите доступ: настройки почты, «Mail Accounts», ваш адрес, отметка «IMAP Access». Если в аккаунте включён второй шаг входа, понадобится пароль приложения. У почты на своём домене другие серверы: выберите «Другая» и впишите imappro.zoho.com и smtppro.zoho.com.',
    help: 'https://www.zoho.com/mail/help/imap-access.html',
  },
  {
    id: 'gmx', name: 'GMX', smtp: { host: 'mail.gmx.com', port: 465, tls: 'ssl' }, imap: { host: 'imap.gmx.com', port: 993, tls: 'ssl' }, checker: 'gmx.net', hourly: 20, plain: true,
    about: 'Сначала включите доступ: настройки почты, «POP3 & IMAP», отметка «Enable access to this account via POP3 and IMAP». Если ящиком долго не пользоваться, GMX выключит доступ сам.',
    help: 'https://support.gmx.com/pop-imap/toggle.html',
  },
  {
    id: 'yandex', name: 'Яндекс', smtp: { host: 'smtp.yandex.ru', port: 465, tls: 'ssl' }, imap: { host: 'imap.yandex.ru', port: 993, tls: 'ssl' }, checker: 'yandex.net', hourly: 30,
    about: 'В настройках почты, раздел «Почтовые программы», разрешите доступ по IMAP и пароли приложений. Потом создайте в Яндекс ID пароль приложения для почты и вставьте его сюда.',
    help: 'https://yandex.ru/support/yandex-360/customers/mail/ru/mail-clients/others',
  },
  {
    id: 'mailru', name: 'Mail.ru', smtp: { host: 'smtp.mail.ru', port: 465, tls: 'ssl' }, imap: { host: 'imap.mail.ru', port: 993, tls: 'ssl' }, checker: 'mail.ru', hourly: 30,
    about: 'Обычный пароль не подойдёт. В настройках безопасности Mail.ru создайте пароль для внешнего приложения и вставьте его сюда.',
    help: 'https://help.mail.ru/mail/login/mailer/',
  },
]);
/** Microsoft принимает только вход через свою страницу. Такого входа здесь ещё нет, поэтому говорим об этом до того, как человек впишет пароль. */
const MICROSOFT = /(^|\.)(outlook\.com|office365\.com|hotmail\.com|live\.com|msn\.com)$/i;
export const isMicrosoft = (host: string): boolean => MICROSOFT.test(host.trim());
export const NO_MICROSOFT = mark('Почту Microsoft (Outlook, Hotmail, Microsoft 365) подключить пока нельзя. Она не принимает пароли, в том числе пароли приложений: нужен вход через страницу Microsoft, а его в системе ещё нет.');

export type MailboxStatus = 'new' | 'ok' | 'error';
/** GET /api/mail/boxes */
export interface MailboxView {
  id: string;
  name: string;
  address: string;
  /** Имя отправителя в письмах. */
  sender: string;
  login: string;
  hasPassword: boolean;
  smtp: MailServer;
  /** null: ящик только отправляет. */
  imap: MailServer | null;
  checker: string;
  /** Кому открыт. Оба списка пустые: всем, у кого есть «Входящие». */
  roleIds: string[];
  teamIds: string[];
  /** Писем в час, которые система отправляет сама. */
  hourly: number;
  status: MailboxStatus;
  error: string | null;
  checkedAt: string | null;
  readAt: string | null;
  /** Ушло за последний час. */
  sentHour: number;
}
/** Ящик, с которого можно писать: GET /api/mail/senders */
export interface MailSender {
  id: string;
  name: string;
  address: string;
  /** Принимает письма, поэтому с ним можно начать процесс. */
  reads: boolean;
}
export interface MailSettings {
  /** С какого ящика уходят коды входа и уведомления. */
  systemBoxId: string | null;
  /** Присылать полный текст уведомления, а не только суть и ссылку. */
  details: boolean;
}
export interface MailPage {
  boxes: MailboxView[];
  settings: MailSettings;
  optedOut: number;
}
/** Итог кнопки «Проверить». null: не проверяли. */
export interface MailCheck {
  sent: { ok: boolean; text: string };
  received: { ok: boolean; text: string } | null;
}
/** GET /api/mail/mine */
export interface MyMail {
  /** Подтверждённый адрес. null: сначала его нужно подтвердить. */
  address: string | null;
  kinds: NoticeKind[];
  /** Работает ли почта системы. */
  ready: boolean;
}
export interface OptOut {
  address: string;
  at: string;
  /** link: сам по ссылке, client: кнопкой в своей почте, letter: ответным письмом, hand: вписал сотрудник. */
  how: 'link' | 'client' | 'letter' | 'hand';
  /** Отписался только от этих ящиков. null: от всех. */
  boxes: string[] | null;
}

// ——— Письмо в переписке ———

/** Что видно у сообщения из почты сразу. Остальное открывают кнопкой. */
export interface MailMark {
  subject: string;
  /** Письмо целиком отличается от того, что показано: есть оформление, картинки или прежняя переписка. */
  full: boolean;
  /** Почта сообщила, что отправитель не подтверждён. */
  doubt: boolean;
}
/** GET /api/mail/letters/:id */
export interface LetterView {
  subject: string;
  from: string;
  to: string;
  cc: string;
  /** Обычный текст целиком. */
  text: string;
  html: boolean;
  /** В письме есть картинки с чужих серверов. */
  remote: boolean;
  /** Куда ведут ссылки: в закрытой рамке они не нажимаются. */
  links: { text: string; url: string }[];
  doubt: boolean;
  notes: string[];
}

/** Значения client.* у заявки, которую начало письмо. */
export const MAIL_VALUES: FieldDef[] = live([
  { id: 'client.subject', name: 'Тема письма', type: 'text' },
  { id: 'client.text', name: 'Текст письма', type: 'long' },
  { id: 'client.name', name: 'Имя отправителя', type: 'text' },
  { id: 'client.address', name: 'Адрес отправителя', type: 'email' },
  { id: 'client.files', name: 'Вложения', type: 'file' },
  { id: 'client.box', name: 'Адрес ящика, куда написали', type: 'email' },
]);

// ——— Адреса ———

const LOCAL = /^[^\s\u0000-\u001f\u007f"(),:;<>@[\]\\]{1,64}$/;
const DOMAIN = /^(?=.{4,253}$)([\p{L}\p{N}]([\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+[\p{L}\p{N}-]{2,63}$/u;
/**
 * Ровно один адрес или null. Перевод строки, запятая и угловые скобки отклоняются, а не вырезаются:
 * иначе значение из чужой формы добавило бы получателя.
 */
export function oneAddress(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 320) return null;
  const text = raw.replace(/^ +| +$/g, '');
  const at = text.lastIndexOf('@');
  if (at < 1) return null;
  const [local, domain] = [text.slice(0, at), text.slice(at + 1)];
  return LOCAL.test(local) && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') && DOMAIN.test(domain) ? `${local}@${domain}`.toLowerCase() : null;
}
/** Тема, имя отправителя: одна строка без управляющих знаков. */
export const oneLine = (raw: string, max = 300): string => raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max);

// ——— Форматирование ———

const MARKS = /[\\*_[\]()#>`~-]/g;
/** Подставленное значение остаётся обычным текстом: чужой человек не вставит в письмо свою ссылку через поле формы. */
export const escapeMarks = (value: string): string => value.replace(MARKS, '\\$&');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unmark = (s: string) => s.replace(/\\([\\*_[\]()#>`~-])/g, '$1');
const safeUrl = (raw: string): string | null => {
  try {
    const url = new URL(raw);
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

type Piece = { text: string; bold?: boolean; italic?: boolean; url?: string };
// Жирный, курсив и ссылка. Знак с обратной чертой разметкой не считается.
const INLINE = /(?<!\\)\*\*((?:\\.|[^*\\])+)(?<!\\)\*\*|(?<![\\\p{L}\p{N}_])_((?:\\.|[^_\\])+)(?<!\\)_(?![\p{L}\p{N}_])|(?<!\\)\[((?:\\.|[^[\]\\])+)(?<!\\)\]\((\S+?)(?<!\\)\)|(https?:\/\/(?:\\.|[^\s<>"\\])*(?:\\[*_#~-]|[^\s<>".,;:!?)\]}\\]))/gu;
function pieces(line: string): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  const plain = (text: string) => text && out.push({ text: unmark(text) });
  for (const m of line.matchAll(INLINE)) {
    plain(line.slice(from, m.index));
    if (m[1] !== undefined) out.push({ text: unmark(m[1]), bold: true });
    else if (m[2] !== undefined) out.push({ text: unmark(m[2]), italic: true });
    else {
      const url = safeUrl(unmark(m[4] ?? m[5]));
      out.push({ text: unmark(m[3] ?? m[5]), ...(url ? { url } : {}) });
    }
    from = m.index + m[0].length;
  }
  plain(line.slice(from));
  return out;
}

/** from: с какого номера начинается список. */
type Block = { kind: 'p' | 'h' | 'ul' | 'ol'; lines: string[]; from?: number };
function blocks(source: string): Block[] {
  const out: Block[] = [];
  let open: Block | undefined;
  const put = (kind: Block['kind'], line: string, from?: number) => {
    if (open?.kind === kind && kind !== 'h') return void open.lines.push(line);
    open = { kind, lines: [line], ...(from === undefined ? {} : { from }) };
    out.push(open);
  };
  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    const item = /^\s*(?:([-*])|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    const head = /^#{1,3}\s+(.*)$/.exec(line);
    if (!line.trim()) open = undefined;
    else if (head) put('h', head[1]);
    else if (item) put(item[1] ? 'ul' : 'ol', item[3], item[1] ? undefined : Number(item[2]));
    else put('p', line);
  }
  return out;
}

const inlineHtml = (line: string) => pieces(line).map((p) => {
  const text = esc(p.text);
  if (p.url) return `<a href="${esc(p.url)}" style="color:#1a56b8">${text}</a>`;
  return p.bold ? `<strong>${text}</strong>` : p.italic ? `<em>${text}</em>` : text;
}).join('');
/** Разметка автора → HTML письма. Весь текст закодирован, других тегов здесь появиться не может. */
export function marksToHtml(source: string): string {
  return blocks(source).map((b) => {
    if (b.kind === 'ul' || b.kind === 'ol') return `<${b.kind}${b.from && b.from > 1 ? ` start="${b.from}"` : ''} style="margin:0 0 14px;padding-left:22px">${b.lines.map((l) => `<li style="margin:0 0 4px">${inlineHtml(l)}</li>`).join('')}</${b.kind}>`;
    const body = b.lines.map(inlineHtml).join('<br>');
    return b.kind === 'h' ? `<p style="margin:0 0 10px;font-size:18px;font-weight:600">${body}</p>` : `<p style="margin:0 0 14px">${body}</p>`;
  }).join('\n');
}
/** То же письмо обычным текстом: его видят в переписке и почтовые программы без оформления. */
export function marksToText(source: string): string {
  return blocks(source).map((b) => b.lines.map((l, i) => {
    const text = pieces(l).map((p) => (p.url && p.url !== p.text && safeUrl(p.text) !== p.url ? `${p.text}: ${p.url}` : p.text)).join('');
    return b.kind === 'ul' ? `- ${text}` : b.kind === 'ol' ? `${(b.from ?? 1) + i}. ${text}` : text;
  }).join('\n')).join('\n\n');
}
/** Разобранная разметка: её рисуют и документы, а не только письма. */
export const marksTree = (source: string): { kind: Block['kind']; from?: number; lines: Piece[][] }[] => blocks(source).map((b) => ({ ...b, lines: b.lines.map(pieces) }));
/** Обычный текст → HTML: ответ сотрудника уходит ровно таким, как он его набрал, ссылки становятся нажимаемыми. */
export function plainToHtml(text: string): string {
  return text.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((part) => `<p style="margin:0 0 14px">${part.split('\n').map((line) =>
    line.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]}])/g).map((x, i) => (i % 2 && safeUrl(x) ? `<a href="${esc(safeUrl(x)!)}" style="color:#1a56b8">${esc(x)}</a>` : esc(x))).join('')).join('<br>')}</p>`).join('\n');
}
