-- Модули: что установлено, что разрешено и что они делали. Состояния и файл описаны в shared/src/plugin.ts.

create table plugins (
  id uuid primary key default uuidv7(),
  code text not null unique, -- имя модуля из файла: example.stock
  name text not null,
  version text not null,
  file json not null, -- установленный файл целиком: json, а не jsonb, чтобы сходились подпись и порядок
  state text not null default 'on' check (state in ('on', 'off', 'removed')),
  stopped text, -- почему система выключила его сама
  rights jsonb not null, -- что одобрил администратор: { rights: PluginRight[], hosts: string[] }
  settings jsonb not null default '{}',
  author_key text, -- ключ автора: обновление с другим ключом не ставится. null: файл без подписи
  source text not null default '', -- адрес, по которому взят файл
  pending json, -- обновление, которое ждёт согласия на новые права
  user_id uuid references users, -- сотрудник-агент, от имени которого модуль работает
  role_id uuid references roles on delete set null, -- его роль: ровно одобренные права
  hook_token text not null unique, -- часть адреса для входящих запросов
  sign_secret bytea not null, -- подпись запросов к серверу разработчика и билетов. Зашифрован ключом из data/secret.key
  fails int not null default 0, -- сбоев подряд
  failing_since timestamptz, -- с какого времени нет ни одной удачи
  minute timestamptz not null default now(), -- какая минута считается
  hits int not null default 0,
  installed_by uuid references users,
  installed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table plugin_versions (
  id bigint generated always as identity primary key,
  plugin_id uuid not null references plugins on delete cascade,
  version text not null,
  file json not null,
  source text not null default '',
  at timestamptz not null default now(),
  by_id uuid references users
);
create index plugin_versions_plugin on plugin_versions (plugin_id, id desc);

-- Что модуль создал. base: каким объект был сразу после установки, по нему видно, что в нём поменяли люди.
create table plugin_objects (
  plugin_id uuid not null references plugins on delete cascade,
  part text not null, -- раздел единой настройки: bases, processes
  local text not null, -- ключ объекта внутри файла модуля
  object_id text not null,
  own boolean not null default true, -- false: общий справочник (роль, вид процесса), модуль им только пользуется
  base json,
  primary key (plugin_id, part, local)
);
create index plugin_objects_object on plugin_objects (part, object_id);

create table plugin_secrets (
  plugin_id uuid not null references plugins on delete cascade,
  name text not null,
  value bytea not null,
  primary key (plugin_id, name)
);

create table plugin_store (
  plugin_id uuid not null references plugins on delete cascade,
  key text not null,
  value jsonb not null,
  size int not null,
  at timestamptz not null default now(),
  primary key (plugin_id, key)
);

-- На какие события модуль подписан. Отдельной таблицей, потому что её читает каждый триггер.
create table plugin_waits (
  plugin_id uuid not null references plugins on delete cascade,
  event text not null,
  handler jsonb not null,
  base_ids uuid[], -- null: любые
  process_ids uuid[],
  user_id uuid not null -- сам модуль: на свои же правки он не откликается, иначе ходил бы по кругу
);
create index plugin_waits_event on plugin_waits (event);

create table plugin_schedule (
  plugin_id uuid not null references plugins on delete cascade,
  name text not null,
  next_at timestamptz not null,
  primary key (plugin_id, name)
);

-- Очередь работы модулей и одновременно их журнал.
create table plugin_runs (
  id uuid primary key default uuidv7(),
  plugin_id uuid not null references plugins on delete cascade,
  kind text not null,
  title text not null default '',
  handler jsonb not null,
  input jsonb not null default '{}',
  state text not null default 'waiting' check (state in ('waiting', 'running', 'ok', 'failed')),
  attempts int not null default 0,
  next_at timestamptz not null default now(), -- у начатой работы: когда считать, что сервер её потерял
  created_at timestamptz not null default now(),
  done_at timestamptz,
  ms int,
  calls int not null default 0,
  error text,
  log text[] not null default '{}',
  user_id uuid references users -- кто нажал кнопку
);
create index plugin_runs_todo on plugin_runs (plugin_id, next_at) where state in ('waiting', 'running');
create index plugin_runs_plugin on plugin_runs (plugin_id, id desc);
create index plugin_runs_old on plugin_runs (created_at) where state in ('ok', 'failed');

-- События те же, что у веб-хуков, и записывает их то же место. Самих значений строки в событии нет: их модуль спросит через свои права.
create or replace function hook_note(p_event text, p_object uuid, p_base uuid, p_process uuid, p_user uuid, p_data jsonb) returns void language plpgsql as $$
begin
  if exists (select 1 from webhooks where active and archived_at is null and p_event = any(events)
      and (p_base is null or base_ids is null or p_base = any(base_ids)) and (p_process is null or process_ids is null or p_process = any(process_ids))) then
    insert into webhook_events (event, object_id, base_id, process_id, user_id, data) values (p_event, p_object, p_base, p_process, p_user, p_data);
  end if;
  insert into plugin_runs (plugin_id, kind, title, handler, input)
    select w.plugin_id, 'event', p_event, w.handler, jsonb_strip_nulls(jsonb_build_object('event', p_event, 'id', p_object, 'base', p_base, 'process', p_process, 'by', p_user, 'at', now(), 'changed', p_data -> 'changed', 'status', p_data -> 'status', 'dialog', p_data -> 'dialog'))
    from plugin_waits w where w.event = p_event and (p_base is null or w.base_ids is null or p_base = any(w.base_ids)) and (p_process is null or w.process_ids is null or p_process = any(w.process_ids)) and w.user_id is distinct from p_user;
end $$;
