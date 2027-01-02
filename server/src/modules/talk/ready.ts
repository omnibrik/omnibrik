// Каналы вместе с тем, что с ними сейчас в этой компании. Отсюда это берут выбор канала на экране и проверка процесса.
import type { ChannelView } from '@crm/shared/talk';
import { netOf } from '@crm/shared/upgrade/bridges';
import { config } from '../../config.ts';
import { hiddenWay } from '../../core/channel-rules.ts';
import { allChannels, channelView, offLimits } from '../../core/channels.ts';
import type { Db } from '../../db.ts';

/** Пробная копия наружу не ходит, и подключений у неё нет: об отключённых каналах она молчит. */
export async function channelsNow(db: Db): Promise<ChannelView[]> {
  // Номер через мост мастер заводит раньше, чем в него войдут: канал уже виден, а сообщений оттуда ещё не бывает.
  const live = new Map((await db<{ channel: string; entered: boolean }[]>`select a.channel, bool_or(coalesce(m.state, 'new') <> 'new') as entered from channel_accounts a left join messenger_accounts m on m.account_id = a.id where a.archived_at is null group by a.channel`).map((x) => [x.channel, x.entered || netOf(x.channel) === null]));
  const out: ChannelView[] = [];
  for (const c of allChannels()) {
    const shut = offLimits(c) !== null;
    const off = !config.sandbox && (shut || (!live.get(c.id) && (!!c.connect || (await c.state?.(db))?.tone === 'off')));
    const hidden = !live.has(c.id) && (shut || (await hiddenWay(db, c.id)) !== null);
    out.push({ ...channelView(c), ...(off ? { off: true } : {}), ...(hidden ? { hidden: true } : {}) });
  }
  return out;
}
