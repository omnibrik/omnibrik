// Есть ли что ставить на этот сервер. Узнать об этом нужно до предупреждения, ролей и ключей, а не после них.
import type { BridgesPage, BridgeView } from '@crm/shared/upgrade/bridges';

/** Программы нет, не ставится и взять её сейчас неоткуда. */
export const nothingToInstall = (b: Pick<BridgeView, 'version' | 'next' | 'job'>): boolean => b.version === null && !b.next && !b.job;
/** Список проверенных программ есть, а для этого сервера в нём ничего: например, процессор другой. Самого списка нет: это поправимо, и причину называет мастер. */
export function isLater(page: BridgesPage | undefined, channel: string): boolean {
  const b = page?.bridges.find((x) => x.channel === channel);
  return !!b && nothingToInstall(b) && !page!.off && page!.list.no !== null;
}
