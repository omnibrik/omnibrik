// Номера, открытые не всем, и те, кто читает их не сам: процесс и веб-хук получают сообщения без человека, поэтому спрашиваем с того, кто их настроил.
// Почтовых ящиков и ботов Телеграма здесь нет: они лежат в своих таблицах, и то, что уже работает с ними, не останавливается.
import type { Access } from '@crm/shared/rights';
import { loadAccess } from '../../core/access.ts';
import { findAccount, isOpen, opensTo, type Door } from '../../core/accounts.ts';
import type { Db } from '../../db.ts';

/** Работает ли человек до сих пор, не смотрим: из-за увольнения администратора заявки не должны перестать создаваться. */
async function accessOf(db: Db, userId: string | null): Promise<Access | null> {
  const [u] = userId ? await db<{ team_id: string | null }[]>`select team_id from users where id = ${userId}` : [];
  return u ? loadAccess(db, userId!, u.team_id) : null;
}
/** Открыт ли номер тому, кто опубликовал процесс или настроил веб-хук. */
export async function numberOpenTo(db: Db, userId: string | null, channel: string, account: string): Promise<boolean> {
  const door = await findAccount(db, channel, account);
  if (!door || isOpen(door)) return true;
  const access = await accessOf(db, userId);
  return !!access && opensTo(door, access);
}
/** Номера, закрытые от этого человека. Отключённые не в счёт: новых сообщений в них нет. */
export async function shutNumbers(db: Db, a: Access): Promise<{ channel: string; name: string }[]> {
  const list = await db<(Door & { channel: string; name: string })[]>`select channel, name, role_ids, team_ids from channel_accounts where archived_at is null order by name`;
  return list.filter((x) => !opensTo(x, a)).map(({ channel, name }) => ({ channel, name }));
}
/** Для проверки перед публикацией: чьи сообщения процесс этого человека не возьмёт. Ключу открыто меньше, чем хозяину, но опубликованное по ключу записано на хозяина, поэтому и права берём его. */
export async function shutToAuthor(db: Db, userId: string): Promise<{ shut?: { channel: string; name: string }[] }> {
  const access = await accessOf(db, userId);
  const shut = access ? await shutNumbers(db, access) : [];
  return shut.length ? { shut } : {};
}
