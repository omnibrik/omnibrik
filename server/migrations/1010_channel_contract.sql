-- Договор каналов (server/src/core/channels.ts): подключения с правами, правка и удаление, отклики, прочтение, окно ответа, подписи адресов.

-- Подключения каналов: номера и аккаунты компании. У почты и ботов таблицы свои, а права на них проверяются вместе: server/src/core/accounts.ts.
create table channel_accounts (
  id uuid primary key default uuidv7(),
  channel text not null,
  account text not null, -- что стоит в contacts.account. У подключения, заведённого в CRM, это его id
  name text not null, -- как его называют сотрудники: «Отдел продаж»
  data jsonb not null default '{}', -- несекретные сведения: { id поля: значение }
  secret bytea, -- ключи { id поля: значение }, зашифрованы ключом сервера
  role_ids uuid[] not null default '{}', -- кому открыто; оба списка пустые: всем, у кого есть «Входящие»
  team_ids uuid[] not null default '{}',
  -- Правила канала «по одному» (Channel.oneByOne). Остальные каналы их не читают.
  first boolean not null default false, -- сотрудники пишут первыми
  first_daily int not null default 20 check (first_daily between 1 and 1000), -- скольким новым людям за сутки
  robots boolean not null default false, -- отвечают процессы и программы
  per_minute int not null default 20 check (per_minute between 1 and 1000), -- больше сообщений за минуту: подключение встаёт на паузу
  reads text not null default 'answer' check (reads in ('answer', 'open')), -- когда клиент видит «прочитано»: ему ответили или диалог открыли
  status text not null default 'new' check (status in ('new', 'ok', 'error')),
  error text,
  checked_at timestamptz,
  paused_at timestamptz, -- отправка остановлена, очередь ждёт
  paused_why jsonb, -- фраза
  archived_at timestamptz,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  unique (channel, account)
);
create unique index channel_accounts_name on channel_accounts (lower(name)) where archived_at is null;

alter table contacts
  add column label text not null default '', -- как показать адрес, если сам он внутренний номер канала
  add column until timestamptz, -- до какого времени канал принимает обычный ответ
  add column read_id uuid; -- последнее сообщение клиента, о прочтении которого канал уже знает

alter table client_messages
  add column edited_at timestamptz,
  add column removed_at timestamptz, -- удалено у клиента: им самим или нами
  add column react_in text, -- отклик клиента
  add column react_out text, -- наш отклик
  add column cold boolean not null default false; -- написали первыми через канал «по одному»: по отметке считается предел за сутки
create index client_messages_cold on client_messages (contact_id, created_at) where cold;

-- Правка, удаление, отклик и «прочитано» по дороге в канал.
create table client_acts (
  id uuid primary key default uuidv7(),
  contact_id uuid not null references contacts on delete cascade,
  message_id uuid not null references client_messages on delete cascade,
  kind text not null check (kind in ('edit', 'remove', 'react', 'read')),
  value text not null default '', -- новый текст или отклик; пусто: снять отклик
  user_id uuid references users,
  status text not null default 'queued' check (status in ('queued', 'sending', 'done', 'failed')),
  error text,
  attempts int not null default 0,
  next_at timestamptz not null default now(), -- у status = sending: до какого времени ждём канал
  created_at timestamptz not null default now()
);
create index client_acts_queue on client_acts (next_at) where status in ('queued', 'sending');
create index client_acts_message on client_acts (message_id, id);
