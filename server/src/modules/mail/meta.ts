// То, что почта хранит у сообщения в client_messages.meta.mail.
import type { Json } from '@crm/shared/fields';

export interface MailMeta {
  subject?: string;
  /** Текст с разметкой, из которого собрано письмо. Скрытое в нём с точками. */
  marks?: string;
  /** Настоящий текст лежит отдельно и придёт в Outgoing.text. */
  sealed?: boolean;
  bulk?: boolean;
  full?: boolean;
  doubt?: boolean;
  writer?: string | null;
  refs?: string[];
}
export const mailOf = (meta: Record<string, Json> | undefined): MailMeta => (meta?.mail ?? {}) as MailMeta;
