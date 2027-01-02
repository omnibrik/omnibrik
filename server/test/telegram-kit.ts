// Местная замена серверов Телеграма: отвечает на те же запросы, что https://core.telegram.org/bots/api, и помнит всё, что ей прислали.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MyTelegram } from '@crm/shared/telegram';
import { config } from '../src/config.ts';
import { channelsIdle } from '../src/core/channels.ts';
import { forgetPace, type TgConnection, type TgMessage, type TgUpdate, type TgUser } from '../src/modules/telegram/net.ts';
import { queueIdle } from '../src/modules/telegram/queue.ts';
import { updatesIdle } from '../src/modules/telegram/updates.ts';
import { answering } from './fake-http.ts';
import type { Client, TestApp } from './helpers.ts';

export { publishDef, testApp, type Client, type TestApp } from './talk-kit.ts';

export interface Call {
  method: string;
  params: Record<string, any>;
}
interface Refusal {
  /** Только для этого чата: человеку и группе бот пишет одновременно, и порядок не обещан. */
  chat?: number;
  method: string;
  code: number;
  description: string;
  parameters?: Record<string, number>;
  /** Не отвечать вовсе: соединение рвётся после того, как запрос дошёл. */
  hang?: boolean;
}
export class FakeBot {
  token: string;
  id: number;
  username: string;
  calls: Call[] = [];
  /** Ждут, пока их прочитают. */
  waiting: TgUpdate[] = [];
  hook: { url: string; secret: string; updates?: string[] } | null = null;
  refuse: Refusal[] = [];
  /** Сколько миллисекунд думать над ответом на этот запрос. */
  slow: Record<string, number> = {};
  /** Сколько чтений идёт сейчас и сколько шло одновременно больше всего. */
  reading = 0;
  most = 0;
  dead = false;
  /** Secretary Mode и аккаунты, к которым подключили бота. */
  secretary = false;
  business = new Map<string, TgConnection>();
  private n = 1000;
  private message = 500;
  private wake: (() => void)[] = [];
  constructor(id: number, username: string) {
    this.id = id;
    this.username = username;
    this.token = `${id}:AAtest-token_${String(id).padStart(20, 'x')}`;
  }
  nextMessage = () => ++this.message;
  put(u: Omit<TgUpdate, 'update_id'>): number {
    const id = ++this.n;
    this.waiting.push({ update_id: id, ...u } as TgUpdate);
    for (const fn of this.wake.splice(0)) fn();
    return id;
  }
  /** Нумерация началась заново: так бывает после недели тишины. */
  renumber(from: number): void {
    this.n = from;
  }
  async read(offset: number, timeout: number): Promise<TgUpdate[]> {
    this.waiting = this.waiting.filter((u) => u.update_id >= offset);
    if (!this.waiting.length) await new Promise<void>((ok) => { const timer = setTimeout(ok, timeout * 1000); timer.unref(); this.wake.push(ok); });
    return this.waiting.slice(0, 100);
  }
  /** Прервать ожидание, как это делает Телеграм, когда вышло время. */
  tick = (): void => { for (const fn of this.wake.splice(0)) fn(); };
  sent = (chat?: number): Call[] => this.calls.filter((c) => ['sendMessage', 'sendPhoto', 'sendDocument'].includes(c.method) && (chat === undefined || Number(c.params.chat_id) === chat));
}
export interface Telegram {
  bots: Map<string, FakeBot>;
  files: Map<string, Buffer>;
  bot: (id: number, username: string) => FakeBot;
  close: () => Promise<void>;
}
const bodyOf = async (req: IncomingMessage): Promise<Record<string, any>> => {
  const parts: Buffer[] = [];
  for await (const p of req) parts.push(p as Buffer);
  const raw = Buffer.concat(parts);
  const type = String(req.headers['content-type'] ?? '');
  if (!type.startsWith('multipart/')) return raw.length ? JSON.parse(raw.toString()) : {};
  const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData();
  const out: Record<string, any> = {};
  for (const [k, v] of form) out[k] = typeof v === 'string' ? v : { name: v.name, type: v.type, size: v.size };
  return out;
};

export async function telegram(): Promise<Telegram> {
  const bots = new Map<string, FakeBot>();
  const files = new Map<string, Buffer>();
  const server = createServer(answering(async (req, res) => {
    const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const fail = (code: number, description: string, parameters?: Record<string, number>) => send(code, { ok: false, error_code: code, description, ...(parameters ? { parameters } : {}) });
    const [, file, token, rest] = /^\/(file\/)?bot([^/]+)\/(.+)$/.exec(req.url ?? '') ?? [];
    const bot = bots.get(token);
    if (!bot || bot.dead) return fail(401, 'Unauthorized');
    if (file) return files.has(rest) ? res.writeHead(200).end(files.get(rest)) : fail(404, 'Not Found');
    const params = await bodyOf(req);
    const done = (result: unknown) => send(200, { ok: true, result });
    if (rest !== 'getUpdates') bot.calls.push({ method: rest, params });
    const no = bot.refuse.findIndex((r) => r.method === rest && (r.chat === undefined || r.chat === Number(params.chat_id)));
    if (no >= 0) {
      const [r] = bot.refuse.splice(no, 1);
      return r.hang ? req.socket.destroy() : fail(r.code, r.description, r.parameters);
    }
    if (bot.slow[rest]) await new Promise((ok) => setTimeout(ok, bot.slow[rest]));
    switch (rest) {
      case 'getMe': return done({ id: bot.id, is_bot: true, first_name: `Бот ${bot.username}`, username: bot.username, can_join_groups: true, can_connect_to_business: bot.secretary });
      case 'getBusinessConnection': return bot.business.has(params.business_connection_id) ? done(bot.business.get(params.business_connection_id)) : fail(400, 'Bad Request: business connection not found');
      case 'getWebhookInfo': return done({ url: bot.hook?.url ?? '', pending_update_count: bot.waiting.length, allowed_updates: bot.hook?.updates });
      case 'setWebhook': bot.hook = { url: params.url, secret: params.secret_token, updates: params.allowed_updates }; bot.tick(); return done(true);
      case 'deleteWebhook': bot.hook = null; return done(true);
      case 'getUpdates': {
        if (bot.hook) return fail(409, "Conflict: can't use getUpdates method while webhook is active");
        bot.most = Math.max(bot.most, ++bot.reading);
        const list = await bot.read(params.offset ?? 0, params.timeout ?? 0);
        bot.reading--;
        return done(list);
      }
      case 'getFile': return files.has(params.file_id) ? done({ file_id: params.file_id, file_path: params.file_id }) : fail(400, 'Bad Request: invalid file_id');
      case 'sendMessage': if (!params.text) return fail(400, 'Bad Request: message text is empty'); // дальше как у остальных
      // eslint-disable-next-line no-fallthrough
      case 'sendPhoto':
      case 'sendVoice':
      case 'sendVideo':
      case 'sendDocument': return done({ message_id: bot.nextMessage(), date: 1, chat: { id: Number(params.chat_id), type: Number(params.chat_id) < 0 ? 'group' : 'private' }, text: params.text });
      default: return done(true);
    }
  }));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const was = config.telegramApi;
  config.telegramApi = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    bots, files,
    bot(id, username) {
      const b = new FakeBot(id, username);
      bots.set(b.token, b);
      return b;
    },
    async close() {
      config.telegramApi = was;
      for (const b of bots.values()) b.tick();
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
    },
  };
}

/** Человек с телефоном: пишет боту и нажимает кнопки под его сообщениями. */
export class Phone {
  bot: FakeBot;
  user: TgUser;
  constructor(bot: FakeBot, id: number, more: Partial<TgUser> = {}) {
    this.bot = bot;
    this.user = { id, is_bot: false, first_name: `Человек ${id}`, ...more };
  }
  message = (m: Partial<TgMessage>): number => this.bot.put({ message: { message_id: this.bot.nextMessage(), date: Math.floor(Date.now() / 1000), chat: { id: this.user.id, type: 'private' }, from: this.user, ...m } });
  say = (text: string): number => this.message({ text });
  get got(): Call[] {
    return this.bot.sent(this.user.id);
  }
  get last(): Record<string, any> {
    const c = this.got.at(-1);
    assert.ok(c, 'бот ничего не прислал');
    return c.params;
  }
  /** Кнопки под последним сообщением, у которого они есть. */
  buttons = (params = this.last): { text: string; callback_data?: string; url?: string }[] => (params.reply_markup?.inline_keyboard ?? []).flat();
  press(text: string, from = this.last): number {
    const b = this.buttons(from).find((x) => x.text === text);
    assert.ok(b?.callback_data, `кнопки «${text}» нет: ${this.buttons(from).map((x) => x.text).join(', ')}`);
    return this.data(b.callback_data, from.text);
  }
  data = (data: string, text = ''): number => this.bot.put({ callback_query: { id: `q${Math.random()}`, from: this.user, data, message: { message_id: this.bot.nextMessage(), date: 1, chat: { id: this.user.id, type: 'private' }, text } } });
  /** Подсказки, которые бот показал на нажатия. */
  get toasts(): string[] {
    return this.bot.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.params.text ?? ''));
  }
}

/** Ждёт, пока всё прочитано, разобрано и отправлено. Частоту отправки тесты не ждут. */
export async function calm(t: TestApp, tg: Telegram): Promise<void> {
  const until = Date.now() + 40_000;
  for (let quiet = 0; quiet < 2; ) {
    assert.ok(Date.now() < until, 'не дождались тишины');
    forgetPace();
    await t.settle();
    await Promise.all([updatesIdle(), queueIdle(), channelsIdle()]);
    const [{ n }] = await t.sql<{ n: number }[]>`select (select count(*) from telegram_updates where done_at is null and (busy_until is null or busy_until < now() + interval '4 minutes')) + (select count(*) from telegram_jobs where next_at <= now() + interval '2 seconds' and attempts < 2)
      + (select count(*) from telegram_events) + (select count(*) from outbox where done_at is null and run_at <= now()) + (select count(*) from client_messages where status in ('queued', 'sending') and next_at <= now()) as n`;
    // Между двумя чтениями запроса к боту нет, но CRM его читает: это видно по её отметке в базе.
    const read = (await t.sql<{ username: string }[]>`select username from telegram_bots where lease is not null and lease_until > now()`).map((b) => b.username);
    const unread = [...tg.bots.values()].some((b) => !b.hook && !b.dead && b.waiting.length && (b.reading > 0 || read.includes(b.username)));
    quiet = n || unread ? 0 : quiet + 1;
    await sleep(quiet ? 5 : 15);
  }
}

export const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const x = await r;
  assert.ok(x.status < 300, `${x.status} ${JSON.stringify(x.body)}`);
  return x.body;
};
export async function connect(t: TestApp, bot: FakeBot, more: Record<string, unknown> = {}): Promise<string> {
  return (await ok(t.admin.post('/telegram/bots', { token: bot.token, kind: 'staff', ...more }))).id;
}
/** Привязывает сотрудника так же, как это делает он сам: берёт ссылку в CRM и открывает её в Телеграме. */
export async function link(t: TestApp, tg: Telegram, who: Client, bot: FakeBot, tgId: number, more: Partial<TgUser> = {}): Promise<Phone> {
  const phone = new Phone(bot, tgId, more);
  const mine = await ok<MyTelegram>(who.get('/telegram/mine'));
  const { url } = await ok(who.post('/telegram/link', { botId: mine.bots.find((b) => b.username === bot.username)?.id }));
  phone.say(`/start ${new URL(url).searchParams.get('start')}`);
  await calm(t, tg);
  assert.ok((await ok<MyTelegram>(who.get('/telegram/mine'))).link, `не привязался: ${phone.last.text}`);
  return phone;
}
