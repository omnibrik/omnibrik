-- Почта: ящики, приём и отправка писем, отписавшиеся, письма системы.

create table mailboxes (
  id uuid primary key default uuidv7(),
  name text not null,
  address text not null, -- строчными буквами
  sender text not null default '', -- имя отправителя в письмах
  login text not null,
  secret bytea, -- пароль, зашифрован ключом сервера; null: ещё не вписан
  smtp jsonb not null, -- { host, port, tls: ssl | start | none }
  imap jsonb, -- null: ящик только отправляет
  checker text not null default '', -- чьей отметке о подлинности отправителя верить
  role_ids uuid[] not null default '{}', -- кому открыт; оба списка пустые: всем, у кого есть «Входящие»
  team_ids uuid[] not null default '{}',
  hourly int not null default 50 check (hourly between 1 and 10000), -- писем в час, которые система отправляет сама
  status text not null default 'new' check (status in ('new', 'ok', 'error')),
  error text,
  checked_at timestamptz,
  -- Приём. Место чтения меняется в одной транзакции с письмом, поэтому обрыв ничего не теряет и не повторяет.
  uid_validity text, -- нумерация писем на сервере; сменилась: номера больше ничего не значат
  last_uid bigint, -- последнее разобранное письмо; null: ящик ещё не читали
  read_at timestamptz,
  next_read_at timestamptz not null default now(),
  fails int not null default 0,
  lease uuid, -- кто сейчас читает: ящик в каждый момент читает один процесс сервера
  lease_until timestamptz,
  archived_at timestamptz,
  created_by uuid references users,
  created_at timestamptz not null default now()
);
create unique index mailboxes_address on mailboxes (address) where archived_at is null;
create unique index mailboxes_name on mailboxes (lower(name)) where archived_at is null;

-- Письма, которые уже разобраны: после смены нумерации на сервере они узнаются по своему номеру Message-ID.
create table mail_seen (
  mailbox_id uuid not null references mailboxes on delete cascade,
  mark bytea not null,
  at timestamptz not null default now(),
  primary key (mailbox_id, mark)
);
create index mail_seen_at on mail_seen (at);

-- Письмо целиком. В переписке лежит только новый текст, без прежней переписки и оформления.
create table mail_letters (
  message_id uuid primary key references client_messages on delete cascade,
  mailbox_id uuid references mailboxes,
  sender text not null default '',
  recipients text not null default '',
  copies text not null default '',
  text text not null default '',
  html text, -- как пришло: показывать только в закрытой рамке
  inline jsonb not null default '{}', -- картинки внутри письма: { номер: id файла }
  notes jsonb not null default '[]' -- что не сохранилось и почему
);

-- Сколько писем ушло с ящика: по этим записям считается предел в час.
create table mail_sent (
  id bigint generated always as identity primary key,
  mailbox_id uuid not null references mailboxes on delete cascade,
  at timestamptz not null default now()
);
create index mail_sent_at on mail_sent (mailbox_id, at);

-- Получатели рассылок. token стоит в ссылке «Отписаться».
create table mail_people (
  address text primary key,
  token text not null unique,
  off_at timestamptz, -- отписался
  how text check (how in ('link', 'client', 'letter', 'hand')),
  created_at timestamptz not null default now()
);
create index mail_people_off on mail_people (off_at desc) where off_at is not null;

-- Письма системы, которые могут подождать. Коды входа сюда не попадают никогда.
create table mail_jobs (
  id bigint generated always as identity primary key,
  user_id uuid references users on delete cascade,
  notification_id uuid references notifications on delete cascade,
  address text,
  letter jsonb, -- { subject, text, link } фразами; null: письмо об уведомлении
  attempts int not null default 0,
  next_at timestamptz not null default now(),
  busy_until timestamptz,
  error text,
  created_at timestamptz not null default now()
);
create index mail_jobs_next on mail_jobs (next_at);

-- Какие виды уведомлений сотрудник получает письмом. Записи нет: никакие.
create table mail_notices (
  user_id uuid primary key references users on delete cascade,
  kinds text[] not null default '{}'
);
