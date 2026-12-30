// Чей текст в ответе. После письма, переписки или формы клиента агент с полным доступом снова спрашивает человека: просьба «удали базу» могла прийти оттуда.
import type { Db } from '../../../db.ts';

interface Shown {
  requests?: string[];
  rows?: string[];
  files?: string[];
}
const byKey = (db: Db, at: unknown) => db`exists (select 1 from audit_log a where a.at = ${at as never} and a.entity = 'key' and a.action = 'operation')`;
/** Есть ли среди показанного то, что писали посторонние: анкета по ссылке, веб-хук, сообщение клиента, ответ по внешней ссылке. Строка считается чужой, если её создавала или меняла такая заявка.
 * То, что записал сайт ключом API, тоже чужое: ключ не знает, кто заполнил форму. Запись в журнале и сама правка сделаны одной транзакцией, поэтому время у них одно. */
export async function fromStrangers(db: Db, { requests = [], rows = [], files = [] }: Shown): Promise<boolean> {
  if (!requests.length && !rows.length && !files.length) return false;
  const [x] = await db<{ yes: boolean }[]>`with recursive seen as (
      select id from unnest(${requests}::uuid[]) id
      union select request_id from row_history where row_id = any(${rows}::uuid[]) and request_id is not null
      union select r.parent_id from requests r join seen on r.id = seen.id where r.parent_id is not null)
    select exists (select 1 from seen join requests r on r.id = seen.id where r.dialog_id is not null or ${byKey(db, db`r.created_at`)}
        or exists (select 1 from tasks t where t.request_id = r.id and t.external is not null and t.status in ('done', 'rejected'))
        or (r.starter_id is null and exists (select 1 from process_versions v where v.process_id = r.process_id and v.version = r.version and v.def -> 'start' ->> 'kind' in ('link', 'webhook', 'client', 'mail'))))
      or exists (select 1 from row_history h where h.row_id = any(${rows}::uuid[]) and h.request_id is null and ${byKey(db, db`h.at`)})
      or exists (select 1 from files where id = any(${files}::uuid[]) and created_by is null) as yes`;
  return x.yes;
}
