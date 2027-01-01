// Общие слова протокола, на котором говорит мост (открытый протокол чатов Matrix). За пределы этой папки они не выходят.
import { mark, tr } from '@crm/shared/i18n';
import type { BridgeDoor, BridgeNet } from '@crm/shared/upgrade/bridges';
import { ChannelError } from '../../core/channels.ts';
import { faultOf } from '../../core/errors.ts';
import { doorOf } from '../bridges/state.ts';

export const NET: BridgeNet = 'wa';
export const CHANNEL = 'whatsapp_bridge';
export const DOMAIN = 'crm.local';
export const BOT = `@whatsappbot:${DOMAIN}`;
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
export const isPerson = (user: string): boolean => user.startsWith('@whatsapp_');
/** Как мост называет собеседника: у телефона это просто цифры, у скрытого номера «lid-цифры». */
export const peerOf = (chat: string): string => {
  const [id, server = ''] = chat.split('@');
  return `@whatsapp_${server === 's.whatsapp.net' ? id : `${server.replace(/[^a-z]/g, '')}-${id}`}:${DOMAIN}`;
};
export const chatOfPhone = (digits: string): string => `${digits}@s.whatsapp.net`;
export const phoneOfChat = (chat: string): string => /^(\d{5,20})@s\.whatsapp\.net$/.exec(chat)?.[1] ?? '';

/** Больше о чате и человеке в журнал не пишется. */
export const tail = (id: string): string => id.slice(1).replace(/[@:].*$/, '').replace(/\D/g, '').slice(-2) || '--';
export const grumble = (what: string, e: unknown): void => console.error(tr('Мост {net}: {what}', { net: NET, what }), faultOf(e));

export const NO_BRIDGE = mark('Программа моста не отвечает');
/** Вход к мосту для того, кто собирается им воспользоваться. */
export async function needDoor(): Promise<BridgeDoor> {
  const door = await doorOf(NET);
  if (!door) throw new ChannelError(tr(NO_BRIDGE));
  return door;
}
