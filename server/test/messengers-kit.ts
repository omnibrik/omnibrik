// Поддельный мост: говорит с CRM теми же запросами и в том же порядке, что и настоящий, но к мессенджеру не обращается. Сделан из поддельного моста пробы на живом номере и сверен с исходниками mautrix-go v0.34.0.
// Служба тоже поддельная: файл входа и пульс кладёт он сам. Сеть задаёт параметр net: у WhatsApp чат это «цифры@s.whatsapp.net», у остальных «user:цифры», как у Телеграма.
// Телеграм ведёт себя так, как показали живая проба 1 января 2027 и исходники mautrix-telegram v0.2612.0: «доставлено» не бывает, повтор с тем же числом сервис отвергает, файл с тем же номером второй раз не присылается, по телефону ищут не чаще раза в три секунды.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { numberFields, usualNumberRules, type NumberView } from '@crm/shared/messengers';
import { BRIDGE_NEVER, BRIDGES } from '@crm/shared/upgrade/bridges';
import type { BridgeDoor, BridgeNeeds, BridgeNet } from '@crm/shared/upgrade/bridges';
import { config } from '../src/config.ts';
import type { TestApp } from './helpers.ts';
import { ok, settle } from './channels-kit.ts';

export type Wire = Record<string, any>;
/** Как мост этой сети зовёт своих людей и шаги. */
const WORDS: Record<BridgeNet, string> = { wa: 'whatsapp', tg: 'telegram', ig: 'instagram', x: 'twitter' };
export const BOT = '@whatsappbot:crm.local';
export const ADMIN = '@admin:crm.local';
export const userOf = (id: string) => `@n${id.replaceAll('-', '')}:crm.local`;
export const ghostOf = (chat: string, net: BridgeNet = 'wa') => {
  if (net !== 'wa') return `@${WORDS[net]}_${chat.replace(/^user:/, '')}:crm.local`;
  const [id, server] = chat.split('@');
  return `@whatsapp_${server === 's.whatsapp.net' ? '' : `${server.replace(/[^a-z]/g, '')}-`}${id}:crm.local`;
};
export const roomOf = (chat: string, own: string) => `!${chat}.${own}:crm.local`;
/** Голосовое: одна страница Ogg с Opus длиной seconds. */
export const opus = (seconds: number): Buffer => { const page = (n: bigint) => { const b = Buffer.alloc(27); b.write('OggS', 0, 'latin1'); b.writeBigInt64LE(n, 6); return b; }; return Buffer.concat([page(0n), Buffer.from('OpusHead'), page(BigInt(seconds * 48_000))]); };

export interface Answer { status: number; body: Wire }
export interface News {
  chat: string;
  /** Телефон собеседника, если сервис его назвал. */
  phone?: string;
  /** Без «@». */
  nick?: string;
  name?: string;
  /** С телефона компании. */
  me?: boolean;
  text?: string;
  content?: Wire;
  type?: string;
  file?: { name: string; mime: string; data: Buffer; caption?: string; voice?: boolean; /** Номер файла в самом сервисе: тот же номер мост второй раз не присылает, а называет прежний адрес. */ id?: string };
  ts?: number;
  /** Удаление: какое событие. by: кто удаляет. */
  redact?: string;
  by?: string;
  reason?: string;
  group?: string;
  admins?: string[];
  txn?: string;
}

/** О ком мост может рассказать. */
export interface Someone {
  name?: string;
  phone?: string;
  nick?: string;
  photo?: Buffer;
  bot?: boolean;
}
/** Что мост спросит после кода. password: спрашивает, пока не подойдёт. wait: подтвердить на телефоне, code: сверить число. Остальное отдаётся как есть. */
export type Question = { password: string } | { wait: 'nothing' | 'code'; code?: string; back?: boolean } | { step: Wire };
export interface Going {
  user: string;
  id: string;
  phone: string;
  step: Wire;
  left: Question[];
  /** Ожидание, которое идёт прямо сейчас. */
  wait: ((x: string | null | [number, Wire]) => void) | null;
}

export class FakeBridge {
  readonly door: BridgeDoor;
  readonly net: BridgeNet;
  readonly bot: string;
  readonly dir: string;
  private server: Server | null = null;
  private beat: NodeJS.Timeout | null = null;
  /** Пользователь CRM → его аккаунт. phone: как мост его зовёт, у WhatsApp это и есть телефон. */
  logins = new Map<string, { phone: string; state: string; error?: string; profile?: { phone?: string; username?: string; name?: string } }>();
  filter = new Set<string>();
  rooms = new Set<string>();
  /** Люди, о которых CRM уже знает: второй раз настоящий мост не рассказывает. Это и его база людей: по ней он отвечает на вопрос, кто это. */
  told = new Map<string, string>();
  /** Кто из них записан в телефоне компании. */
  book = new Set<string>();
  /** События от CRM, по порядку. */
  got: Wire[] = [];
  passing: Wire[] = [];
  commands: string[] = [];
  asked: string[] = [];
  /** Что дошло до «WhatsApp»: номера сообщений. */
  reached: string[] = [];
  /** Сколько раз спросили о группе: столько раз обратились бы к WhatsApp. */
  groups = 0;
  /** Кого «нет в WhatsApp». */
  missing = new Set<string>();
  /** Чем кончается отправка. */
  fate: 'ok' | 'sent' | 'silent' | { info: string; status?: string } = 'ok';
  signs: Record<string, string> = {};
  /** Выйти из номера не получается. */
  stuck = false;
  /** Вход удался, мост уже отдаёт накопленное, а его ответ на вход до CRM ещё не дошёл. */
  early: (() => Promise<unknown>) | null = null;
  /** О чём спросить после кода. */
  questions: Question[] = [];
  /** Что ответил человек на каждый вопрос. */
  answers: Wire[] = [];
  /** На просьбу войти мост молчит: так ведёт себя Телеграм с чужими ключами. */
  mute = false;
  /** Какие чаты закрыты в самой настройке моста. Просьбы закрыть ещё он забывает при перезапуске. У WhatsApp мост о них не спрашивают. */
  closed: string[];
  /** На просьбу закрыть чат бот моста не отвечает. */
  hush = false;
  /** Телефон → чат: сервис находит человека по телефону, хотя в карточке его не показывает. */
  phones = new Map<string, string>();
  /** Мост поставили заново: этих людей по одному номеру он не откроет, пока не найдёт их по имени или телефону. */
  keyless = new Set<string>();
  /** Сколько миллисекунд должно пройти между поисками по телефону. */
  slow = 0;
  /** Когда искали в последний раз. */
  searched = 0;
  /** Мост упал бы от такого запроса: пусто, пока всё хорошо. */
  broken = '';
  protected files = new Map<string, string>();
  /** Мост думает над ответом человека, пока это не закончится. */
  think: Promise<unknown> | null = null;
  /** Кто вошёл: имя, @имя и телефон аккаунта. */
  self: { phone?: string; username?: string; name?: string } | undefined;
  protected seen = new Set<string>();
  protected queues = new Map<string, Promise<unknown>>();
  protected going: Going | null = null;
  protected logged = 0;
  protected starts = Date.now();
  protected readonly given: boolean;

  /** given: вход, который сделала настоящая служба. Тогда мост работает отдельной программой (bridges-program.ts), а пульс пишет присмотр. */
  constructor(given?: BridgeDoor, net: BridgeNet = given?.net ?? 'wa') {
    this.given = !!given;
    this.net = net;
    this.closed = net === 'tg' ? [...BRIDGE_NEVER.tg!] : [];
    this.bot = `@${WORDS[net]}bot:crm.local`;
    this.dir = mkdtempSync(join(tmpdir(), 'crm-bridge-'));
    const name = randomBytes(6).toString('hex');
    const at = (x: string) => (process.platform === 'win32' ? `\\\\.\\pipe\\crm-test-${name}-${x}` : join(this.dir, `${x}.sock`));
    const key = () => randomBytes(24).toString('hex');
    this.door = given ?? { net, bridge: at('bridge'), crm: at('crm'), pulse: join(this.dir, 'pulse.json'), needs: join(this.dir, 'needs.json'), asToken: key(), hsToken: key(), shared: key(), prefix: `!${key()}` };
  }
  /** Служба поставила мост: CRM узнаёт о нём из файла входа. beside: мост другой сети, который уже стоит на этом сервере. */
  install(beside?: FakeBridge): void {
    const dir = join((beside ?? this).dir, 'state');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `bridge-${this.net}.json`), JSON.stringify(this.door));
    config.systemDir = dir;
  }
  ghost = (chat: string): string => ghostOf(chat, this.net);
  async start(): Promise<void> {
    this.starts = Date.now();
    if (this.net === 'tg') this.filter = new Set([...this.closed, ...this.denied()]);
    const server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (x: Buffer) => parts.push(x));
      req.on('end', () => void this.serve(req.method!, new URL(req.url!, 'http://b'), String(req.headers.authorization ?? ''), JSON.parse(Buffer.concat(parts).toString() || '{}') as Wire).then(([code, x]) => { if (!code) res.destroy(); else if (!res.destroyed) res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(x)); }));
    });
    await new Promise<void>((done) => server.listen(this.door.bridge, done));
    this.server = server;
    if (this.given) return;
    const beat = () => writeFileSync(this.door.pulse, JSON.stringify({ at: new Date().toISOString(), startedAt: new Date(this.starts).toISOString(), version: '0.2612.0', memory: 50, signs: this.signs, ...this.pulseMore() }));
    beat();
    this.beat = setInterval(beat, 200);
  }
  /** Что ещё пишет в пульс присмотр за мостом этой сети. */
  protected pulseMore(): Wire { return {}; }
  /** Чат группы. У WhatsApp и Телеграма это видно по его номеру. */
  protected isGroup(chat: string, _x: Pick<News, 'group'>): boolean { return this.net === 'wa' ? chat.endsWith('@g.us') : !chat.startsWith('user:'); }
  /** Что ещё мост пишет о чате. */
  protected channelMore(_chat: string): Wire { return {}; }
  /** Описание чата. Имя и снимок собеседника в нём есть, если их не запретить настройкой private_chat_portal_meta: мост со старой настройкой их пришлёт. */
  protected aboutChat(chat: string, own: string, name = this.someone(chat).name): Wire {
    return { bridgebot: this.bot, creator: this.bot, protocol: { id: WORDS[this.net], displayname: WORDS[this.net] }, channel: { id: chat, 'fi.mau.receiver': own, ...(name ? { displayname: name, avatar_url: 'mxc://crm.local/f00000000-0000-0000-0000-000000000000' } : {}), ...this.channelMore(chat) }, 'com.beeper.room_type': 'dm' };
  }
  /** Программа остановилась: файла пульса нет. */
  async stop(): Promise<void> {
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
    this.drop([410, { errcode: 'FI.MAU.BRIDGE.LOGIN_TIMED_OUT' }]);
    rmSync(this.door.pulse, { force: true });
    const { server } = this;
    this.server = null;
    if (server) await new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); });
  }
  async remove(): Promise<void> {
    await this.stop();
    config.systemDir = '';
    rmSync(this.dir, { recursive: true, force: true });
  }
  /** Запреты, которые служба вписывает в настройку из файла CRM. */
  protected denied(): string[] { try { return this.needs().deny.map((x) => `${x.chat} ${x.receiver}`); } catch { return []; } }
  needs = (): BridgeNeeds => JSON.parse(readFileSync(this.door.needs, 'utf8')) as BridgeNeeds;

  // ——— Запросы к CRM ———

  /** Повторяет, как настоящий: при сбое и обрыве пауза удваивается. tries: сколько раз повторить. */
  async ask(method: string, path: string, body?: unknown, user = this.bot, o: { raw?: Buffer; type?: string; token?: string; tries?: number } = {}): Promise<Answer> {
    for (let pause = 40, left = o.tries ?? 8; ; pause *= 2, left--) {
      const r = await new Promise<Answer>((done) => {
        const data = o.raw ?? (body === undefined ? null : Buffer.from(JSON.stringify(body)));
        const q = request({ socketPath: this.door.crm, method, path: path.startsWith('/_crm') ? path : `${path}${path.includes('?') ? '&' : '?'}user_id=${encodeURIComponent(user)}`, headers: { authorization: `Bearer ${o.token ?? this.door.asToken}`, ...(data ? { 'content-length': data.length, 'content-type': o.type ?? 'application/json' } : {}) } }, (x) => {
          const parts: Buffer[] = [];
          x.on('data', (b: Buffer) => parts.push(b));
          x.on('error', () => done({ status: 0, body: {} }));
          x.on('end', () => { const raw = Buffer.concat(parts); let b: Wire = {}; try { b = JSON.parse(raw.toString()) as Wire; } catch { b = { raw }; } done({ status: x.statusCode!, body: b }); });
        });
        q.on('error', () => done({ status: 0, body: {} }));
        q.end(data);
      });
      if ((r.status >= 200 && r.status < 500) || !left) return r;
      await sleep(pause);
    }
  }
  at = (chat: string, own: string) => `/_matrix/client/v3/rooms/${encodeURIComponent(roomOf(chat, own))}`;
  /** Связь номера: пользователь и сам номер есть в каждом таком рассказе. */
  async tell(user: string, event: string, more: Wire = {}): Promise<void> {
    const l = this.logins.get(user);
    if (l && event !== 'LOGGED_OUT') Object.assign(l, { state: event, error: more.error });
    await this.ask('POST', '/_crm/state', { state_event: event, user_id: user, remote_id: l?.phone ?? more.remote_id, ...more });
  }
  check = (e: Wire, step: string, status: string, info?: string) => this.ask('POST', '/_crm/sent', { checkpoints: [{ event_id: e.event_id, room_id: e.room_id, step, status, event_type: e.type, ...(info ? { info } : {}) }] });

  /** Контакт из телефона компании: о нём мост рассказывает сразу после входа. */
  async person(chat: string, x: Someone): Promise<void> {
    this.book.add(this.ghost(chat));
    await this.meet(chat, x);
  }
  /** Рассказ о человеке: имя и телефон, каждое своим запросом, вместе с тем, что CRM не нужно. Так мост рассказывает и о чужих людях из групп, в которых состоит аккаунт: контакт ли это, не говорит. */
  async meet(chat: string, x: Someone): Promise<void> {
    const ghost = this.ghost(chat);
    const say = [x.name, x.phone, x.nick, x.bot ? 'bot' : ''].join('|');
    if (this.told.get(ghost) === say) return;
    this.told.set(ghost, say);
    const at = `/_matrix/client/v3/profile/${encodeURIComponent(ghost)}`;
    await this.ask('POST', '/_matrix/client/v3/register', { type: 'm.login.application_service', username: ghost.slice(1).split(':')[0] });
    await this.ask('GET', `${at}/displayname`, undefined, ghost);
    await this.ask('PUT', `${at}/displayname`, { displayname: x.name ?? '-' }, ghost);
    const ids = this.idsOf(x);
    if (ids.length) await this.ask('PUT', `${at}/com.beeper.bridge.identifiers`, { 'com.beeper.bridge.identifiers': ids }, ghost);
    if (this.net !== 'wa') await this.ask('PUT', `${at}/com.beeper.bridge.is_network_bot`, { 'com.beeper.bridge.is_network_bot': !!x.bot }, ghost);
    for (const key of ['com.beeper.bridge.remote_id', 'com.beeper.bridge.service']) await this.ask('PUT', `${at}/${key}`, { [key]: WORDS[this.net] }, ghost);
    if (x.photo) {
      const { body } = await this.ask('POST', '/_matrix/media/v3/upload?filename=avatar.jpg', undefined, ghost, { raw: x.photo, type: 'image/jpeg' });
      const got = await this.ask('GET', `/_matrix/client/v1/media/download/${String(body.content_uri).slice(6)}`, undefined, ghost);
      assert.equal(got.status, 200);
      await this.ask('PUT', `${at}/avatar_url`, { avatar_url: body.content_uri }, ghost);
    }
  }
  protected someone(chat: string): Someone { const [name, phone, nick, bot] = (this.told.get(this.ghost(chat)) ?? '').split('|'); return { name, phone, nick, bot: !!bot }; }
  protected idsOf = (x: Pick<Someone, 'phone' | 'nick'>): string[] => [...(x.phone ? [`tel:+${x.phone}`] : []), ...(x.nick ? [`${WORDS[this.net]}:${x.nick}`] : [])];
  /** Строка о человеке из базы моста. */
  protected cardOf(ghost: string): Wire { const [name, phone, nick] = (this.told.get(ghost) ?? '').split('|'); return { id: ghost.slice(1).split(':')[0].replace(/^[a-z]+_/, ''), name: name || '-', mxid: ghost, identifiers: this.idsOf({ phone, nick }) }; }
  /** Чат создаётся так же, как в настоящем мосте: сначала люди, потом комната. Приглашённых он не называет, зато у администраторов группы в ней свои права. */
  async open(chat: string, own: string, x: Pick<News, 'name' | 'phone' | 'nick' | 'group' | 'admins'> & Pick<Someone, 'bot'> = {}): Promise<Answer> {
    const group = this.isGroup(chat, x);
    if (group) {
      this.groups++;
      for (const a of x.admins ?? []) await this.meet(a, { name: 'Администратор группы', phone: a.replace(/\D/g, '') });
    } else if (!this.told.has(this.ghost(chat)) || x.name !== undefined || x.phone || x.nick) await this.meet(chat, x);
    const photo = group ? String((await this.ask('POST', '/_matrix/media/v3/upload?filename=avatar.jpg', undefined, this.bot, { raw: Buffer.from('снимок группы'), type: 'image/jpeg' })).body.content_uri) : '';
    const r = await this.ask('POST', '/_matrix/client/v3/createRoom', {
      is_direct: !group, 'com.beeper.local_room_id': roomOf(chat, own), power_level_content_override: { users: { [this.bot]: 9001, ...Object.fromEntries((group ? (x.admins ?? []) : []).map((a) => [this.ghost(a), 50])) } },
      initial_state: [...['uk.half-shot.bridge', 'm.bridge'].map((type) => ({ type, state_key: `fi.mau.${WORDS[this.net]}`, content: this.aboutChat(chat, own, x.group ?? x.name) })), { type: 'm.room.topic', state_key: '', content: { topic: 'описание' } }, ...(group ? [{ type: 'm.room.avatar', state_key: '', content: { url: photo } }, { type: 'm.room.name', state_key: '', content: { name: x.group ?? 'Группа' } }] : [])],
    });
    if (r.status === 200) {
      this.rooms.add(roomOf(chat, own));
      await this.ask('POST', `/_matrix/client/v3/join/${encodeURIComponent(roomOf(chat, own))}`, {}, this.ghost(chat));
    }
    return r;
  }
  /** Событие из мессенджера. События одного чата идут по очереди. Возвращает ответ CRM. */
  happen(own: string, x: News): Promise<Answer> {
    const key = `${x.chat} ${own}`;
    const mine = [...this.logins].find(([, l]) => l.phone === own)?.[0] ?? '';
    const next = (this.queues.get(key) ?? Promise.resolve()).then(async (): Promise<Answer> => {
      const who = x.by ?? (x.me ? mine : this.ghost(x.chat));
      if (!this.rooms.has(roomOf(x.chat, own))) {
        if (this.filter.has(key) || this.filter.has(x.chat)) return { status: 0, body: {} };
        const made = await this.open(x.chat, own, x);
        if (made.status !== 200) return made;
      } else if (x.name !== undefined) await this.meet(x.chat, x);
      let content: Wire = x.content ?? { msgtype: 'm.text', body: x.text ?? '' };
      if (x.file) {
        const known = x.file.id && this.files.get(x.file.id);
        const up = known ? { status: 200, body: { content_uri: known } } : await this.ask('POST', `/_matrix/media/v3/upload?filename=${encodeURIComponent(x.file.name)}`, undefined, who, { raw: x.file.data, type: x.file.mime });
        if (up.status !== 200) return up;
        if (x.file.id) this.files.set(x.file.id, String(up.body.content_uri));
        content = { msgtype: x.file.mime.startsWith('image/') ? 'm.image' : x.file.mime.startsWith('audio/') ? 'm.audio' : x.file.mime.startsWith('video/') ? 'm.video' : 'm.file', body: x.file.caption ?? x.file.name, filename: x.file.name, url: up.body.content_uri, info: { mimetype: x.file.mime }, ...(x.file.voice ? { 'org.matrix.msc3245.voice': {} } : {}), ...x.content };
      }
      const txn = encodeURIComponent(x.txn ?? `go${randomBytes(6).toString('hex')}`);
      const ts = x.ts ?? Date.now();
      return x.redact ? this.ask('PUT', `${this.at(x.chat, own)}/redact/${encodeURIComponent(x.redact)}/${txn}?ts=${ts}`, x.reason ? { reason: x.reason } : {}, who)
        : this.ask('PUT', `${this.at(x.chat, own)}/send/${x.type ?? 'm.room.message'}/${txn}?ts=${ts}`, content, who);
    });
    this.queues.set(key, next.catch(() => {}));
    return next;
  }
  /** То же, но сразу id события. */
  says = async (own: string, x: News): Promise<string> => { const r = await this.happen(own, x); assert.equal(r.status, 200, JSON.stringify(r.body)); return String(r.body.event_id); };
  /** Собеседник прочитал. */
  reads = (own: string, chat: string, event: string, who = this.ghost(chat)) => this.ask('POST', `${this.at(chat, own)}/read_markers`, { 'm.read': event, 'm.fully_read': event }, who);

  // ——— Запросы от CRM ———

  /** Человек навёл камеру, и вошёл этот аккаунт. null: код кончился, next: сменился. */
  scan = (phone: string | null): void => { const go = this.going?.wait; assert.ok(go, 'код никто не показывает'); this.going!.wait = null; go(phone); };
  /** Человек подтвердил вход на телефоне. */
  confirm = (): void => this.scan('ok');
  waiting = (): boolean => !!this.going?.wait;
  /** Вход закончился, чем бы он ни был занят. */
  protected drop(x: [number, Wire]): void { const { going } = this; this.going = null; going?.wait?.(x); }
  protected show(g: Going, x: Wire): [number, Wire] {
    g.step = { ...x, login_id: g.id, txn_id: `bls_${randomBytes(10).toString('hex')}` };
    return [200, g.step];
  }
  protected qr = (): Wire => ({ type: 'display_and_wait', step_id: `fi.mau.${WORDS[this.net]}.login.${this.net === 'tg' ? 'show_qr' : 'qr'}`, display_and_wait: { type: 'qr', data: this.net === 'tg' ? `tg://login?token=${randomBytes(24).toString('base64url')}` : `2@${randomBytes(60).toString('base64')}` } });
  /** Следующий вопрос, а когда они кончились, вход. */
  protected async next(g: Going): Promise<[number, Wire]> {
    const q = g.left[0];
    const word = `fi.mau.${WORDS[this.net]}.login`;
    if (q && 'password' in q) return this.show(g, { type: 'user_input', step_id: `${word}.password`, user_input: { fields: [{ type: 'password', id: `${word}.password`, name: 'Password' }] } });
    g.left.shift();
    if (q && 'step' in q) return this.show(g, q.step);
    if (q) return this.show(g, { type: 'display_and_wait', step_id: `${word}.confirm`, display_and_wait: { type: q.wait, ...(q.code ? { data: q.code } : {}), ...(q.back ? { can_cancel: true } : {}) } });
    const { user, phone } = g;
    // Тот же аккаунт под другим пользователем настоящий мост убирает сам.
    for (const [other, l] of [...this.logins]) if (l.phone === phone && other !== user) { await this.tell(other, 'LOGGED_OUT', { reason: 'LOGIN_OVERRIDDEN_ANOTHER_USER' }); this.logins.delete(other); }
    this.logins.set(user, { phone, state: 'CONNECTED', ...(this.self ? { profile: this.self } : {}) });
    this.going = null;
    void this.tell(user, 'CONNECTED');
    await this.early?.();
    return [200, { login_id: g.id, type: 'complete', step_id: `${word}.complete`, complete: { user_login_id: phone } }];
  }
  /** Ответ на шаг входа. Чужую метку шага настоящий мост не принимает. */
  protected async answerStep(path: string, txn: string | null, body: Wire): Promise<[number, Wire]> {
    const [login, step, end] = path.split('/login/step/')[1].split('/').map(decodeURIComponent);
    const g = this.going;
    if (!g || g.id !== login) return [404, { errcode: 'M_NOT_FOUND' }];
    if (g.step.step_id !== step || (txn && g.step.txn_id !== txn)) return [400, { errcode: 'M_BAD_STATE' }];
    if (end === 'cancel') {
      if (!g.step.display_and_wait?.can_cancel && !g.step.user_input?.can_cancel) return [400, { errcode: 'M_BAD_STATE' }];
      const { wait } = g;
      g.wait = null;
      wait?.([409, { errcode: 'FI.MAU.LOGIN_STEP_CANCELLED' }]);
      return this.show(g, { type: 'user_input', step_id: 'choose', user_input: { fields: [{ type: 'select', id: 'way', name: 'Method', options: ['SMS', 'App'] }] } });
    }
    if (end !== g.step.type) return [400, { errcode: 'M_BAD_STATE' }];
    if (end === 'user_input') {
      this.answers.push(body);
      await this.think;
      if (this.going !== g) return [410, { errcode: 'FI.MAU.BRIDGE.LOGIN_CANCELLED' }];
      const q = g.left[0];
      const said = Object.values(body)[0];
      // Пустой ответ настоящий мост не переспрашивает: вход закончен.
      if (!said) { this.going = null; return [500, { errcode: 'M_UNKNOWN' }]; }
      if (q && 'password' in q) {
        if (said !== q.password) return this.show(g, { ...g.step, step_id: `fi.mau.${WORDS[this.net]}.login.password.incorrect` });
        g.left.shift();
      }
      return this.next(g);
    }
    const x = await new Promise<string | null | [number, Wire]>((done) => { g.wait = done; });
    if (Array.isArray(x)) return x;
    if (g.step.display_and_wait.type !== 'qr') return this.next(g);
    if (x === 'next') return this.show(g, this.qr());
    // Ключ доступа мост просит только у тех, кто о нём знает. Остальным он отказывает и вход забывает.
    const over = x === 'passkey' ? [400, 'FI.MAU.BRIDGE.MISSING_CLIENT_CAPABILITY'] : x === null ? [410, 'FI.MAU.BRIDGE.LOGIN_TIMED_OUT'] : x === 'late' ? [400, 'FI.MAU.WHATSAPP.LOGIN_TIMEOUT'] : null;
    if (over) { this.going = null; return [over[0] as number, { errcode: over[1] }]; }
    g.phone = x!;
    return this.next(g);
  }
  protected async serve(method: string, url: URL, token: string, body: Wire): Promise<[number, unknown]> {
    const path = url.pathname;
    const user = url.searchParams.get('user_id') ?? '';
    const provision = path.startsWith('/_matrix/provision/');
    this.asked.push(`${method} ${path}`);
    // Готов ли мост, можно спросить и без ключа: так о нём узнаёт служба.
    if (path.endsWith('/mau/ready')) return [200, {}];
    if (token !== `Bearer ${provision ? this.door.shared : this.door.hsToken}`) return [401, { errcode: 'M_UNKNOWN_TOKEN' }];
    if (path.includes('/transactions/')) {
      // Посылку с тем же номером настоящий мост второй раз не разбирает.
      if (!this.seen.has(path)) {
        this.seen.add(path);
        for (const e of (body.events ?? []) as Wire[]) void this.outgoing(e);
        this.passing.push(...((body.ephemeral ?? []) as Wire[]));
      }
      return [200, {}];
    }
    if (path.endsWith('/whoami')) { const l = this.logins.get(user); return [200, { logins: l ? [{ id: l.phone, name: l.profile?.name ?? '', profile: l.profile ?? {}, state: { state_event: l.state, error: l.error } }] : [] }]; }
    if (path.endsWith('/contacts')) return this.logins.has(user) ? [200, { contacts: [...this.book].map((x) => this.cardOf(x)) }] : [403, { errcode: 'FI.MAU.NOT_LOGGED_IN' }];
    if (this.net === 'tg' && /\/(resolve_identifier|create_dm)\//.test(path)) return this.find(path, user);
    if (path.includes('/resolve_identifier/')) { const who = decodeURIComponent(path.split('/resolve_identifier/')[1]); return this.told.has(who) ? [200, this.cardOf(who)] : [404, { errcode: 'M_NOT_FOUND' }]; }
    if (path.includes('/login/start/')) {
      if (this.mute) await new Promise(() => {});
      this.drop([410, { errcode: 'FI.MAU.BRIDGE.LOGIN_CANCELLED' }]);
      this.going = { user, id: `L${++this.logged}`, phone: '', step: {}, left: [...this.questions], wait: null };
      return this.show(this.going, this.qr());
    }
    if (path.includes('/login/step/')) return this.answerStep(path, url.searchParams.get('txn_id'), body);
    if (path.includes('/login/cancel/')) { if (!this.going || !path.endsWith(`/${this.going.id}`)) return [404, { errcode: 'M_NOT_FOUND' }]; this.drop([410, { errcode: 'FI.MAU.BRIDGE.LOGIN_CANCELLED' }]); return [200, {}]; }
    if (path.includes('/logout/')) {
      const l = this.logins.get(user);
      if (l && (path.endsWith('/all') || path.endsWith(`/${l.phone}`))) {
        if (this.stuck) this.signs = { logout: new Date().toISOString() };
        await this.tell(user, 'LOGGED_OUT');
        this.logins.delete(user);
      }
      return [200, {}];
    }
    const dm = /\/create_dm\/(.+)$/.exec(path);
    if (dm) {
      const whom = decodeURIComponent(dm[1]);
      const own = this.logins.get(user)?.phone;
      if (!own) return [400, { errcode: 'FI.MAU.NOT_LOGGED_IN' }];
      if (this.missing.has(whom)) return [404, { errcode: 'M_NOT_FOUND' }];
      // У WhatsApp чат это и есть телефон, остальные ищут человека у себя.
      const found = [...this.told].find(([, x]) => x.toLowerCase().split('|').slice(1).includes(whom.slice(1).toLowerCase()))?.[0];
      const chat = !/^[+@]/.test(whom) ? whom : this.net === 'wa' ? `${whom.slice(1)}@s.whatsapp.net` : found ? `user:${found.replace(/\D/g, '')}` : '';
      if (!chat) return [404, { errcode: 'M_NOT_FOUND' }];
      const made = this.rooms.has(roomOf(chat, own)) ? { status: 200 } : await this.open(chat, own, this.net === 'wa' ? { name: 'Найден по номеру' } : this.someone(chat));
      return made.status === 200 ? [200, { id: chat, dm_room_mxid: roomOf(chat, own) }] : [403, { errcode: 'M_FORBIDDEN' }];
    }
    return [404, { errcode: 'M_UNRECOGNIZED' }];
  }
  /** Телеграм ищет человека по @имени и по телефону, а по одному номеру открывает только того, кого уже знает. */
  private async find(path: string, user: string): Promise<[number, unknown]> {
    const [, what, raw] = /\/(resolve_identifier|create_dm)\/(.+)$/.exec(path)!;
    const whom = decodeURIComponent(raw);
    const own = this.logins.get(user)?.phone;
    if (!own) return [400, { errcode: 'FI.MAU.NOT_LOGGED_IN' }];
    if (this.missing.has(whom)) return [404, { errcode: 'M_NOT_FOUND' }];
    if (whom.startsWith('+')) {
      const left = this.searched + this.slow - Date.now();
      if (left > 0) return [429, { errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: left }];
      this.searched = Date.now();
    }
    const ghost = this.told.has(whom) ? whom : /^\d+$/.test(whom) ? this.ghost(`user:${whom}`)
      : whom.startsWith('+') && this.phones.has(whom.slice(1)) ? this.ghost(this.phones.get(whom.slice(1))!)
      : [...this.told].find(([, x]) => x.toLowerCase().split('|').slice(1, 3).includes(whom.slice(1).toLowerCase()))?.[0];
    if (!ghost) return [404, { errcode: 'M_NOT_FOUND' }];
    const chat = `user:${ghost.replace(/\D/g, '')}`;
    if (/^[+@]/.test(whom) && ghost !== whom) this.keyless.delete(chat);
    else if (!this.told.has(ghost) || this.keyless.has(chat)) return [500, { errcode: 'M_UNKNOWN' }];
    if (what === 'resolve_identifier') return [200, this.cardOf(ghost)];
    const made = this.rooms.has(roomOf(chat, own)) ? null : await this.open(chat, own, this.someone(chat));
    return !made || made.status === 200 ? [made ? 201 : 200, { ...this.cardOf(ghost), dm_room_mxid: roomOf(chat, own) }] : [500, { errcode: 'M_UNKNOWN' }];
  }
  protected async outgoing(e: Wire): Promise<void> {
    if (e.sender === ADMIN) {
      const text = String(e.content.body);
      assert.ok(text.startsWith(`${this.door.prefix} `));
      const [, word, chat, own] = text.slice(this.door.prefix.length + 1).split(' ');
      if (this.hush) return;
      this.commands.push([word, chat, own].filter(Boolean).join(' '));
      const key = [chat, own].filter(Boolean).join(' ');
      const had = this.filter.has(key);
      if (word === 'deny') this.filter.add(key);
      else this.filter.delete(key);
      const what = own ? `\`${chat}\` (receiver: \`${own}\`)` : `\`${chat}\``;
      const said = word === 'deny' ? (had ? `${what} is already on the deny list` : `Added ${what} to deny list`) : had ? `Removed ${what} from deny list` : `${what} is not on the deny list`;
      return void this.ask('PUT', `/_matrix/client/v3/rooms/${encodeURIComponent(e.room_id)}/send/m.room.message/go${randomBytes(6).toString('hex')}`, { msgtype: 'm.notice', body: said });
    }
    this.got.push(e);
    if (!this.rooms.has(e.room_id)) return void this.check(e, 'BRIDGE', 'PERM_FAILURE', 'room is not a portal');
    if (this.fate === 'silent') return;
    await this.check(e, 'BRIDGE', 'SUCCESS');
    const tg = this.net === 'tg';
    if (tg) {
      // Правку файла без его адреса настоящий мост не переживает: он падает целиком.
      if (e.content?.['m.relates_to']?.rel_type === 'm.replace' && e.content['m.new_content'].msgtype !== 'm.text' && !/^mxc:\/\/crm\.local\/f?[0-9a-f-]{36}$/.test(String(e.content['m.new_content'].url))) return void (this.broken = 'правка файла без адреса');
      const n = BigInt(/^~txn:network:(\d+)$/.exec(e.event_id)?.[1] ?? '0');
      if (n <= 0n || n >= 2n ** 63n) return void (this.broken = 'номер посылки не подходит');
      if (this.reached.includes(e.event_id)) return void this.check(e, 'REMOTE', 'PERM_FAILURE', 'rpc error code 500: RANDOM_ID_DUPLICATE');
    }
    if (typeof this.fate === 'object') return void this.check(e, 'REMOTE', this.fate.status ?? 'PERM_FAILURE', this.fate.info);
    if (e.content?.url) {
      const file = await this.ask('GET', `/_matrix/client/v1/media/download/${String(e.content.url).slice(6)}`, undefined, this.bot);
      if (file.status !== 200) return void this.check(e, 'REMOTE', 'PERM_FAILURE', 'failed to download media');
    }
    // Тот же номер второй раз у собеседника не появится.
    if (!this.reached.includes(e.event_id)) this.reached.push(e.event_id);
    await this.check(e, 'REMOTE', 'SUCCESS');
    if (this.fate === 'ok' && !tg) await this.check(e, 'REMOTE', 'DELIVERED');
  }
}

/** Ждёт, пока в CRM станет так. */
export async function until<T>(t: TestApp, what: () => Promise<T>, ms = 10_000): Promise<Exclude<T, '' | 0 | false | null | undefined>> {
  for (const end = Date.now() + ms; ; await sleep(25)) {
    await settle(t);
    const x = await what();
    if (x) return x as Exclude<T, '' | 0 | false | null | undefined>;
    if (Date.now() > end) throw new Error(`Не дождались: ${what.toString().slice(0, 200)}`);
  }
}
export const numberView = (t: TestApp, id: string): Promise<NumberView> => ok(t.admin.get(`/messengers/${id}`));
/** Подключение с входом по QR, как это делает человек. */
export async function connectNumber(t: TestApp, b: FakeBridge, name: string, phone: string, more: Record<string, unknown> = {}): Promise<string> {
  const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: BRIDGES[b.net].channel, name, data: Object.fromEntries(numberFields(b.net).map((k) => [k, usualNumberRules()[k]])), ...more }));
  await enter(t, b, id, phone);
  return id;
}
export async function enter(t: TestApp, b: FakeBridge, id: string, phone: string, personal?: string[]): Promise<NumberView> {
  await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1, ...(personal ? { personal } : {}) }));
  await until(t, async () => (await numberView(t, id)).login?.qr && b.waiting());
  b.scan(phone);
  return until(t, async () => { const n = await numberView(t, id); return n.login && !['starting', 'qr'].includes(n.login.step) && n; });
}
