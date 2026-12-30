-- Телеграм: боты, привязка сотрудников, группы, приём и отправка.

create table telegram_bots (
  id uuid primary key default uuidv7(),
  name text not null,
  kind text not null check (kind in ('staff', 'client')),
  team_id uuid references teams, -- бот только для этой команды; null: для всех
  tg_id bigint, -- номер бота в Телеграме; null: токен ещё не вписан
  username text not null default '',
  secret bytea, -- токен, зашифрован ключом сервера
  mode text not null default 'poll' check (mode in ('poll', 'hook')),
  hook_hash bytea, -- хеш секретного заголовка веб-хука
  menu jsonb not null default '[]',
  greeting text not null default '',
  status text not null default 'new' check (status in ('new', 'ok', 'error')),
  error text,
  seen_at timestamptz, -- когда бот в последний раз ответил или прислал новое
  next_update bigint not null default 0,
  fails int not null default 0,
  next_poll_at timestamptz not null default now(),
  lease uuid, -- кто сейчас читает: бота в каждый момент читает один процесс сервера
  lease_until timestamptz,
  archived_at timestamptz,
  created_by uuid references users,
  created_at timestamptz not null default now()
);
create unique index telegram_bots_tg on telegram_bots (tg_id) where archived_at is null;
create unique index telegram_bots_name on telegram_bots (lower(name)) where archived_at is null;

-- Входящее. Сначала записывается, потом разбирается: обрыв ничего не теряет, а повтор узнаётся по номеру.
create table telegram_updates (
  bot_id uuid not null references telegram_bots on delete cascade,
  update_id bigint not null,
  chat text not null, -- сообщения одного чата разбираются по очереди
  body jsonb, -- после разбора стирается: внутри чужая переписка
  attempts int not null default 0,
  busy_until timestamptz,
  done_at timestamptz,
  at timestamptz not null default now(),
  primary key (bot_id, update_id)
);
create index telegram_updates_todo on telegram_updates (bot_id, chat, update_id) where done_at is null;
create index telegram_updates_old on telegram_updates (done_at) where done_at is not null;

-- Один аккаунт Телеграма привязан к одному сотруднику, и наоборот.
create table telegram_people (
  user_id uuid primary key references users on delete cascade,
  tg_id bigint not null unique,
  bot_id uuid references telegram_bots, -- через какого бота приходят уведомления; null: бота отключили
  username text not null default '',
  name text not null default '',
  kinds text[] not null default '{}',
  quiet_from text, -- ЧЧ:ММ по часам компании
  quiet_to text,
  stopped_at timestamptz, -- человек остановил бота
  created_at timestamptz not null default now()
);
create index telegram_people_bot on telegram_people (bot_id);

create table telegram_links (
  user_id uuid primary key references users on delete cascade,
  hash bytea not null unique,
  bot_id uuid not null references telegram_bots on delete cascade,
  expires_at timestamptz not null
);

-- На чём остановился разговор: форма, которую заполняют, или причина отказа, которую ждёт бот.
create table telegram_talks (
  bot_id uuid not null references telegram_bots on delete cascade,
  tg_id bigint not null,
  state jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (bot_id, tg_id)
);

create table telegram_groups (
  id uuid primary key default uuidv7(),
  bot_id uuid not null references telegram_bots,
  name text not null,
  chat_id bigint, -- null: описание есть, а чат ещё не выбран
  title text not null default '', -- как чат называется в Телеграме
  added_by uuid references users, -- кто добавил бота; null: человек, которого CRM не знает
  added_name text not null default '',
  gone_at timestamptz, -- бота из чата убрали
  rules jsonb not null default '[]', -- [{ processId, stepIds, events }]
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index telegram_groups_chat on telegram_groups (bot_id, chat_id) where archived_at is null;
create unique index telegram_groups_name on telegram_groups (lower(name)) where archived_at is null;

-- Очередь отправки. Кодов входа здесь не бывает никогда.
create table telegram_jobs (
  id bigint generated always as identity primary key,
  bot_id uuid not null references telegram_bots on delete cascade,
  user_id uuid references users on delete cascade,
  group_id uuid references telegram_groups on delete cascade,
  chat_id bigint, -- ответ бота, который не ушёл сразу, или запрос о самом чате
  notification_id uuid references notifications on delete cascade,
  request_id uuid references requests on delete cascade,
  payload jsonb not null default '{}', -- { text } от процесса, { event, taskId } для группы, { method, params } для готового запроса
  silent boolean not null default false,
  attempts int not null default 0,
  next_at timestamptz not null default now(),
  busy_until timestamptz,
  error text,
  created_at timestamptz not null default now()
);
create index telegram_jobs_next on telegram_jobs (next_at);
create index telegram_jobs_user on telegram_jobs (user_id) where user_id is not null;
create index telegram_jobs_group on telegram_jobs (group_id) where group_id is not null;

-- Какие части сообщения клиенту уже ушли: повтор досылает остальное, а не всё заново.
create table telegram_parts (
  message_id uuid not null references client_messages on delete cascade,
  part int not null,
  external_id text not null,
  primary key (message_id, part)
);

-- События заявок для групп. Их пишут сами таблицы, и только если такое событие какая-то группа ждёт.
create table telegram_events (
  id bigint generated always as identity primary key,
  event text not null,
  request_id uuid not null references requests on delete cascade,
  task_id uuid references tasks on delete cascade,
  process_id uuid not null,
  step_id text,
  at timestamptz not null default now()
);

create function telegram_note(p_event text, p_request uuid, p_task uuid, p_process uuid, p_step text) returns void language plpgsql as $$
begin
  if exists (select 1 from telegram_groups g, jsonb_array_elements(g.rules) r where g.archived_at is null and r -> 'events' ? p_event
      and coalesce(r ->> 'processId', p_process::text) = p_process::text and (p_step is null or jsonb_array_length(r -> 'stepIds') = 0 or r -> 'stepIds' ? p_step)) then
    insert into telegram_events (event, request_id, task_id, process_id, step_id) values (p_event, p_request, p_task, p_process, p_step);
  end if;
end $$;

create function telegram_request() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then perform telegram_note('started', new.id, null, new.process_id, null);
  elsif new.status = 'error' then perform telegram_note('stuck', new.id, null, new.process_id, null);
  elsif new.status in ('done', 'failed', 'cancelled') then perform telegram_note('finished', new.id, null, new.process_id, null);
  end if;
  return null;
end $$;
create trigger requests_telegram_new after insert on requests for each row execute function telegram_request();
create trigger requests_telegram_status after update of status on requests for each row when (old.status is distinct from new.status) execute function telegram_request();

create function telegram_task() returns trigger language plpgsql as $$
declare p uuid;
begin
  select process_id into p from requests where id = new.request_id;
  if tg_op = 'INSERT' then perform telegram_note('step', new.request_id, new.id, p, new.step_id);
  elsif old.status = 'open' and new.status in ('done', 'rejected') then perform telegram_note('step_done', new.request_id, new.id, p, new.step_id);
  elsif old.late_at is null and new.late_at is not null and new.status = 'open' then perform telegram_note('late', new.request_id, new.id, p, new.step_id);
  elsif old.blocked_at is null and new.blocked_at is not null and new.status = 'open' then perform telegram_note('stuck', new.request_id, new.id, p, new.step_id);
  end if;
  return null;
end $$;
create trigger tasks_telegram_new after insert on tasks for each row execute function telegram_task();
create trigger tasks_telegram_change after update of status, late_at, blocked_at on tasks for each row execute function telegram_task();
