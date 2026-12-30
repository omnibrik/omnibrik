// Возврат доступа администратору, который потерял пароль и второй шаг. Только с самого сервера: маршрута и операции для этого нет и быть не должно.
import { phrase, tr } from '@crm/shared/i18n';
import { bad } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { hashPassword, temporaryPassword } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { dropSessions } from '../auth/session.ts';

/** login: кому вернуть доступ. Без него подходит единственный администратор. unblock: заодно снять блокировку. */
export async function resetAdmin(sql: Sql, o: { login?: string; unblock?: boolean } = {}): Promise<{ login: string; name: string; password: string }> {
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  return sql.begin(async (tx) => {
    const list = await tx<{ id: string; login: string; name: string; status: string }[]>`select u.id, u.login, u.name, u.status from users u
      where u.status <> 'dismissed' and u.kind = 'person' and exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_admin) order by u.created_at for update of u`;
    const names = list.map((x) => x.login).join(', ');
    const u = o.login ? list.find((x) => x.login === o.login!.trim().toLowerCase()) : list.filter((x) => x.status === 'active').length === 1 ? list.find((x) => x.status === 'active') : list.length === 1 ? list[0] : undefined;
    if (!u) throw bad(!list.length ? tr('В системе нет ни одного администратора') : o.login ? tr('Администратора с логином {login} нет. Есть: {names}', { login: o.login, names }) : tr('Администраторов несколько, назовите логин: {names}', { names }));
    if (u.status !== 'active' && !o.unblock) throw bad(tr('Вход сотрудника {login} закрыт. Чтобы заодно открыть его, добавьте --unblock', { login: u.login }));
    await tx`update users set password_hash = ${hash}, must_change_password = true, status = 'active', updated_at = now() where id = ${u.id}`;
    for (const table of ['signin_ways', 'signin_backups', 'signin_contacts', 'telegram_people', 'password_slips']) await tx`delete from ${tx(table)} where user_id = ${u.id}`;
    await dropSessions(tx, u.id);
    await tx`delete from login_attempts where login = ${u.login} and not ok`;
    await audit(tx, { userId: null, action: 'reset_admin', entity: 'user', entityId: u.id, title: u.name, data: { from: 'server', ...(u.status !== 'active' ? { unblocked: true } : {}) } });
    const others = list.filter((x) => x.id !== u.id && x.status === 'active').map((x) => x.id);
    await notify(tx, others, phrase('Доступ администратора {name} сброшен командой на сервере: новый пароль, второй шаг снят. Если это сделал не хозяин сервера, срочно проверьте сервер', { name: u.name }), '/people', 'system');
    return { login: u.login, name: u.name, password };
  }) as Promise<{ login: string; name: string; password: string }>;
}
