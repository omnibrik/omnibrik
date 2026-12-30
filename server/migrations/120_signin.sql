-- Способы входа: второй шаг, устройства, восстановление пароля.

-- Браузер, с которого сотрудник уже входил. Узнаём его по случайной метке в куке: она же не даёт чужому закрыть вход хозяину.
create table signin_devices (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  token_hash bytea not null,
  agent text not null default '',
  ip text,
  trusted_at timestamptz, -- «Запомнить это устройство»: с этого дня второй шаг не спрашиваем
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  unique (user_id, token_hash)
);

alter table sessions
  add column id uuid not null default uuidv7(),
  add column device_id uuid references signin_devices on delete set null,
  add column proved_at timestamptz not null default now(), -- когда человек в последний раз подтвердил, что это он
  add column second_at timestamptz; -- когда пройден второй шаг; null: вошли только с паролем
update sessions set proved_at = created_at;
create unique index sessions_id on sessions (id);

-- Настроенные способы второго шага. У приложения и ключа своих записей может быть несколько.
create table signin_ways (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  kind text not null, -- app, key, sms, email, telegram
  name text not null default '',
  secret bytea, -- app: зашифрован ключом из data/secret.key
  step bigint not null default 0, -- app: последнее принятое окно, второй раз тот же код не подойдёт
  credential text unique, -- key
  public_key bytea,
  counter bigint not null default 0,
  transports text[],
  confirmed_at timestamptz, -- null: приложение добавили, но первый код ещё не проверен
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  check ((kind = 'app') = (secret is not null)),
  check ((kind = 'key') = (credential is not null and public_key is not null))
);
create index signin_ways_user on signin_ways (user_id);
create unique index signin_ways_once on signin_ways (user_id, kind) where kind not in ('app', 'key');

create table signin_backups (
  user_id uuid not null references users on delete cascade,
  hash bytea not null,
  primary key (user_id, hash)
);

create table signin_contacts (
  user_id uuid not null references users on delete cascade,
  kind text not null check (kind in ('email', 'phone')),
  value text not null,
  confirmed_at timestamptz not null default now(),
  primary key (user_id, kind)
);

-- Начатый вход. Это не сеанс: маршруты системы его не принимают.
create table signin_flows (
  id uuid primary key default uuidv7(),
  token_hash bytea not null unique,
  purpose text not null check (purpose in ('login', 'prove', 'recover')),
  stage text not null check (stage in ('key', 'code', 'second', 'password')),
  user_id uuid references users on delete cascade, -- null: ещё неизвестно кто или такого сотрудника нет
  session_id uuid references sessions (id) on delete cascade, -- prove: какой сеанс подтверждают
  login text not null default '',
  via text, -- recover: каким способом пришёл код, вторым шагом он уже не годится
  expires_at timestamptz not null default now() + interval '15 minutes'
);

-- Одноразовые коды. Хранится только хеш с ключом, которого в базе нет.
create table signin_codes (
  scope text primary key, -- для чего код: в другом месте он не подойдёт
  hash bytea not null,
  data jsonb,
  tries int not null default 0,
  expires_at timestamptz not null
);

alter table login_attempts
  add column id bigint generated always as identity,
  add column kind text not null default 'password',
  add column device_id uuid;
create index login_attempts_ip on login_attempts (ip, at desc);
