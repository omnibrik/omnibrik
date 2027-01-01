// Запросы к Bot API: https://core.telegram.org/bots/api. Токен стоит в адресе каждого запроса,
// поэтому отсюда не выходят ни адрес, ни исходная ошибка: только свой текст без токена.
import { setTimeout as sleep } from 'node:timers/promises';
import { tr } from '@crm/shared/i18n';
import { config } from '../../config.ts';
import { outside } from '../../core/outside.ts';
import type { Db } from '../../db.ts';

export interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}
export interface TgChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  first_name?: string;
  last_name?: string;
  username?: string;
}
interface TgFile {
  file_id: string;
  file_size?: number;
  file_name?: string;
  mime_type?: string;
}
export interface TgMessage {
  message_id: number;
  /** 0: сообщение слишком старое, и его текста у нас нет. */
  date: number;
  edit_date?: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  caption?: string;
  contact?: { phone_number: string; user_id?: number; first_name?: string; last_name?: string };
  document?: TgFile;
  photo?: (TgFile & { width: number })[];
  video?: TgFile;
  voice?: TgFile;
  audio?: TgFile;
  reply_to_message?: { message_id: number };
  migrate_to_chat_id?: number;
  video_note?: TgFile;
  sticker?: { emoji?: string };
  location?: { latitude: number; longitude: number };
  venue?: { title: string; address: string };
  /** Сообщение из переписки аккаунта компании, а не самого бота. */
  business_connection_id?: string;
  /** Его отправил бот от имени аккаунта, то есть мы сами. */
  sender_business_bot?: TgUser;
  /** Написал не человек сейчас, а сам Телеграм: приветствие, «мы закрыты», отложенное сообщение. */
  is_from_offline?: boolean;
}
/** Что владелец аккаунта разрешил боту: https://core.telegram.org/bots/api#businessbotrights */
export interface TgRights {
  can_reply?: boolean;
  can_read_messages?: boolean;
  can_delete_sent_messages?: boolean;
  can_delete_all_messages?: boolean;
}
export interface TgConnection {
  id: string;
  user: TgUser;
  is_enabled: boolean;
  rights?: TgRights;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  /** Человек исправил то, что писал раньше. */
  edited_message?: TgMessage;
  callback_query?: { id: string; from: TgUser; message?: TgMessage; data?: string };
  my_chat_member?: { chat: TgChat; from: TgUser; new_chat_member: { status: string } };
  /** Обычный аккаунт подключил бота, отключил его или сменил ему права: business.ts. */
  business_connection?: TgConnection;
  business_message?: TgMessage;
  edited_business_message?: TgMessage;
  deleted_business_messages?: { business_connection_id: string; chat: TgChat; message_ids: number[] };
}
/** Без этого списка Телеграм прислал бы и то, что здесь никому не нужно. */
export const UPDATES = ['message', 'edited_message', 'callback_query', 'my_chat_member', 'business_connection', 'business_message', 'edited_business_message', 'deleted_business_messages'];
/** Больше бот скачать не может: https://core.telegram.org/bots/api#getfile */
export const MAX_IN = 20 * 1024 * 1024;
export const MAX_OUT = 50 * 1024 * 1024;
export const MAX_TEXT = 4096;

const TOKEN = /\d{3,}:[\w-]{20,}/g;
export const withoutToken = (text: string, token?: string): string => (token ? text.replaceAll(token, '•••') : text).replace(TOKEN, '•••');

export class TelegramError extends Error {
  /** 0: ответа не было. */
  code: number;
  retryAfter: number | null;
  /** Группа стала супергруппой с этим номером. */
  movedTo: number | null;
  /** Связь оборвалась уже после отправки: неизвестно, дошло ли сообщение. */
  unsure: boolean;
  constructor(message: string, o: { code?: number; retryAfter?: number | null; movedTo?: number | null; unsure?: boolean } = {}) {
    super(message);
    this.code = o.code ?? 0;
    this.retryAfter = o.retryAfter ?? null;
    this.movedTo = o.movedTo ?? null;
    this.unsure = o.unsure ?? false;
  }
  /** Телеграм не признаёт токен: пробовать снова незачем. */
  get badToken(): boolean {
    return this.code === 401 || this.code === 404;
  }
}

function human(code: number, text: string): string {
  if (code === 401 || code === 404) return tr('Телеграм не узнаёт этот токен. Скопируйте его в BotFather ещё раз');
  if (code === 409) return tr('Этого бота уже читает другая программа. Остановите её или выпустите в BotFather новый токен');
  if (code === 429) return tr('Телеграм просит подождать: бот пишет слишком часто');
  if (code === 403) return /blocked|deactivated/i.test(text) ? tr('Человек остановил бота') : tr('Бота нет в этом чате, или писать туда ему нельзя');
  if (/chat not found/i.test(text)) return tr('Такого чата нет, или человек ещё не писал боту');
  return tr('Телеграм не принял запрос: {text}', { text: text || String(code) });
}
/** До этих ошибок запрос из нашего компьютера не выходил. */
const NOT_SENT = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'ESANDBOX'];
const codeOf = (e: unknown): string => {
  const { code, cause } = (e ?? {}) as { code?: unknown; cause?: unknown };
  return typeof code === 'string' ? code : cause ? codeOf(cause) : '';
};

export async function callApi<T = unknown>(token: string, method: string, params: Record<string, unknown> | FormData = {}, o: { seconds?: number; signal?: AbortSignal } = {}): Promise<T> {
  const form = params instanceof FormData;
  const late = AbortSignal.timeout(Math.ceil((o.seconds ?? 30) * 1000));
  let status = 0;
  let text = '';
  try {
    const r = await fetch(`${config.telegramApi}/bot${token}/${method}`, {
      method: 'POST', redirect: 'error', signal: o.signal ? AbortSignal.any([o.signal, late]) : late, ...(form ? { body: params } : { body: JSON.stringify(params), headers: { 'content-type': 'application/json' } }),
    });
    status = r.status;
    text = await r.text();
  } catch (e) {
    throw new TelegramError(tr('Нет связи с Телеграмом'), { unsure: !NOT_SENT.includes(codeOf(e)) });
  }
  type Answer = { ok?: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number; migrate_to_chat_id?: number } };
  let a: Answer;
  try {
    a = JSON.parse(text) as Answer;
  } catch {
    throw new TelegramError(tr('Телеграм ответил непонятно'), { code: status, unsure: status < 400 });
  }
  if (a.ok) return a.result as T;
  const code = a.error_code ?? status;
  throw new TelegramError(human(code, withoutToken(a.description ?? '', token).slice(0, 300)), { code, retryAfter: a.parameters?.retry_after ?? (code === 429 ? 5 : null), movedTo: a.parameters?.migrate_to_chat_id ?? null });
}

/** Содержимое файла, который прислали боту. */
export async function openFile(token: string, fileId: string): Promise<ReadableStream<Uint8Array>> {
  const { file_path: path } = await callApi<{ file_path?: string }>(token, 'getFile', { file_id: fileId });
  if (!path || !/^[\w./-]+$/.test(path) || path.includes('..')) throw new TelegramError(tr('Телеграм не отдал файл'));
  try {
    const r = await fetch(`${config.telegramApi}/file/bot${token}/${path}`, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (r.ok && r.body) return r.body;
  } catch {
    // Ниже та же ошибка своими словами: в исходной есть адрес с токеном.
  }
  throw new TelegramError(tr('Телеграм не отдал файл'));
}

// ——— Как часто можно писать ———

// https://core.telegram.org/bots/faq: около 30 сообщений в секунду всего, одно в секунду в чат, 20 в минуту в группу.
const next = new Map<string, number>();
/** Через сколько миллисекунд бот сможет написать в этот чат. */
export const waits = (botId: string, chat: number, now = Date.now()): number => Math.max(now, next.get(botId) ?? 0, next.get(`${botId}:${chat}`) ?? 0) - now;
/** То же, и место в очереди занято. */
export function pace(botId: string, chat: number, now = Date.now()): number {
  if (next.size > 20_000) for (const [k, at] of next) if (at < now) next.delete(k);
  const key = `${botId}:${chat}`;
  const at = now + waits(botId, chat, now);
  next.set(botId, Math.max(at, next.get(botId) ?? 0) + 40);
  next.set(key, at + (chat < 0 ? 3000 : 1000));
  return at - now;
}
/** Телеграм сам назвал паузу. */
export const rest = (botId: string, seconds: number): void => void next.set(botId, Date.now() + seconds * 1000);
export const forgetPace = (): void => next.clear();

// ——— Отправка ———

export interface Button {
  text: string;
  /** До 64 байт. */
  data?: string;
  url?: string;
}
export interface Post {
  text: string;
  buttons?: Button[][];
  /** Постоянные кнопки внизу чата. */
  keyboard?: string[][];
  replyTo?: number | null;
  silent?: boolean;
}
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export function postParams(chat: number, m: Post): Record<string, unknown> {
  const inline = m.buttons?.filter((r) => r.length).map((r) => r.map((b) => ({ text: cut(b.text, 64), ...(b.url ? { url: b.url } : { callback_data: b.data }) })));
  const below = m.keyboard && (m.keyboard.length ? { keyboard: m.keyboard.map((r) => r.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true } : { remove_keyboard: true });
  return {
    chat_id: chat, text: cut(m.text, MAX_TEXT), link_preview_options: { is_disabled: true }, ...(m.silent ? { disable_notification: true } : {}),
    ...(m.replyTo ? { reply_parameters: { message_id: m.replyTo, allow_sending_without_reply: true } } : {}), ...(inline?.length ? { reply_markup: { inline_keyboard: inline } } : below ? { reply_markup: below } : {}),
  };
}

export interface Way {
  botId: string;
  token: () => string;
  /** Кому, понятным именем: для пробной копии. */
  to: string;
  title?: string;
  requestId?: string | null;
  /** Сколько ждать ответа. Файлу по медленной связи обычных 30 секунд мало. */
  seconds?: number;
}
/** Единственная дверь для сообщений. В пробной копии вместо отправки остаётся запись. */
export const send = (db: Db, w: Way, method: string, params: Record<string, unknown> | FormData, body?: string): Promise<{ message_id: number }> =>
  outside(db, { kind: 'telegram', to: w.to, title: w.title ?? tr('Сообщение в Телеграм'), body: body ?? String(params instanceof FormData ? (params.get('caption') ?? '') : (params.text ?? '')), requestId: w.requestId ?? null }, async () => {
    try {
      return await callApi<{ message_id: number }>(w.token(), method, params, { seconds: w.seconds });
    } catch (e) {
      if (e instanceof TelegramError && e.retryAfter !== null) rest(w.botId, e.retryAfter);
      throw e;
    }
  }, () => ({ message_id: 0 }));
/** Ответ человеку, который сейчас смотрит на экран: короткую паузу пережидаем. */
export async function sendNow(db: Db, w: Way, chat: number, m: Post): Promise<number> {
  pace(w.botId, chat);
  for (let i = 0; ; i++) {
    try {
      return (await send(db, w, 'sendMessage', postParams(chat, m))).message_id;
    } catch (e) {
      const wait = e instanceof TelegramError ? e.retryAfter : null;
      if (wait === null || wait > 3 || i > 1) throw e;
      await sleep(wait * 1000);
    }
  }
}
