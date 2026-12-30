// Телефон и почта клиента в переписке закрыты так же, как в самой базе клиентов: иначе скрытую часть прочитали бы во «Входящих».
import { coverValue, isCovered, type FieldDef } from '@crm/shared/fields';
import { getChannel, loadInbox } from '../../core/channels.ts';
import { loadFields } from '../../core/rows.ts';
import type { Db } from '../../db.ts';

export interface AddressCover {
  address: (channel: string, address: string) => string;
  /** Пока клиент не представился, диалог называется его адресом. */
  name: (name: string) => string;
  /** Телефон или почта закрыты: искать по их части нельзя. */
  any: boolean;
}
const PHONE = /^\+?\d{7,16}$/;
const MAIL = /^[^\s@]+@[^\s@]+$/;

export async function addressCover(db: Db): Promise<AddressCover> {
  const s = await loadInbox(db);
  const fields = s.baseId ? await loadFields(db, s.baseId) : [];
  const of = (id: string | null): FieldDef | undefined => fields.find((f) => f.id === id && isCovered(f));
  const [phone, email] = [of(s.phoneField), of(s.emailField)];
  const hide = (f: FieldDef | undefined, type: 'phone' | 'email', text: string) => (f ? String(coverValue({ ...f, type, mask: f.type === 'secret' ? 0 : f.mask }, text)) : text);
  return {
    any: !!phone || !!email,
    address: (channel, address) => {
      const kind = getChannel(channel)?.address;
      return kind === 'phone' ? hide(phone, 'phone', address) : kind === 'email' ? hide(email, 'email', address) : address;
    },
    name: (name) => (PHONE.test(name.replace(/[\s()-]/g, '')) ? hide(phone, 'phone', name) : MAIL.test(name) ? hide(email, 'email', name) : name),
  };
}
