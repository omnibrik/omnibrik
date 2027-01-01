// Телефон и почта клиента в переписке закрыты так же, как в самой базе клиентов: иначе скрытую часть прочитали бы во «Входящих».
import { coverValue, isCovered, type FieldDef } from '@crm/shared/fields';
import { getChannel, loadInbox } from '../../core/channels.ts';
import { loadFields } from '../../core/rows.ts';
import type { Db } from '../../db.ts';

export interface AddressCover {
  address: (channel: string, address: string) => string;
  /** Пока клиент не представился, диалог называется его адресом. А в мессенджере телефоном люди называют себя сами. */
  name: (name: string) => string;
  /** Адрес целиком: сам он, имя, подпись и телефон, который назвал канал. */
  contact: <T extends { channel: string; address: string; name: string; label: string; phone: string }>(c: T) => T;
  /** Телефон или почта закрыты: искать по их части нельзя. */
  any: boolean;
}
const PHONE = /^\+?\d{7,16}$/;
/** Телефон внутри текста: «Анна +1 202 555-01-23». Короткие числа не трогаем: это номер дома или заказа. */
const PHONES = /\+?\d(?:[\s().-]*\d){8,15}/g;
const MAIL = /^[^\s@]+@[^\s@]+$/;
const MAILS = /[^\s@<>(),;]+@[^\s@<>(),;]+\.[^\s@<>(),;.]+/g;
/** Это не имя, а телефон или почта целиком. */
export const addressLike = (x: string): boolean => PHONE.test(x.replace(/[\s().-]/g, '')) || MAIL.test(x);
/** Имя, в котором есть телефон или почта. Условие для поиска: по частям закрытое не подбирают. */
export const HIDDEN_NAME = '^[+]?[0-9 ().-]{7,}$|[0-9]([ ().-]*[0-9]){8,}|[^[:space:]]+@[^[:space:]]+';

export async function addressCover(db: Db): Promise<AddressCover> {
  const s = await loadInbox(db);
  const fields = s.baseId ? await loadFields(db, s.baseId) : [];
  const of = (id: string | null): FieldDef | undefined => fields.find((f) => f.id === id && isCovered(f));
  const [phone, email] = [of(s.phoneField), of(s.emailField)];
  const hide = (f: FieldDef | undefined, type: 'phone' | 'email', text: string) => (f && text ? String(coverValue({ ...f, type, mask: f.type === 'secret' ? 0 : f.mask }, text)) : text);
  const name = (x: string) => {
    if (PHONE.test(x.replace(/[\s()-]/g, ''))) return hide(phone, 'phone', x);
    if (MAIL.test(x)) return hide(email, 'email', x);
    const seen = phone ? x.replace(PHONES, (p) => hide(phone, 'phone', p)) : x;
    return email ? seen.replace(MAILS, (m) => hide(email, 'email', m)) : seen;
  };
  /** Внутренний номер канала бывает собран из телефона: phone:12025550123, 12025550123@server. known: телефон этого клиента. */
  const inner = (x: string, known: string) => {
    const digits = known.replace(/\D/g, '');
    const made = /^phone:/.test(x) || /^\+?\d{9,16}[@:]/.test(x) || (digits.length >= 7 && x.replace(/\D/g, '').includes(digits));
    return phone && made ? x.replace(/\+?\d{7,16}/, (p) => hide(phone, 'phone', p)) : x;
  };
  const address = (channel: string, x: string, known = '') => {
    const kind = getChannel(channel)?.address;
    return kind === 'phone' ? hide(phone, 'phone', x) : kind === 'email' ? hide(email, 'email', x) : kind === 'nick' ? x : inner(x, known);
  };
  return { any: !!phone || !!email, address: (channel, x) => address(channel, x), name, contact: (c) => ({ ...c, address: address(c.channel, c.address, c.phone), name: name(c.name), label: name(c.label), phone: hide(phone, 'phone', c.phone) }) };
}
