-- Переписка с клиентами: договор каналов в server/src/core/channels.ts.

-- Диалог: всё, что писал один клиент, в каких бы каналах он ни писал.
create table dialogs (
  id uuid primary key default uuidv7(),
  no bigint generated always as identity unique,
  name text not null default '',
  row_id uuid references rows on delete set null, -- строка базы клиентов
  assignee_id uuid references users,
  assigned_at timestamptz,
  team_id uuid references teams,
  status text not null default 'open' check (status in ('open', 'closed')),
  waiting_since timestamptz, -- клиент написал, ему ещё не ответили
  last_at timestamptz not null default now(),
  last_text text not null default '',
  last_out boolean not null default false,
  created_at timestamptz not null default now()
);
create index dialogs_recent on dialogs (last_at desc, id);
create index dialogs_waiting on dialogs (waiting_since) where status = 'open' and waiting_since is not null;
create index dialogs_assignee on dialogs (assignee_id, last_at desc);
create index dialogs_row on dialogs (row_id) where row_id is not null;

-- Адрес клиента в канале. account: через какой наш ящик, номер или бот он пишет.
create table contacts (
  id uuid primary key default uuidv7(),
  dialog_id uuid not null references dialogs on delete cascade,
  channel text not null,
  account text not null default '',
  address text not null,
  name text not null default '',
  phone text, -- phone и email только подтверждённые каналом
  email text,
  apart boolean not null default false, -- отделили вручную: сам по телефону или почте больше ни с кем не сводится
  last_in_at timestamptz,
  created_at timestamptz not null default now(),
  unique (channel, account, address)
);
create index contacts_dialog on contacts (dialog_id);
create index contacts_phone on contacts (phone) where phone is not null;
create index contacts_email on contacts (email) where email is not null;

create table client_messages (
  id uuid primary key default uuidv7(),
  dialog_id uuid not null references dialogs on delete cascade,
  contact_id uuid not null references contacts on delete cascade,
  incoming boolean not null,
  kind text not null default 'text' check (kind in ('text', 'call')),
  text text not null default '',
  call jsonb, -- { state, seconds, missed, recording, userIds }
  user_id uuid references users, -- кто ответил; null у процесса и у клиента
  request_id uuid references requests on delete set null, -- к какой заявке относится
  step_id text,
  external_id text,
  reply_to uuid references client_messages on delete set null,
  meta jsonb not null default '{}',
  status text not null check (status in ('received', 'queued', 'sending', 'sent', 'delivered', 'read', 'failed')),
  error text,
  attempts int not null default 0,
  next_at timestamptz not null default now(), -- когда отправлять; у status = sending: до какого времени ждём канал
  at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index client_messages_once on client_messages (contact_id, external_id) where external_id is not null;
create index client_messages_dialog on client_messages (dialog_id, at);
create index client_messages_request on client_messages (request_id, at) where request_id is not null;
create index client_messages_queue on client_messages (next_at) where status in ('queued', 'sending');

create table client_files (
  message_id uuid not null references client_messages on delete cascade,
  file_id uuid not null references files on delete cascade,
  position int not null default 0,
  primary key (message_id, file_id)
);
create index client_files_file on client_files (file_id);

create table reply_templates (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  text text not null,
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index reply_templates_name on reply_templates (lower(name)) where archived_at is null;

alter table requests add column dialog_id uuid references dialogs on delete set null;
create index requests_dialog on requests (dialog_id) where dialog_id is not null;

-- Право на «Входящие» со своей областью: { "scope": "own" | "team" | "all" }, object_id всегда '*'.
alter table grants drop constraint grants_object_check;
alter table grants add constraint grants_object_check check (object in ('cap', 'base', 'kind', 'process', 'section', 'report', 'calculator', 'inbox'));
