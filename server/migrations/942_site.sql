-- Чат на сайте. Сама переписка лежит во «Входящих»: канал site, адрес клиента это id посетителя.
create table site_visitors (
  id uuid primary key default uuidv7(),
  token_hash bytea not null unique, -- метка хранится в браузере посетителя
  site text not null default '', -- с какого сайта написал
  ip text not null default '',
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now()
);
create index site_visitors_ip on site_visitors (ip, created_at desc);

-- Уже использованные пропуска формы и чата: второй раз по тому же ничего не отправить.
create table site_checks (
  nonce text primary key,
  at timestamptz not null default now()
);
create index site_checks_at on site_checks (at);
