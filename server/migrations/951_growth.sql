-- Чтобы накопленное не замедляло работу. Измерено на 100 000 строк и 50 000 заявок.

-- Список заявок. Сама заявка тяжёлая: в ней ответы и состояние всех шагов. Номера для списка и общее число берутся отсюда, без чтения заявок.
create index requests_list on requests (created_at desc, id) include (process_id, status, starter_id, team_id);
-- Отчёты за период.
create index requests_finished on requests (finished_at) where finished_at is not null;
create index tasks_done on tasks (done_at) where done_at is not null;
create index tasks_created on tasks using brin (created_at);
create index issued_when on issued_rows using brin (issued_at);

-- Каким ролям открыта заявка. То же, что requests.watch_roles, но для вопроса «какие заявки открыты роли» её не нужно читать целиком.
create table request_watchers (
  role_id uuid not null references roles on delete cascade,
  request_id uuid not null references requests on delete cascade,
  primary key (role_id, request_id)
);
create index request_watchers_request on request_watchers (request_id);
create function keep_watchers() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then delete from request_watchers where request_id = new.id and role_id <> all(new.watch_roles); end if;
  insert into request_watchers (role_id, request_id) select id, new.id from roles where id = any(new.watch_roles) on conflict do nothing;
  return null;
end $$;
create trigger requests_watched after insert on requests for each row when (new.watch_roles <> '{}') execute function keep_watchers();
create trigger requests_rewatched after update of watch_roles on requests for each row when (new.watch_roles is distinct from old.watch_roles) execute function keep_watchers();
insert into request_watchers (role_id, request_id) select distinct o.id, r.id from requests r cross join lateral unnest(r.watch_roles) w(id) join roles o on o.id = w.id;

-- Выдача по порядку поступления: первые в очереди находятся сразу, с какого бы конца она ни шла.
create index rows_queue on rows (base_id, created_at, id) where deleted_at is null;
-- Когда начало очереди разобрано, занятые строки собираются разом: выданные в том же ключе и те, что у кого-то на руках.
create index issued_key on issued_rows (scope_key, status) include (row_id, issued_at);
create index issued_active on issued_rows (row_id) where status = 'active';

-- Счётчик непрочитанного виден на каждой странице, а прочитанных уведомлений у человека тысячи.
create index notifications_unread on notifications (user_id) where read_at is null;
