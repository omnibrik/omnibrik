-- Обновления, копии и пожелания сотрудников.

-- Просьбы к службе обновлений на сервере. Сама CRM ничего не ставит: она пишет сюда, а потом кладёт файл, который читает служба.
create table system_asks (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('backup', 'rehearse', 'update', 'restore', 'forget')),
  version text,
  backup text,
  auto boolean not null default false,
  at timestamptz not null default now(), -- когда начать: обновление назначают на ночь
  state text not null default 'waiting' check (state in ('waiting', 'loading', 'sent', 'done', 'cancelled')),
  error text,
  by_id uuid references users,
  by_name text, -- служба покажет имя и тогда, когда база ещё закрыта
  created_at timestamptz not null default now()
);
create index system_asks_open on system_asks (at) where state in ('waiting', 'loading', 'sent');

-- Предложения и сообщения об ошибках. Наружу сами не уходят.
create table wishes (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('idea', 'bug')),
  text text not null,
  page text not null default '',
  version text not null default '',
  file_id uuid references files on delete set null,
  state text not null default 'new' check (state in ('new', 'doing', 'done', 'declined')),
  note text not null default '',
  user_id uuid not null references users,
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);
create index wishes_recent on wishes (created_at desc);
create index wishes_mine on wishes (user_id, created_at desc);
