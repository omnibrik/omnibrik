// Кому сообщать об обновлениях и пожеланиях: так решила компания в «Правилах».
import { choiceOf } from '../../core/choices.ts';
import type { Db } from '../../db.ts';

export async function tellWhom(db: Db): Promise<string[]> {
  const all = (await choiceOf(db, 'updateTell')) === 'settings';
  return (await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
    where u.status = 'active' and u.kind = 'person' and (r.is_admin ${all ? db`or exists (select 1 from grants g where g.role_id = r.id and g.object = 'cap' and g.object_id = 'settings' and g.rights = 'true')` : db``})`).map((u) => u.id);
}
