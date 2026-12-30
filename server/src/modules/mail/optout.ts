// Отписавшиеся от рассылок. Обычно отписка действует для всех ящиков сразу. Компания может решить, что только для того, от которого
// человек отписался (правило mailOff): тогда ссылка в письме помнит ящик, а страница предлагает и полную отписку.
import type { OptOut } from '@crm/shared/mail';
import { config } from '../../config.ts';
import { choiceOf } from '../../core/choices.ts';
import { newToken } from '../../core/security.ts';
import type { Db } from '../../db.ts';

export const offByBox = async (db: Db): Promise<boolean> => (await choiceOf(db, 'mailOff')) === 'box';
/** Ящики, от которых адрес отписан отдельно. Пока действует общее правило, хватает любого из них. */
const boxOff = (db: Db, address: unknown, boxId: string | null, own: boolean) => db`exists (select 1 from mail_box_offs o where o.address = ${address as string} ${own ? db`and o.mailbox_id::text = ${boxId}` : db``})`;

/** token стоит в ссылке «Отписаться»: по нему нельзя узнать и отписать кого-то другого. boxId: с какого ящика пишут. own: отписка у каждого ящика своя. */
export async function personOf(db: Db, address: string, boxId: string | null = null): Promise<{ token: string; off: boolean; own: boolean }> {
  const own = await offByBox(db);
  const [p] = await db<{ token: string; off: boolean }[]>`insert into mail_people (address, token) values (${address}, ${newToken()})
    on conflict (address) do update set address = excluded.address returning token, off_at is not null or ${boxOff(db, address, boxId, own)} as off`;
  return { ...p, own };
}
/** box: ящик из ссылки, если отписка только от него. */
export async function byToken(db: Db, token: string, boxId?: string): Promise<{ address: string; off: boolean; box: string | null } | null> {
  const [p] = await db<{ address: string; everywhere: boolean }[]>`select address, off_at is not null as everywhere from mail_people where token = ${token}`;
  if (!p) return null;
  const own = await offByBox(db);
  const [b] = own && boxId ? await db<{ address: string }[]>`select address from mailboxes where id = ${boxId}` : [];
  const [{ off }] = await db<{ off: boolean }[]>`select ${boxOff(db, p.address, b ? boxId! : null, own)} as off`;
  return { address: p.address, off: p.everywhere || off, box: p.everywhere ? null : (b?.address ?? null) };
}
export async function optOut(db: Db, token: string, how: OptOut['how'], boxId?: string): Promise<boolean> {
  if (boxId && (await offByBox(db))) {
    const [one] = await db`insert into mail_box_offs (address, mailbox_id, how) select p.address, b.id, ${how} from mail_people p join mailboxes b on b.id = ${boxId} where p.token = ${token}
      on conflict (address, mailbox_id) do update set how = mail_box_offs.how returning 1`;
    if (one) return true;
  }
  return (await db`update mail_people set off_at = coalesce(off_at, now()), how = coalesce(how, ${how}) where token = ${token} returning 1`).length > 0;
}
export async function optIn(db: Db, by: { token: string } | { address: string }): Promise<boolean> {
  const who = 'token' in by ? db`select address from mail_people where token = ${by.token}` : db`select ${by.address}::text as address`;
  const boxes = await db`delete from mail_box_offs where address in (${who}) returning 1`;
  return (await db`update mail_people set off_at = null, how = null where address in (${who}) and off_at is not null returning 1`).length + boxes.length > 0;
}

/** Страница для человека и адрес для кнопки в самой почте: та отправляет POST и страниц не открывает (RFC 8058). */
const suffix = (token: string, boxId?: string | null) => token + (boxId ? `?b=${boxId}` : '');
export const pageUrl = (token: string, boxId?: string | null): string => `${config.publicUrl}/unsubscribe/${suffix(token, boxId)}`;
export const clickUrl = (token: string, boxId?: string | null): string => `${config.publicUrl}/api/mail/unsubscribe/${suffix(token, boxId)}`;
export const LETTER_SUBJECT = 'unsubscribe';
/** Тема письма, которое отправляет почта, если адрес сайта ей не подошёл. */
export const tokenIn = (subject: string): string | null => /^unsubscribe ([\w-]{43})$/.exec(subject.trim())?.[1] ?? null;
