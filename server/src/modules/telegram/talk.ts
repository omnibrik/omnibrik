// Разговор с одним человеком: ответить, показать подсказку на кнопке, запомнить, на чём остановились.
import type { FastifyInstance } from 'fastify';
import { lang, tr } from '@crm/shared/i18n';
import { loadUser, type SessionUser } from '../../core/access.ts';
import { AppError } from '../../core/errors.ts';
import { runInside } from '../../core/inside.ts';
import type { Db, Sql } from '../../db.ts';
import { needPlace } from '../auth/session.ts';
import { loadSettings } from '../auth/settings.ts';
import { tokenOf, type Bot } from './bots.ts';
import { postParams, send, sendNow, TelegramError, type Post, type TgMessage, type TgUser, type Way } from './net.ts';

export const nameOfUser = (u: TgUser | undefined): string => [u?.first_name, u?.last_name].filter(Boolean).join(' ').trim().slice(0, 200) || (u?.username ? `@${u.username}` : '');
export const wayOf = (b: Bot, to: string, more: Partial<Way> = {}): Way => ({ botId: b.id, token: () => tokenOf(b), to, ...more });

/** Маршруты CRM от имени сотрудника: те же права и проверки, что в интерфейсе. Права читаются из базы на каждое нажатие. */
export interface Acting {
  user: SessionUser;
  call: <T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) => Promise<T>;
}
export async function actAs(app: FastifyInstance, userId: string): Promise<Acting | null> {
  const user = await loadUser(app.sql, userId);
  if (!user) return null;
  // Правила входа действуют и здесь. Адреса у Телеграма нет, поэтому роль, которой открыта только сеть компании, работает лишь в CRM.
  await needPlace(app.sql, user, await loadSettings(app.sql), '');
  return {
    user,
    async call(method, url, body) {
      const r = await runInside({ tx: null, userId, user }, () => app.inject({ method, url: `/api${url}`, headers: { 'x-crm': '1', 'x-lang': lang() }, ...(body === undefined ? {} : { payload: body as object }) }));
      const reply = r.headers['content-type']?.toString().includes('json') ? r.json() : null;
      if (r.statusCode < 400) return reply;
      throw new AppError(r.statusCode, reply?.error?.code ?? 'bad', reply?.error?.message ?? tr('Не получилось'), reply?.error?.fields);
    },
  };
}

export class Talk {
  app: FastifyInstance;
  sql: Sql;
  bot: Bot;
  chat: number;
  from: TgUser;
  /** Сообщение, под которым нажали кнопку. */
  message: TgMessage | null;
  private callback: string | null;
  constructor(app: FastifyInstance, bot: Bot, chat: number, from: TgUser, message: TgMessage | null = null, callback: string | null = null) {
    this.app = app;
    this.sql = app.sql;
    this.bot = bot;
    this.chat = chat;
    this.from = from;
    this.message = message;
    this.callback = callback;
  }
  get way(): Way {
    return wayOf(this.bot, nameOfUser(this.from) || String(this.chat));
  }

  /** null: сразу не ушло и встало в очередь. */
  async say(text: string, o: Omit<Post, 'text'> = {}): Promise<number | null> {
    const post = { ...o, text };
    try {
      return await sendNow(this.sql, this.way, this.chat, post);
    } catch (e) {
      if (!(e instanceof TelegramError)) throw e;
      // Человек остановил бота или удалил чат: отвечать некому.
      if (e.code !== 400 && e.code !== 403) {
        await this.sql`insert into telegram_jobs (bot_id, chat_id, payload, next_at) values (${this.bot.id}, ${this.chat}, ${this.sql.json({ method: 'sendMessage', params: postParams(this.chat, post) } as never)}, now() + make_interval(secs => ${e.retryAfter ?? 5}))`;
      }
      return null;
    }
  }
  /** Подсказка поверх чата: до 200 знаков, поэтому длинное уходит сообщением. */
  async toast(text = '', alert = false): Promise<void> {
    const id = this.callback;
    this.callback = null;
    if (!id) return void (text && (await this.say(text)));
    const long = text.length > 200;
    // На старое нажатие Телеграм ответить уже не даёт. Это не ошибка.
    await send(this.sql, this.way, 'answerCallbackQuery', { callback_query_id: id, ...(text && !long ? { text, show_alert: alert } : {}) }).catch((e) => { if (!(e instanceof TelegramError)) throw e; });
    if (long) await this.say(text);
  }
  /** Телеграм показывает на кнопке часы, пока не получит ответ. */
  close = (): Promise<void> => (this.callback ? this.toast() : Promise.resolve());

  /** Кнопки под прошлым сообщением больше не нужны. note: что с ним стало. */
  async settle(messageId: number | null | undefined, note?: string, was?: string): Promise<void> {
    if (!messageId) return;
    const text = was || (this.message?.message_id === messageId ? this.message.text : undefined);
    const params = { chat_id: this.chat, message_id: messageId };
    const work = note && text ? send(this.sql, this.way, 'editMessageText', { ...params, text: `${text}\n\n${note}`.slice(0, 4096), link_preview_options: { is_disabled: true } }) : send(this.sql, this.way, 'editMessageReplyMarkup', params);
    await work.catch((e) => { if (!(e instanceof TelegramError)) throw e; });
  }
}

// ——— На чём остановились ———

const LIFE_HOURS = 24;
export async function readState<T>(db: Db, bot: Bot, tgId: number): Promise<T | null> {
  const [s] = await db<{ state: T }[]>`select state from telegram_talks where bot_id = ${bot.id} and tg_id = ${tgId} and updated_at > now() - make_interval(hours => ${LIFE_HOURS})`;
  return s?.state ?? null;
}
export const saveState = (db: Db, bot: Bot, tgId: number, state: unknown) => db`insert into telegram_talks (bot_id, tg_id, state) values (${bot.id}, ${tgId}, ${db.json(state as never)})
  on conflict (bot_id, tg_id) do update set state = excluded.state, updated_at = now()`;
/** Забирает разговор: второй раз его уже не продолжить. */
export async function takeState(db: Db, bot: Bot, tgId: number): Promise<boolean> {
  return (await db`delete from telegram_talks where bot_id = ${bot.id} and tg_id = ${tgId} returning 1 as ok`).length > 0;
}
