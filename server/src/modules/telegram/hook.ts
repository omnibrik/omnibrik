// Веб-хук бота: Телеграм приносит сообщения сам на /api/telegram/hook/<id>.
import { config } from '../../config.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { tokenOf, type Bot } from './bots.ts';
import { callApi, UPDATES } from './net.ts';
import { dropReader } from './updates.ts';

export const hookUrl = (id: string): string => new URL(`/api/telegram/hook/${id}`, config.publicUrl).href;
/** Сначала запоминаем слово, потом говорим его Телеграму: первое сообщение может прийти раньше, чем он нам ответит. */
export async function openHook(sql: Sql, bot: Bot): Promise<void> {
  const secret = newToken();
  await sql`update telegram_bots set mode = 'hook', hook_hash = ${tokenHash(secret)}, lease = null, lease_until = null, next_poll_at = now() where id = ${bot.id}`;
  dropReader(bot.id);
  await callApi(tokenOf(bot), 'setWebhook', { url: hookUrl(bot.id), secret_token: secret, allowed_updates: UPDATES, max_connections: 10 });
}
/** Веб-хук поставили до того, как CRM научилась новому виду событий: Телеграм о них молчит, пока адрес не назовут заново. */
export async function freshHook(sql: Sql, bot: Bot): Promise<void> {
  if (bot.mode !== 'hook') return;
  const { allowed_updates: known = [] } = await callApi<{ allowed_updates?: string[] }>(tokenOf(bot), 'getWebhookInfo', {}, { seconds: 15 });
  if (UPDATES.some((x) => !known.includes(x))) await openHook(sql, bot);
}
