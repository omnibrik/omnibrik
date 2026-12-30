// Действия с людьми для конструктора процессов. Права проверяются у того, кто запустил заявку.
import type { FieldDef } from '@crm/shared/fields';
import { live, phrase, tr } from '@crm/shared/i18n';
import { can } from '@crm/shared/rights';
import { loadUser } from '../../core/access.ts';
import { registerAction, type ActionContext } from '../../core/actions.ts';
import { bad, conflict, forbidden } from '../../core/errors.ts';
import { notify } from '../../core/events.ts';
import { sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import type { Actor } from './limits.ts';
import { changeUser, createUser, setStatus, type Status } from './staff.ts';

async function starter(tx: Db, ctx: ActionContext): Promise<Actor> {
  if (!ctx.starterId) throw bad('Заявку запустил не сотрудник, поэтому не ясно, чьи права проверять. Запустите процесс вручную');
  const user = await loadUser(tx, ctx.starterId);
  if (!user) throw bad('Сотрудник, который запустил заявку, больше не работает. Запустите её заново от другого имени');
  if (!can(user.access, 'users')) throw forbidden('У того, кто запустил заявку, нет права управлять сотрудниками');
  return user;
}

const USER: FieldDef = live({ id: 'userId', name: 'Сотрудник', type: 'user', required: true });
const TEAM: FieldDef = live({ id: 'teamId', name: 'Команда', type: 'team' });

function status(id: string, name: string, about: string, to: Status) {
  registerAction({
    id, name, about, cap: 'users', inputs: [USER], outputs: [],
    run: async (tx, inputs, ctx) => {
      await setStatus(tx, await starter(tx, ctx), String(inputs.userId), to, { requestId: ctx.requestId });
      return {};
    },
  });
}

export function registerUserActions(): void {
  registerAction({
    id: 'user.create', name: tr('Создать вход в CRM'), cap: 'users',
    about: tr('Создаёт сотрудника с логином и временным паролем. Пароль один раз увидит тот, кто запустил заявку. Выдать можно только роль не шире его прав'),
    inputs: [{ id: 'name', name: tr('Имя'), type: 'text', required: true }, { id: 'roleId', name: tr('Роль'), type: 'text', required: true, pick: 'role' }, TEAM],
    outputs: [{ id: 'userId', name: tr('Сотрудник'), type: 'user' }, { id: 'login', name: tr('Логин'), type: 'text' }],
    run: async (tx, inputs, ctx) => {
      const actor = await starter(tx, ctx);
      const name = String(inputs.name).trim().slice(0, 200);
      const u = await createUser(tx, actor, { name, roleIds: [String(inputs.roleId)], teamId: inputs.teamId ? String(inputs.teamId) : null }, { requestId: ctx.requestId });
      await tx`delete from password_slips where expires_at < now()`;
      const [slip] = await tx<{ id: string }[]>`insert into password_slips (user_id, viewer_id, sealed) values (${u.id}, ${actor.id}, ${sealSecret(u.password)}) returning id`;
      await notify(tx, [actor.id], phrase('Создан вход для сотрудника {name}, логин {login}. Временный пароль можно посмотреть один раз', { name, login: u.login }), `/people/password/${slip.id}`);
      return { userId: u.id, login: u.login };
    },
  });
  status('user.block', tr('Закрыть вход сотруднику'), tr('Закрывает все входы сразу. Задачи переходят другим, выданные строки без задач возвращаются в базу'), 'blocked');
  registerAction({
    id: 'user.unblock', name: tr('Открыть вход сотруднику'), about: tr('Возвращает доступ заблокированному сотруднику с прежними ролями и паролем'), cap: 'users', inputs: [USER], outputs: [],
    run: async (tx, inputs, ctx) => {
      const actor = await starter(tx, ctx);
      const [u] = await tx`select status from users where id = ${String(inputs.userId)}`;
      if (u?.status === 'dismissed') throw conflict('Этот сотрудник уволен. Вернуть его можно в разделе «Сотрудники»');
      await setStatus(tx, actor, String(inputs.userId), 'active', { requestId: ctx.requestId });
      return {};
    },
  });
  status('user.dismiss', tr('Уволить сотрудника'), tr('Закрывает вход навсегда, передаёт задачи и отмечает увольнение в карточке сотрудника'), 'dismissed');
  registerAction({
    id: 'user.move', name: tr('Перевести в другую команду'), about: tr('Меняет команду сотрудника и в карточке, и в правах'), cap: 'users', inputs: [USER, { ...TEAM, required: true }], outputs: [],
    run: async (tx, inputs, ctx) => {
      await changeUser(tx, await starter(tx, ctx), String(inputs.userId), { teamId: String(inputs.teamId) }, { requestId: ctx.requestId });
      return {};
    },
  });
}
