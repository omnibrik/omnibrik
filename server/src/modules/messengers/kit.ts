// Общие слова протокола, на котором говорит мост (открытый протокол чатов Matrix). За пределы этой папки они не выходят.
import { dateText, mark, tr } from '@crm/shared/i18n';
import { formatInZone } from '@crm/shared/slots';
import type { BridgeDoor } from '@crm/shared/upgrade/bridges';
import { zoned } from '@crm/shared/zone';
import { ChannelError } from '../../core/channels.ts';
import { faultOf } from '../../core/errors.ts';
import { companyToday, companyZone } from '../../core/lang.ts';
import { doorOf } from '../bridges/state.ts';
import type { Net } from './nets/index.ts';

export const DOMAIN = 'crm.local';
/** От его имени CRM отдаёт мосту команды: право на них в настройке моста есть только у него. */
export const ADMIN = `@admin:${DOMAIN}`;
/** Служебная комната: сюда уходят команды, сюда же приходят ответы бота. */
export const ADMIN_ROOM = `!admin:${DOMAIN}`;
/** С такого начала id события мост берёт остаток как номер сообщения в самом сервисе: повтор уходит с тем же номером, и второго у клиента не будет. */
export const OWN = '~txn:network:';
/** Больше не принимаем и не отправляем. Предел мост спрашивает сам. */
export const MAX_FILE = 100 * 1024 * 1024;

/** Тело запроса моста: чужие данные, вид которых ничем не обещан. */
export type Wire = Record<string, any>;

/** Ответ мосту с ошибкой. 500 не бывает никогда: такой запрос мост не повторяет, и сообщение пропало бы. */
export class WireError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, text = code) {
    super(text);
    this.status = status;
    this.code = code;
  }
}
export const absent = (text = 'Not found') => new WireError(404, 'M_NOT_FOUND', text);
export const refused = (text = 'This chat is not bridged') => new WireError(403, 'M_FORBIDDEN', text);
/** Сейчас не получилось: мост повторит сам, и порядок сообщений не собьётся. */
export const later = () => new WireError(503, 'M_UNKNOWN', 'Temporarily unavailable');

/** Кем мост считает номер. Это id подключения, а не счётчик: после восстановления из копии счётчик выдал бы чужое имя. */
export const userOf = (accountId: string): string => `@n${accountId.replaceAll('-', '')}:${DOMAIN}`;
export const accountOf = (user: string): string | null => {
  const m = /^@n([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12}):crm\.local$/.exec(user);
  return m ? m.slice(1).join('-') : null;
};
/** Это собеседник, а не мы и не сам мост. */
export const isPerson = (net: Net, user: string): boolean => net.ghost.test(user);

/** Срок, который назвал сервис, до целой минуты вверх: сказали «до 14:20», значит, в 14:20 уже можно. */
export const minuteUp = (at: Date): Date => new Date(Math.ceil(at.getTime() / 60_000) * 60_000);
/** Время для человека: часы компании, а если это не сегодня, то и день. */
export function clock(time: Date): string {
  const at = minuteUp(time);
  return zoned(at, companyZone()).date === companyToday() ? formatInZone(at.toISOString(), companyZone()) : dateText(at, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: companyZone() });
}
/** Конец телефона или внутреннего номера. Больше о чате и человеке в журнал не пишется. */
export const tail = (id: string): string => id.replace(/:crm\.local$/, '').replace(/@[a-z.]+$/, '').replace(/\D/g, '').slice(-2) || '--';
export const grumble = (net: Net, what: string, e: unknown): void => console.error(tr('Мост {net}: {what}', { net: net.id, what }), faultOf(e));

export const NO_BRIDGE = mark('Программа моста не отвечает');
/** Вход к мосту для того, кто собирается им воспользоваться. */
export async function needDoor(net: Net): Promise<BridgeDoor> {
  const door = await doorOf(net.id);
  if (!door) throw new ChannelError(tr(NO_BRIDGE));
  return door;
}
