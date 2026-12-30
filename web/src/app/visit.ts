import type { Me } from '@crm/shared/directory';
import { api, queryClient } from './api';

/** Человек открыл процесс: точка «новый» гаснет сразу. Место в «Моих процессах» поменяется при следующем обновлении меню, иначе пункт убежал бы из-под руки. */
export function visitProcess(processId: string): void {
  void api.post('/data/menu/visit', { processId }).then(() => {
    queryClient.setQueryData<Me>(['/me'], (me) => me && { ...me, menu: me.menu.map((e) => (e.mine ? { ...e, items: e.items!.map((x) => (x.id === processId ? { ...x, fresh: false } : x)) } : e)) });
  }).catch(() => {});
}
