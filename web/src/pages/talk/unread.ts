import type { InboxUnread } from '@crm/shared/talk';
import { useGet } from '../../app/api';
/** Сколько моих и свободных диалогов с новыми сообщениями: число у «Входящих» в меню. */
export const useInboxUnread = (on = true): number => useGet<InboxUnread>(on ? '/inbox/unread' : null).data?.unread ?? 0;
