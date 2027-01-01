// Каналы переписки на экране: название, значок и то, чем человек узнаёт собеседника.
import { tr } from '@crm/shared/i18n';
import type { ChannelView, DialogCard } from '@crm/shared/talk';
import { useGet } from '../../app/api';

export function useChannels() {
  const { data } = useGet<ChannelView[]>('/inbox/channels');
  const find = (id: string) => data?.find((c) => c.id === id);
  /** Название с пометкой: «WhatsApp, неофициально». Пометка о цене нужна тому, кто подключает, а в переписке она мешает: о деньгах скажет сам шаблон. */
  const title = (id: string): string => { const c = find(id); return c?.note && c.oneByOne ? tr('{name}, {note}', { name: c.name, note: c.note }) : (c?.name ?? id); };
  /** Канал и наше подключение: «WhatsApp, Отдел продаж». Подключение часто уже названо именем канала, второй раз его не пишем. */
  const place = (id: string, account?: string | null): string => { const c = find(id); return !account || account.toLowerCase() === c?.name.toLowerCase() ? title(id) : c && !(c.note && c.oneByOne) && account.toLowerCase().startsWith(c.name.toLowerCase()) ? account : `${title(id)}, ${account}`; };
  const name = (id: string) => find(id)?.name ?? id;
  return {
    list: data ?? [], name, icon: (id: string) => find(id)?.icon ?? 'message-circle', find,
    title, place,
    /** Откуда пишет клиент. Номеров у мессенджера несколько: вместо его названия стоит название нашего номера, логотип рядом и так скажет, что это. */
    ways: (d: Pick<DialogCard, 'channels' | 'doors'>): { key: string; channel: string; name: string; title: string }[] => d.channels.flatMap((c) => {
      const ours = d.doors?.filter((x) => x.channel === c) ?? [];
      return ours.length ? ours.map((x) => ({ key: `${c}|${x.name}`, channel: c, name: x.name, title: place(c, x.name) })) : [{ key: c, channel: c, name: name(c).split(',')[0], title: title(c) }];
    }),
    /** По чему человек узнаёт собеседника: телефон, почта, ник или имя. Внутренний номер канала не показываем: если канал назвал телефон или ник, они лежат в label. */
    who: (c: { channel: string; address: string; label?: string; name?: string | null }): string => (find(c.channel)?.address === 'id' ? c.label : c.address) || c.name || '',
  };
}
