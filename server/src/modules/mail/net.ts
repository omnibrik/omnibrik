// Единственный выход почты в сеть: внутренние адреса закрыты, без шифрования работает только сервер внутри своей сети, пароль не попадает в ошибки.
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { ImapFlow } from 'imapflow';
import SMTPConnection from 'nodemailer/lib/smtp-connection';
import { live, tr } from '@crm/shared/i18n';
import { isMicrosoft, NO_MICROSOFT, type MailServer } from '@crm/shared/mail';
import { config } from '../../config.ts';
import { AppError, bad } from '../../core/errors.ts';
import { needOutside } from '../../core/outside.ts';
import { network } from '../engine/http.ts';

export interface Access {
  address: string;
  login: string;
  password: string;
}

const HOST = /^(?=.{1,253}$)[\p{L}\p{N}]([\p{L}\p{N}.-]*[\p{L}\p{N}])?$/u;
const isInner = (s: Pick<MailServer, 'host' | 'port'>) => config.innerHosts.includes(`${s.host}:${s.port}`) || config.innerHosts.includes(s.host);
/** Проверяет то, что вписал человек, ещё до соединения. */
export function needServer(s: MailServer, field: 'smtp' | 'imap'): MailServer {
  const host = s.host.trim().toLowerCase();
  if (!HOST.test(host)) throw bad('Неверный адрес почтового сервера', { [field]: 'Нужно имя сервера, например smtp.example.com' });
  if (isMicrosoft(host)) throw bad(NO_MICROSOFT, { [field]: 'Почта Microsoft пока не поддержана' });
  const server = { host, port: s.port, tls: s.tls };
  // Без шифрования пароль и письма прочитал бы любой, кто стоит между серверами.
  if (s.tls === 'none' && !isInner(server)) throw bad('Без шифрования можно подключить только сервер внутри своей сети. Его адрес добавляют в файл настроек сервера, CRM_INNER_HOSTS', { [field]: 'Выберите шифрование' });
  return server;
}
/** Проверенный адрес, к которому и подключаемся: второй ответ DNS мог бы увести внутрь сети. */
async function place(s: MailServer): Promise<string> {
  needOutside();
  const found = isIP(s.host) ? [{ address: s.host, family: isIP(s.host) }] : await network.resolve(domainToASCII(s.host));
  if (!found.length || (!isInner(s) && found.some((x) => network.isInternal(x.address)))) throw bad('Почтовый сервер стоит во внутренней сети, подключаться туда запрещено');
  return (found.find((x) => x.family === 4) ?? found[0]).address;
}

// ——— Ошибки ———

const CODES: Record<string, string> = live({
  ENOTFOUND: 'адрес сервера не найден', EAI_AGAIN: 'адрес сервера не найден', EDNS: 'адрес сервера не найден', ECONNREFUSED: 'сервер не принимает соединения', ECONNRESET: 'сервер оборвал соединение', ECONNECTION: 'сервер оборвал соединение',
  NoConnection: 'сервер оборвал соединение', EConnectionClosed: 'сервер оборвал соединение', ETIMEDOUT: 'сервер не отвечает', ETIMEOUT: 'сервер не отвечает', CONNECT_TIMEOUT: 'сервер не отвечает', GREETING_TIMEOUT: 'сервер не отвечает', UPGRADE_TIMEOUT: 'сервер не отвечает',
  EHOSTUNREACH: 'сервер недоступен', ENETUNREACH: 'сервер недоступен', CERT_HAS_EXPIRED: 'у сервера просрочен сертификат', DEPTH_ZERO_SELF_SIGNED_CERT: 'у сервера недоверенный сертификат', SELF_SIGNED_CERT_IN_CHAIN: 'у сервера недоверенный сертификат',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'у сервера недоверенный сертификат', ERR_TLS_CERT_ALTNAME_INVALID: 'сертификат сервера выписан на другое имя', ETLS: 'не получилось включить шифрование. Проверьте порт и вид шифрования',
});
export class MailError extends Error {
  /** Сервер не принял логин или пароль: повторять без человека нельзя, ящик могут заблокировать. */
  login: boolean;
  /** Сервер отказал насовсем: такого адреса нет, письмо сочли спамом. */
  final: boolean;
  /** Связь оборвалась, когда письмо уже передавали: дошло ли оно, неизвестно. */
  unsure: boolean;
  constructor(message: string, o: { login?: boolean; final?: boolean; unsure?: boolean } = {}) {
    super(message);
    this.login = o.login ?? false;
    this.final = o.final ?? false;
    this.unsure = o.unsure ?? false;
  }
}
/** Ответ чужого сервера: одной строкой, без пароля и логина в любом виде. */
function quote(text: string, a: Access): string {
  const hidden = [a.password, encodeURIComponent(a.password), ...[a.password, `\0${a.login}\0${a.password}`, `${a.login}\0${a.login}\0${a.password}`].map((x) => Buffer.from(x).toString('base64'))].filter((x) => x.length > 3);
  const clean = hidden.reduce((t, x) => t.replaceAll(x, '•••'), text).replace(/\s+/g, ' ').trim();
  return clean.length > 250 ? `${clean.slice(0, 250)}…` : clean;
}
interface Raw {
  code?: string; originalCode?: string; message?: string; response?: unknown; responseCode?: number; responseText?: string; authenticationFailed?: boolean; tlsFailed?: boolean; cause?: { code?: string };
}
/** stage: что делали, когда сломалось. send: письмо уже передавали. */
export function explain(e: unknown, a: Access, stage: 'open' | 'send'): MailError {
  if (e instanceof MailError) return e;
  if (e instanceof AppError) return new MailError(e.message);
  const x = (e ?? {}) as Raw;
  const said = quote(String(x.responseText ?? (typeof x.response === 'string' ? x.response : '')), a);
  if (x.authenticationFailed || x.code === 'EAUTH') {
    return new MailError(said ? tr('Сервер не принял логин или пароль. Gmail, iCloud, Yahoo и многим другим нужен пароль приложения, обычный не подойдёт. Ответ сервера: {said}', { said })
      : tr('Сервер не принял логин или пароль. Gmail, iCloud, Yahoo и многим другим нужен пароль приложения, обычный не подойдёт'), { login: true });
  }
  if (x.responseCode) return new MailError(tr('Почтовый сервер отказал: {said}', { said: said || String(x.responseCode) }), { final: x.responseCode >= 500 && x.responseCode !== 503 });
  if (stage === 'send') return new MailError(tr('Связь прервалась, когда письмо уже передавали, и неизвестно, дошло ли оно. Проверьте и нажмите «Повторить»'), { unsure: true });
  const why = [x.originalCode, x.cause?.code, x.code].map((c) => CODES[c ?? '']).find(Boolean) ?? (x.tlsFailed ? CODES.ETLS : said || tr('неизвестная ошибка'));
  return new MailError(tr('Нет связи с почтовым сервером: {why}', { why: tr(why) }));
}

// ——— Отправка ———

const LIMIT = 80_000;
/** Открывает соединение, входит и отдаёт письмо. Ничего не пишет в базу. */
export async function sendMime(server: MailServer, a: Access, envelope: { from: string; to: string }, mime: Buffer | null): Promise<void> {
  let stage: 'open' | 'send' = 'open';
  let link: SMTPConnection | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const host = await place(server);
    await new Promise<void>((done, fail) => {
      const smtp = new SMTPConnection({
        host, port: server.port, secure: server.tls === 'ssl', requireTLS: server.tls === 'start', ignoreTLS: server.tls === 'none', ...(isIP(server.host) ? {} : { servername: domainToASCII(server.host) }),
        name: domainToASCII(a.address.split('@')[1] ?? '') || 'crm', logger: false, connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000,
      });
      link = smtp;
      timer = setTimeout(() => fail(Object.assign(new Error('late'), { code: 'ETIMEDOUT' })), LIMIT);
      smtp.on('error', fail);
      smtp.on('end', () => fail(Object.assign(new Error('closed'), { code: 'ECONNECTION' })));
      smtp.connect(() => smtp.login({ user: a.login, pass: a.password }, (e) => {
        if (e || !mime) return e ? fail(e) : done();
        stage = 'send';
        smtp.send({ from: envelope.from, to: [envelope.to] }, mime, (err) => (err ? fail(err) : done()));
      }));
    });
    link?.quit();
  } catch (e) {
    link?.close();
    throw explain(e, a, stage);
  } finally {
    clearTimeout(timer);
  }
}

// ——— Приём ———

/** Больше этого письмо целиком не загружаем. */
export const MAX_LETTER = 25 * 1024 * 1024;
export async function openImap(server: MailServer, a: Access): Promise<ImapFlow> {
  try {
    const host = await place(server);
    const client = new ImapFlow({
      host, port: server.port, secure: server.tls === 'ssl', ...(server.tls === 'ssl' ? {} : { doSTARTTLS: server.tls === 'start' }), ...(isIP(server.host) ? {} : { servername: domainToASCII(server.host) }),
      auth: { user: a.login, pass: a.password }, logger: false, connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 120_000, maxLiteralSize: MAX_LETTER + 1024 * 1024, maxResponseSize: MAX_LETTER + 8 * 1024 * 1024,
      clientInfo: { name: 'CRM', os: false, 'os-version': false },
    });
    // Без слушателя ошибка соединения уронила бы сервер. Причину получит тот, кто ждёт ответа.
    client.on('error', () => {});
    try {
      await client.connect();
    } catch (e) {
      client.close();
      throw e;
    }
    return client;
  } catch (e) {
    throw explain(e, a, 'open');
  }
}
