-- ИИ-агенты: вход программ через CRM и просьбы, которые подтверждает человек. Само подключение это строка api_keys с source = 'agent'.

-- Программа, которая просит доступ. id: свой, если она зарегистрировалась сама, или адрес https:// с её описанием.
create table agent_programs (
  id text primary key,
  name text not null,
  redirects text[] not null, -- куда можно вернуть человека: сравнивается точно
  created_at timestamptz not null default now(),
  checked_at timestamptz not null default now(), -- когда читали описание по адресу
  used_at timestamptz -- доступ хотя бы раз разрешили
);

-- Одноразовый код между «Разрешить» и первым токеном. Хранится только хеш.
create table agent_codes (
  hash bytea primary key,
  chain uuid not null default uuidv7(), -- все токены, выросшие из этого кода
  program_id text not null references agent_programs on delete cascade,
  redirect text not null,
  challenge text not null, -- PKCE, S256
  resource text not null,
  scope text not null,
  owner_id uuid not null references users, -- кто разрешил
  user_id uuid not null references users, -- от чьего имени будет работать
  name text not null,
  rights jsonb not null,
  ends_at timestamptz, -- срок самого подключения
  until timestamptz not null,
  used_at timestamptz
);
create index agent_codes_until on agent_codes (until);

create table agent_links (
  key_id uuid primary key references api_keys on delete cascade,
  program_id text not null references agent_programs
);
create index agent_links_program on agent_links (program_id);

create table agent_tokens (
  hash bytea primary key,
  key_id uuid not null references api_keys on delete cascade,
  chain uuid not null, -- повторно использованный токен обновления закрывает всю цепочку
  kind text not null check (kind in ('access', 'refresh')),
  resource text not null, -- для какого адреса выдан
  scope text not null,
  until timestamptz not null,
  used_at timestamptz
);
create index agent_tokens_chain on agent_tokens (chain);
create index agent_tokens_key on agent_tokens (key_id);
create index agent_tokens_until on agent_tokens (until);

-- Необратимое агент не делает: он готовит просьбу, а кнопку нажимает человек.
create table agent_asks (
  id uuid primary key default uuidv7(),
  key_id uuid not null references api_keys on delete cascade,
  kind text not null check (kind in ('config', 'operation')),
  title text not null,
  note text not null default '',
  payload json not null, -- документ настройки или { operation, input }: порядок ключей важен
  state text not null default 'waiting' check (state in ('waiting', 'done', 'declined')),
  created_at timestamptz not null default now(),
  decided_by uuid references users,
  decided_at timestamptz,
  result jsonb
);
create index agent_asks_waiting on agent_asks (key_id, created_at desc) where state = 'waiting';
