// Почтовый сервер для тестов: SMTP и IMAP в памяти, на своём порту этого компьютера. Настоящих ящиков и сети здесь нет.
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { config } from '../src/config.ts';
import { channelsIdle } from '../src/core/channels.ts';
import { readBox, readIdle } from '../src/modules/mail/read.ts';
import { systemIdle } from '../src/modules/mail/system.ts';
import type { TestApp } from './helpers.ts';

export const PASSWORD = 'mail-test-secret-17';
interface Stored {
  uid: number;
  source: Buffer;
}
interface Folder {
  validity: number;
  next: number;
  letters: Stored[];
}
export interface Sent {
  from: string;
  to: string;
  source: string;
}
export interface Post {
  smtp: number;
  imap: number;
  /** Всё, что приняла отправка. */
  sent: Sent[];
  folders: Map<string, Folder>;
  /** Адреса, которые сервер отклоняет, и его ответ. */
  refuse: Map<string, string>;
  /** Оборвать приём, отдав письмо с этим номером наполовину. */
  cutAt: number | null;
  /** Скольким письмам отдали содержимое. */
  fetched: number;
  password: string;
  /** Кладёт письмо в ящик, как будто его прислали. */
  put: (address: string, letter: string | Buffer) => number;
  /** Другая нумерация с теми же письмами: так бывает после переезда почты. */
  renumber: (address: string) => void;
  close: () => Promise<void>;
}

const listen = (server: Server) => new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok((server.address() as AddressInfo).port)));

export async function mailServer(): Promise<Post> {
  const sockets = new Set<Socket>();
  const idle = new Map<Socket, { folder: Folder }>();
  const track = (s: Socket) => {
    sockets.add(s);
    s.on('error', () => {});
    s.on('close', () => {
      sockets.delete(s);
      idle.delete(s);
    });
  };
  const post: Post = {
    smtp: 0, imap: 0, sent: [], folders: new Map(), refuse: new Map(), cutAt: null, fetched: 0, password: PASSWORD,
    put(address, letter) {
      const f = folder(address);
      const uid = f.next++;
      f.letters.push({ uid, source: Buffer.isBuffer(letter) ? letter : Buffer.from(letter.replace(/\r?\n/g, '\r\n')) });
      for (const [s, x] of idle) if (x.folder === f) s.write(`* ${f.letters.length} EXISTS\r\n`);
      return uid;
    },
    renumber(address) {
      const f = folder(address);
      f.validity++;
      f.next = 1;
      for (const l of f.letters) l.uid = f.next++;
      for (const s of sockets) s.destroy();
    },
    close: async () => {
      for (const s of sockets) s.destroy();
      await Promise.all([smtp, imap].map((s) => new Promise((ok) => s.close(ok))));
    },
  };
  const folder = (address: string): Folder => {
    let f = post.folders.get(address);
    if (!f) post.folders.set(address, (f = { validity: 100, next: 1, letters: [] }));
    return f;
  };
  const plain = (text: string) => Buffer.from(text, 'base64').toString().split('\0').at(-1) === post.password;

  const smtp = createServer((s) => {
    track(s);
    let buffer = '';
    let data = false;
    let from = '';
    let to: string[] = [];
    let login: 'user' | 'pass' | null = null;
    const say = (line: string) => s.write(`${line}\r\n`);
    say('220 test ESMTP');
    s.setEncoding('latin1');
    s.on('data', (chunk: string) => {
      buffer += chunk;
      for (;;) {
        if (data) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          const source = buffer.slice(0, end).replace(/^\.\./gm, '.');
          buffer = buffer.slice(end + 5);
          data = false;
          for (const x of to) {
            post.sent.push({ from, to: x, source });
            if (post.folders.has(x)) post.put(x, Buffer.from(source, 'latin1'));
          }
          say('250 OK');
          continue;
        }
        const at = buffer.indexOf('\r\n');
        if (at < 0) return;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (login === 'user') { login = 'pass'; say('334 UGFzc3dvcmQ6'); continue; }
        if (login === 'pass') { login = null; say(Buffer.from(line, 'base64').toString() === post.password ? '235 OK' : '535 5.7.8 Bad credentials'); continue; }
        const word = line.split(' ')[0].toUpperCase();
        if (word === 'EHLO') s.write('250-test\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (word === 'AUTH' && /^AUTH PLAIN /i.test(line)) say(plain(line.slice(11)) ? '235 OK' : '535 5.7.8 Bad credentials');
        else if (word === 'AUTH') { login = 'user'; say('334 VXNlcm5hbWU6'); }
        else if (word === 'MAIL') { from = /<(.*?)>/.exec(line)?.[1] ?? ''; to = []; say('250 OK'); }
        else if (word === 'RCPT') {
          const x = (/<(.*?)>/.exec(line)?.[1] ?? '').toLowerCase();
          const no = post.refuse.get(x);
          if (!no) to.push(x);
          say(no ?? '250 OK');
        } else if (word === 'DATA') { data = true; say('354 Go'); }
        else if (word === 'QUIT') { say('221 Bye'); s.end(); }
        else say('250 OK');
      }
    });
  });

  const imap = createServer((s) => {
    track(s);
    let buffer = '';
    let open: Folder | null = null;
    let user = '';
    let tag = '';
    let sasl = false;
    const say = (line: string) => s.write(`${line}\r\n`, 'latin1');
    say('* OK [CAPABILITY IMAP4rev1 IDLE ID UIDPLUS] test');
    s.setEncoding('latin1');
    const run = (line: string) => {
      if (sasl) {
        sasl = false;
        user = Buffer.from(line, 'base64').toString().split('\0').at(-2) ?? '';
        return say(plain(line) ? `${tag} OK done` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
      }
      if (/^done$/i.test(line)) { idle.delete(s); return say(`${tag} OK done`); }
      const m = /^(\S+) (UID )?(\S+) ?(.*)$/i.exec(line);
      if (!m) return say('* BAD line');
      tag = m[1];
      const command = m[3].toUpperCase();
      const rest = m[4];
      const ok = (text = 'done') => say(`${tag} OK ${text}`);
      if (command === 'CAPABILITY') { say('* CAPABILITY IMAP4rev1 IDLE ID UIDPLUS'); return ok(); }
      if (command === 'LOGIN') {
        const [, name, pass] = /^"?([^" ]*)"? "?([^"]*)"?$/.exec(rest) ?? [];
        user = name;
        return pass === post.password ? ok() : say(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
      }
      if (command === 'AUTHENTICATE') { sasl = true; return say('+ '); }
      if (command === 'LIST' || command === 'LSUB') { say('* LIST (\\HasNoChildren) "/" INBOX'); return ok(); }
      if (command === 'NAMESPACE') { say('* NAMESPACE (("" "/")) NIL NIL'); return ok(); }
      if (command === 'SELECT' || command === 'EXAMINE') {
        open = folder(user);
        say('* FLAGS (\\Seen)');
        say(`* ${open.letters.length} EXISTS`);
        say('* 0 RECENT');
        say(`* OK [UIDVALIDITY ${open.validity}] ok`);
        say(`* OK [UIDNEXT ${open.next}] ok`);
        return ok('[READ-ONLY] done');
      }
      if (command === 'SEARCH') {
        const f = open!;
        const uid = /UID (\d+):\*/i.exec(rest);
        const header = /HEADER message-id "?(<[^>]+>)"?/i.exec(rest);
        const top = f.letters.at(-1)?.uid ?? 0;
        const list = f.letters.filter((l) => (uid ? l.uid >= Number(uid[1]) || l.uid === top : header ? l.source.includes(header[1]) : true));
        say(`* SEARCH${list.map((l) => ` ${m[2] ? l.uid : f.letters.indexOf(l) + 1}`).join('')}`);
        return ok();
      }
      if (command === 'FETCH') {
        const f = open!;
        const n = Number(/^(\d+)/.exec(rest)?.[1]);
        const i = f.letters.findIndex((l) => l.uid === n);
        if (i < 0) return ok();
        const l = f.letters[i];
        const head = /BODY(?:\.PEEK)?\[HEADER\]/i.test(rest);
        if (head || /BODY(?:\.PEEK)?\[\]/i.test(rest)) {
          post.fetched++;
          const body = (head ? l.source.subarray(0, l.source.indexOf('\r\n\r\n') + 4) : l.source).toString('latin1');
          if (post.cutAt === l.uid) {
            post.cutAt = null;
            s.write(`* ${i + 1} FETCH (UID ${l.uid} BODY[] {${body.length}}\r\n${body.slice(0, body.length / 2)}`, 'latin1');
            return void setTimeout(() => s.destroy(), 20);
          }
          s.write(`* ${i + 1} FETCH (UID ${l.uid} RFC822.SIZE ${l.source.length} BODY[${head ? 'HEADER' : ''}] {${body.length}}\r\n${body})\r\n`, 'latin1');
        } else say(`* ${i + 1} FETCH (UID ${l.uid} RFC822.SIZE ${l.source.length})`);
        return ok();
      }
      if (command === 'IDLE') { if (open) idle.set(s, { folder: open }); return say('+ idling'); }
      if (command === 'LOGOUT') { say('* BYE'); ok(); return void s.end(); }
      return ok();
    };
    s.on('data', (chunk: string) => {
      buffer += chunk;
      for (let at = buffer.indexOf('\r\n'); at >= 0; at = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        run(line);
      }
    });
  });
  post.smtp = await listen(smtp);
  post.imap = await listen(imap);
  config.innerHosts.push('127.0.0.1');
  return post;
}

/** Подключает ящик и сразу отмечает, что старых писем в нём нет. */
export async function addBox(t: TestApp, post: Post, address: string, more: Record<string, unknown> = {}): Promise<string> {
  if (!post.folders.has(address)) post.folders.set(address, { validity: 100, next: 1, letters: [] });
  const r = await t.admin.post('/mail/boxes', {
    name: address.split('@')[0], address, sender: 'Магазин', password: post.password, checker: 'mx.test', hourly: 1000,
    smtp: { host: '127.0.0.1', port: post.smtp, tls: 'none' }, imap: { host: '127.0.0.1', port: post.imap, tls: 'none' }, ...more,
  });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  await readBox(t.sql, r.body.id);
  return r.body.id;
}
/** Прочитать ящик прямо сейчас и обработать всё, что пришло. */
export async function receiveAll(t: TestApp, boxId: string): Promise<void> {
  await readIdle();
  await readBox(t.sql, boxId);
  await t.settle();
}
/** Дождаться, пока уйдёт всё, что уже пора. */
export async function deliverAll(t: TestApp): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await t.settle();
    await channelsIdle();
    await systemIdle();
  }
}

export interface LetterParts {
  from: string;
  to: string;
  subject?: string;
  text?: string;
  html?: string;
  id?: string;
  replyTo?: string;
  /** Отметка почтового сервера: pass, fail или нет отметки. */
  trust?: 'pass' | 'fail' | null;
  headers?: string[];
}
let n = 0;
const word = (s: string) => `=?utf-8?B?${Buffer.from(s).toString('base64')}?=`;
/** Обычное письмо человека. */
export function letter(l: LetterParts): string {
  const domain = l.from.replace(/.*@|>$/g, '');
  const trust = l.trust === undefined ? 'pass' : l.trust;
  return [
    ...(trust ? [`Authentication-Results: mx.test; dmarc=${trust} header.from=${domain}`] : []),
    `From: ${l.from}`, `To: ${l.to}`, `Subject: ${word(l.subject ?? 'Вопрос')}`, `Message-ID: ${l.id ?? `<${++n}.${Date.now()}@${domain}>`}`, `Date: ${new Date().toUTCString()}`,
    ...(l.replyTo ? [`In-Reply-To: ${l.replyTo}`, `References: ${l.replyTo}`] : []), ...(l.headers ?? []), 'MIME-Version: 1.0',
    ...(l.html === undefined ? ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(l.text ?? 'Здравствуйте').toString('base64')]
      : ['Content-Type: multipart/alternative; boundary=b1', '', '--b1', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(l.text ?? 'Здравствуйте').toString('base64'),
        '--b1', 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(l.html).toString('base64'), '--b1--']),
    '',
  ].join('\r\n');
}
/** Заголовок отправленного письма, уже раскодированный. */
export function header(source: string, name: string): string[] {
  const head = source.slice(0, source.indexOf('\r\n\r\n')).replace(/\r\n[ \t]+/g, ' ');
  return head.split('\r\n').filter((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`)).map((l) => l.slice(name.length + 1).trim()
    .replace(/=\?utf-8\?B\?([^?]*)\?=\s*/gi, (_, x) => Buffer.from(x, 'base64').toString()).replace(/=\?utf-8\?Q\?([^?]*)\?=\s*/gi, (_, x) => Buffer.from(x.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_h: string, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString()));
}
/** Часть отправленного письма: обычный текст или HTML. */
export function textOf(source: string, part: 'plain' | 'html' = 'plain'): string {
  const at = source.search(new RegExp(`^content-type: text/${part}`, 'im'));
  const end = source.indexOf('\r\n\r\n', at);
  // Кодировка стоит рядом: у письма из одной части в общих заголовках, иначе в заголовках самой части.
  const from = source.lastIndexOf('\r\n--', at);
  const kind = /content-transfer-encoding: (\S+)/i.exec(source.slice(Math.max(from, 0), end))?.[1].toLowerCase();
  const body = source.slice(end + 4).split('\r\n--')[0];
  const bytes = kind === 'base64' ? Buffer.from(body, 'base64') : kind === 'quoted-printable' ? Buffer.from(body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))), 'latin1') : Buffer.from(body, 'latin1');
  return bytes.toString().replace(/\r\n/g, '\n');
}
