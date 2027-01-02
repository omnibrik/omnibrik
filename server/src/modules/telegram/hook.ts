// Веб-хук бота: Телеграм приносит сообщения сам на /api/telegram/hook/<id>.
import { config } from '../../config.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { tokenOf, type Bot } from './bots.ts';
import { callApi, TelegramError, UPDATES } from './net.ts';
import { dropReader } from './updates.ts';

export const hookUrl = (id: string): string => new URL(`/api/telegram/hook/${id}`, config.publicUrl).href;
const setHook = (bot: Bot, secret: string) => callApi(tokenOf(bot), 'setWebhook', { url: hookUrl(bot.id), secret_token: secret, allowed_updates: UPDATES, max_connections: 10 });
/** Сначала запоминаем слово, потом говорим его Телеграму: первое сообщение может прийти раньше, чем он нам ответит. */
export async function openHook(sql: Sql, bot: Bot): Promise<void> {
  const secret = newToken();
  await sql`update telegram_bots set mode = 'hook', hook_hash = ${tokenHash(secret)}, lease = null, lease_until = null, next_poll_at = now() where id = ${bot.id}`;
  dropReader(bot.id);
  await setHook(bot, secret);
}
/**
 * Веб-хук поставили до того, как CRM научилась новому виду событий: Телеграм о них молчит, пока адрес не назовут заново. Вместе с адресом меняется и слово, а бот в это время работает:
 * разойдись слова у нас и у Телеграма, он перестал бы слышать клиентов. Разойтись они могли и без нас: базу восстановили из копии, где слово ещё прежнее.
 * word: слово, с которым Телеграм только что пришёл. С ним и ставим: база не меняется, и бот слышит клиентов даже после возврата прежней версии CRM. null: слова нет, чиним только разошедшиеся.
 */
export async function freshHook(sql: Sql, bot: Bot, word?: string | null): Promise<void> {
  const was = bot.hook_hash;
  if (bot.mode !== 'hook' || !was) return;
  /** Чужой адрес не трогаем: бота забрали намеренно. deaf: наш же ответ 404, так мы отвечаем на чужое слово, и сообщения ждут у Телеграма. */
  const look = async () => {
    const { url, allowed_updates: known = [], pending_update_count: waits = 0, last_error_message: error = '' } = await callApi<{ url?: string; allowed_updates?: string[]; pending_update_count?: number; last_error_message?: string }>(tokenOf(bot), 'getWebhookInfo', {}, { seconds: 15 });
    const ours = url === hookUrl(bot.id);
    return { old: ours && UPDATES.some((x) => !known.includes(x)), deaf: ours && waits > 0 && /\b404\b/.test(error) };
  };
  const now = await look();
  if (word) return void (now.old && (await setHook(bot, word)));
  if (!now.deaf && (!now.old || word === null)) return;
  const secret = newToken();
  const hash = tokenHash(secret);
  const change = async (from: Buffer, to: Buffer) => (await sql`update telegram_bots set hook_hash = ${to} where id = ${bot.id} and mode = 'hook' and hook_hash = ${from} returning 1 as ok`).length > 0;
  // Слово за это время сменили без нас.
  if (!(await change(was, hash))) return;
  try {
    await setHook(bot, secret);
  } catch (e) {
    // Отказ или запрос не ушёл: у Телеграма прежнее слово. Ответ потерялся: какое из двух, скажет список событий, если он был прежний. Не узнали: остаётся новое, и следующая сверка поставит веб-хук ещё раз, а непринятое Телеграм пока хранит у себя.
    const old = e instanceof TelegramError && !e.unsure && e.code < 500 ? true : now.old ? await look().then((x) => x.old, () => null) : null;
    if (old) await change(hash, was);
    if (old !== false) throw e;
  }
}
