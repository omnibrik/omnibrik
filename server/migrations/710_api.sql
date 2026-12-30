-- API, ключи и веб-хуки.

-- agent: сотрудник-агент. Входит только по ключу, пароля у него нет.
alter table users add column kind text not null default 'person' check (kind in ('person', 'agent'));

create table api_keys (
  id uuid primary key default uuidv7(),
  name text not null,
  hash bytea unique, -- null: подключение без своего ключа, его токены хранит тот, кто его создал
  hint text not null default '', -- начало ключа, по нему его узнают
  source text not null default 'api', -- где создан: api, agent
  user_id uuid not null references users, -- от чьего имени работает
  owner_id uuid not null references users, -- кто за ключ отвечает: без него ключ останавливается
  rights jsonb not null, -- KeyRights
  ips text[] not null default '{}',
  rate int not null default 100 check (rate between 1 and 100000), -- запросов в минуту
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references users,
  seen_at timestamptz,
  seen_ip text,
  minute timestamptz not null default now(), -- какая минута считается
  hits int not null default 0
);
create index api_keys_user on api_keys (user_id);

-- Ответы на запросы с Idempotency-Key, хранятся сутки.
create table operation_replies (
  via text not null,
  key text not null,
  hash bytea not null,
  reply jsonb,
  at timestamptz not null default now(),
  primary key (via, key)
);
create index operation_replies_at on operation_replies (at);

create table webhooks (
  id uuid primary key default uuidv7(),
  name text not null,
  url text not null,
  events text[] not null,
  base_ids uuid[], -- null: все
  process_ids uuid[],
  filter jsonb,
  fields text[] not null default '{}', -- пусто: в теле только id, вид события и ссылка
  active boolean not null default true,
  stopped text, -- почему система выключила его сама
  secret bytea not null, -- зашифрован ключом из data/secret.key
  old_secret bytea,
  old_until timestamptz,
  fails int not null default 0, -- неудач подряд
  rest_until timestamptz, -- получатель не отвечает: до этого времени его не беспокоим
  last_ok_at timestamptz,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create table webhook_deliveries (
  id uuid primary key default uuidv7(),
  hook_id uuid not null references webhooks on delete cascade,
  event text not null,
  body text not null,
  state text not null default 'waiting' check (state in ('waiting', 'sending', 'ok', 'failed')),
  attempts int not null default 0,
  next_at timestamptz not null default now(),
  sent_at timestamptz,
  status int,
  error text,
  created_at timestamptz not null default now()
);
create index webhook_deliveries_todo on webhook_deliveries (next_at) where state in ('waiting', 'sending');
create index webhook_deliveries_hook on webhook_deliveries (hook_id, created_at desc);
