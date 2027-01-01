// Каналы переписки на экране: название, значок и то, чем человек узнаёт собеседника.
import { tr } from '@crm/shared/i18n';
import type { ChannelView } from '@crm/shared/talk';
import { useGet } from '../../app/api';

export function useChannels() {
  const { data } = useGet<ChannelView[]>('/inbox/channels');
  const find = (id: string) => data?.find((c) => c.id === id);
  /** Название с пометкой: «WhatsApp, неофициально». Пометка о цене нужна тому, кто подключает, а в переписке она мешает: о деньгах скажет сам шаблон. */
  const title = (id: string): string => { const c = find(id); return c?.note && c.oneByOne ? tr('{name}, {note}', { name: c.name, note: c.note }) : (c?.name ?? id); };
  return {
    list: data ?? [], name: (id: string) => find(id)?.name ?? id, icon: (id: string) => find(id)?.icon ?? 'message-circle', find,
    title,
    /** Канал и наше подключение: «WhatsApp, Отдел продаж». Подключение часто уже названо именем канала, второй раз его не пишем. */
    place: (id: string, account?: string | null): string => { const c = find(id); return !account ? title(id) : c && !(c.note && c.oneByOne) && account.toLowerCase().startsWith(c.name.toLowerCase()) ? account : `${title(id)}, ${account}`; },
    /** По чему человек узнаёт собеседника: телефон, почта, ник или имя. Внутренний номер канала не показываем: если канал назвал телефон или ник, они лежат в label. */
    who: (c: { channel: string; address: string; label?: string; name?: string | null }): string => (find(c.channel)?.address === 'id' ? c.label : c.address) || c.name || '',
  };
}
