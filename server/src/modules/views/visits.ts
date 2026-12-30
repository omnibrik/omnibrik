// Чем человек пользуется чаще: порядок группы «Мои процессы» в боковом меню.
import type { Db, Fragment } from '../../db.ts';

/** Вес на сейчас. Старые нажатия весят меньше, поэтому заброшенный процесс сам уступает место. */
export const weightNow = (db: Db): Fragment => db`process_visits.weight * power(0.5, extract(epoch from now() - process_visits.visited_at) / 2592000)` as Fragment;

/** Человек открыл заявки процесса или запустил его. */
export async function visitProcess(db: Db, userId: string, processId: string): Promise<void> {
  await db`insert into process_visits (user_id, process_id) values (${userId}, ${processId})
    on conflict (user_id, process_id) do update set weight = ${weightNow(db)} + 1, visited_at = now()`;
}
