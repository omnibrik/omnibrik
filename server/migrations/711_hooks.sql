-- События для веб-хуков. Их записывают сами таблицы: какой бы код ни менял строку или заявку, событие не потеряется.

alter table webhooks add column details boolean not null default false; -- добавлять номер, название, состояние и имена
alter table webhooks add column personal boolean not null default false; -- разрешены поля с личными данными
alter table webhooks add column failing_since timestamptz; -- с какого времени нет ни одного успеха

-- Своя очередь: загрузка десяти тысяч строк не должна задержать общую.
create table webhook_events (
  id bigint generated always as identity primary key,
  event text not null,
  object_id uuid not null,
  base_id uuid,
  process_id uuid,
  user_id uuid,
  data jsonb not null default '{}',
  at timestamptz not null default now()
);

-- Записывает событие, только если его кто-то ждёт.
create function hook_note(p_event text, p_object uuid, p_base uuid, p_process uuid, p_user uuid, p_data jsonb) returns void language plpgsql as $$
begin
  if exists (select 1 from webhooks where active and archived_at is null and p_event = any(events)
      and (p_base is null or base_ids is null or p_base = any(base_ids)) and (p_process is null or process_ids is null or p_process = any(process_ids))) then
    insert into webhook_events (event, object_id, base_id, process_id, user_id, data) values (p_event, p_object, p_base, p_process, p_user, p_data);
  end if;
end $$;

create function hook_row() returns trigger language plpgsql as $$
declare r rows;
begin
  select * into r from rows where id = new.row_id;
  -- Вернувшаяся из корзины строка для получателя снова появилась.
  perform hook_note(case new.event when 'change' then 'row.changed' when 'delete' then 'row.deleted' else 'row.created' end, new.row_id, r.base_id, null, new.user_id,
    jsonb_build_object('row', r.data, 'owner', r.owner_id, 'team', r.team_id, 'changed', case when new.event = 'change' then (select coalesce(jsonb_agg(k), '[]') from jsonb_object_keys(new.changes) k) end));
  return null;
end $$;
create trigger row_history_hook after insert on row_history for each row execute function hook_row();

create function hook_request() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    perform hook_note('request.started', new.id, null, new.process_id, new.starter_id, '{}');
  elsif new.status = 'error' then
    perform hook_note('request.stuck', new.id, null, new.process_id, null, jsonb_build_object('reason', new.error));
  elsif new.status in ('done', 'failed', 'cancelled') then
    perform hook_note('request.finished', new.id, null, new.process_id, null, jsonb_build_object('status', new.status));
  end if;
  return null;
end $$;
create trigger requests_hook_new after insert on requests for each row execute function hook_request();
create trigger requests_hook_status after update of status on requests for each row when (old.status is distinct from new.status) execute function hook_request();

create function hook_task() returns trigger language plpgsql as $$
declare p uuid;
begin
  select process_id into p from requests where id = new.request_id;
  if tg_op = 'INSERT' then
    perform hook_note('task.created', new.id, null, p, null, '{}');
  elsif old.status = 'open' and new.status in ('done', 'rejected') then
    perform hook_note('task.done', new.id, null, p, new.done_by, jsonb_build_object('status', new.status));
  elsif old.blocked_at is null and new.blocked_at is not null and new.status = 'open' then
    perform hook_note('request.stuck', new.request_id, null, p, new.assignee_id, jsonb_build_object('reason', new.blocked_note, 'task', new.id));
  end if;
  return null;
end $$;
create trigger tasks_hook_new after insert on tasks for each row execute function hook_task();
create trigger tasks_hook_done after update of status, blocked_at on tasks for each row execute function hook_task();

create function hook_message() returns trigger language plpgsql as $$
begin
  perform hook_note('message.received', new.id, null, null, null, jsonb_build_object('dialog', new.dialog_id));
  return null;
end $$;
create trigger client_messages_hook after insert on client_messages for each row when (new.incoming) execute function hook_message();

create function hook_person() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' or (old.status = 'dismissed' and new.status = 'active') then
    perform hook_note('person.hired', new.id, null, null, null, '{}');
  elsif new.status = 'dismissed' and old.status <> 'dismissed' then
    perform hook_note('person.dismissed', new.id, null, null, null, '{}');
  end if;
  return null;
end $$;
create trigger users_hook_new after insert on users for each row execute function hook_person();
create trigger users_hook_status after update of status on users for each row execute function hook_person();
