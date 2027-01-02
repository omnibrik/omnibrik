// Телефон и почта клиента в переписке закрыты так же, как в самой базе клиентов: иначе скрытую часть прочитали бы во «Входящих».
import { coverValue, isCovered, type FieldDef } from '@crm/shared/fields';
import { inEvery, tr } from '@crm/shared/i18n';
import { baseGrant } from '@crm/shared/rights';
import { loadUser, type SessionUser } from '../../core/access.ts';
import { getChannel, loadInbox } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { loadFields } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { visibleFields } from '../bases/common.ts';

export interface AddressCover {
  address: (channel: string, address: string) => string;
  /** Пока клиент не представился, диалог называется его адресом. А в мессенджере телефоном люди называют себя сами. */
  name: (name: string) => string;
  /** Как назвать диалог. Имя закрыто целиком: его номером, иначе безымянные клиенты слились бы в один. */
  dialog: (d: { name: string; no: number }) => string;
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
/** Сервис не назвал телефон собеседника: вместо него подпись с концом внутреннего номера. */
export const hiddenLabel = (end: string): string => tr('Скрытый номер, …{n}', { n: end });
/** То же там, где телефонов и не ждут: у человека нет ни имени, ни @имени. */
export const namelessLabel = (end: string): string => tr('Без имени, …{n}', { n: end });
/** Подпись записана на языке системы, а читает её каждый на своём. */
function resay(x: string): string {
  if (!x.includes('…')) return x;
  for (const say of [hiddenLabel, namelessLabel]) {
    for (const [a, b] of inEvery(() => say('|')).map((s) => s.split('|'))) {
      const end = x.slice(a.length, x.length - b.length);
      if (/^(\d\d|--)$/.test(end) && x === a + end + b) return say(end);
    }
  }
  return x;
}
/** Это не имя, а телефон или почта целиком. */
export const addressLike = (x: string): boolean => PHONE.test(x.replace(/[\s().-]/g, '')) || MAIL.test(x);
/** Имя, в котором есть телефон или почта. Условие для поиска: по частям закрытое не подбирают. */
export const HIDDEN_NAME = '^[+]?[0-9 ().-]{7,}$|[0-9]([ ().-]*[0-9]){8,}|[^[:space:]]+@[^[:space:]]+';

/** Кому и как назвать этот диалог в уведомлении: у роли, которой телефон закрыт, в нём вместо телефона номер диалога. */
export async function namesFor(db: Db, ids: string[], d: { name: string; no: number }): Promise<Map<string, string[]>> {
  // Ни телефона, ни почты в имени нет: прятать нечего, и права можно не спрашивать.
  if (!/\d(?:[\s().-]*\d){6,}|@/.test(d.name)) return new Map([[d.name, ids]]);
  const out = new Map<string, string[]>();
  for (const id of new Set(ids)) {
    const name = (await addressCover(db, (await loadUser(db, id)) ?? undefined)).dialog(d);
    out.set(name, [...(out.get(name) ?? []), id]);
  }
  return out;
}

const DOTS = '•••';
/** u: чьими глазами. Поле, которое закрыто всем его ролям, закрыто и здесь, причём целиком. Без сотрудника действует только то, что скрыто для всех. */
export async function addressCover(db: Db, u?: SessionUser): Promise<AddressCover> {
  const s = await loadInbox(db);
  const fields = s.baseId ? await loadFields(db, s.baseId) : [];
  const own = u && s.baseId ? baseGrant(u.access, s.baseId) : null;
  // Ключу база клиентов бывает не открыта, но закрытое от самого человека он здесь всё равно не увидит: список кладёт narrow в core/operations.ts.
  const grant = own && u!.key && own.view === 'none' ? { ...own, hidden: u!.access.roles.flatMap((r) => r.bases[s.baseId!]?.hidden ?? []) } : own;
  const shut = grant?.view === 'none' && !(await choiceOf(db, 'inboxContacts'));
  const open = new Set((shut ? [] : u && grant ? visibleFields(u, fields, grant) : fields).map((f) => f.id));
  const of = (id: string | null): (FieldDef & { gone?: boolean }) | undefined => { const f = fields.find((x) => x.id === id); return f && (!open.has(f.id) ? { ...f, gone: true } : isCovered(f) ? f : undefined); };
  const [phone, email] = [of(s.phoneField), of(s.emailField)];
  const hide = (f: (FieldDef & { gone?: boolean }) | undefined, type: 'phone' | 'email', text: string) => (f && text ? (f.gone ? DOTS : String(coverValue({ ...f, type, mask: f.type === 'secret' ? 0 : f.mask }, text))) : text);
  const name = (raw: string) => {
    const x = resay(raw);
    if (PHONE.test(x.replace(/[\s()-]/g, ''))) return hide(phone, 'phone', x);
    if (MAIL.test(x)) return hide(email, 'email', x);
    const seen = phone ? x.replace(PHONES, (p) => hide(phone, 'phone', p)) : x;
    return email ? seen.replace(MAILS, (m) => hide(email, 'email', m)) : seen;
  };
  /** Внутренний номер канала бывает собран из телефона: phone:12025550123, 12025550123@server. known: телефон этого клиента, как его назвал или подписал канал. */
  const inner = (x: string, known: string) => {
    const digits = known.replace(/\D/g, '');
    const made = /^phone:/.test(x) || /^\+?\d{9,16}[@:]/.test(x) || (digits.length >= 7 && x.replace(/\D/g, '').includes(digits));
    return phone && made ? x.replace(/\+?\d{7,16}/, (p) => hide(phone, 'phone', p)) : x;
  };
  const address = (channel: string, x: string, known = '') => {
    const kind = getChannel(channel)?.address;
    return kind === 'phone' ? hide(phone, 'phone', x) : kind === 'email' ? hide(email, 'email', x) : kind === 'nick' ? x : inner(x, known);
  };
  const dialog = (d: { name: string; no: number }) => { const shown = name(d.name); return shown === DOTS ? tr('Диалог № {no}', { no: d.no }) : shown; };
  return { any: !!phone || !!email, address: (channel, x) => address(channel, x), name, dialog, contact: (c) => ({ ...c, address: address(c.channel, c.address, c.phone || (PHONE.test(c.label.replace(/[\s().-]/g, '')) ? c.label : '')), name: name(c.name), label: name(c.label), phone: hide(phone, 'phone', c.phone) }) };
}
