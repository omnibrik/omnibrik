-- Подключённые сервисы (серверы MCP), их инструменты и поставщик ИИ.
create table connections (
  id uuid primary key default uuidv7(),
  name text not null,
  about text not null default '',
  url text not null,
  auth text not null default 'none' check (auth in ('none', 'key', 'oauth')),
  header text not null default 'Authorization', -- заголовок, в котором уходит ключ
  secret bytea, -- ключ доступа, зашифрован
  client_id text not null default '', -- программа, зарегистрированная в сервисе заранее
  client_secret bytea, -- зашифрован
  login bytea, -- всё, что даёт вход через сервис: программа, токены, найденные адреса. Зашифровано целиком
  status text not null default 'new' check (status in ('new', 'login', 'ok', 'error')),
  error text,
  checked_at timestamptz,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create unique index connections_name on connections (lower(name)) where archived_at is null;

-- Начатый вход через сервис. Код возврата подходит только тому, кто начал, один раз и недолго.
create table connection_logins (
  state bytea primary key, -- хеш
  connection_id uuid not null references connections on delete cascade,
  user_id uuid not null references users on delete cascade,
  verifier bytea not null, -- начатый вход целиком: проверочная строка и программа. Зашифровано
  until timestamptz not null
);

create table connection_tools (
  connection_id uuid not null references connections on delete cascade,
  name text not null,
  title text not null default '',
  about text not null default '',
  input text not null default '{}', -- схемы хранятся текстом: jsonb потерял бы порядок полей, а он виден в форме шага
  output text,
  changes boolean not null default true,
  destroys boolean not null default false,
  allowed boolean not null default false,
  -- что видел администратор, когда решал: { title, about, input, changes, destroys }. null: ещё не решал
  agreed jsonb,
  seen_at timestamptz, -- null: разрешён документом настройки, сам сервис его ещё не показывал
  gone_at timestamptz,
  primary key (connection_id, name)
);

-- Разрешения передать личное поле наружу. target: 'ai' или id сервиса.
create table give_permits (
  process_id uuid not null references processes on delete cascade,
  target text not null,
  ref text not null,
  given_by uuid references users,
  given_at timestamptz not null default now(),
  primary key (process_id, target, ref)
);

create table ai_settings (
  one boolean primary key default true check (one),
  provider text not null default 'claude' check (provider in ('claude', 'other')),
  url text not null default '',
  model text not null default '',
  key bytea, -- зашифрован
  month_limit double precision, -- долларов в месяц
  price_in double precision, -- долларов за миллион токенов
  price_out double precision,
  updated_by uuid references users,
  updated_at timestamptz not null default now()
);

-- Каждое обращение к ИИ. Пока ответа нет, cost это наибольшая возможная цена: так одновременные шаги не проскочат предел вместе.
create table ai_calls (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  process_id uuid references processes on delete set null,
  request_id uuid references requests on delete set null,
  step_id text,
  user_id uuid references users,
  model text not null,
  status text not null default 'wait' check (status in ('wait', 'done', 'failed')),
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cost double precision not null default 0,
  ms int
);
create index ai_calls_at on ai_calls (at);
