-- Кабинет клиента. Клиент это строка базы, которую выбрал администратор. С сотрудниками и их сеансами он не пересекается нигде.

-- Кому открыт кабинет. Нет записи: человек ещё не входил и его не приглашали.
create table portal_clients (
  row_id uuid primary key references rows on delete cascade,
  invited_at timestamptz,
  invited_by uuid references users on delete set null,
  closed_at timestamptz, -- сотрудник закрыл доступ
  first_at timestamptz, -- первый вход
  seen_at timestamptz,
  email text, -- почта, на которую пришёл код: сюда пишем о новых ответах
  phone text,
  told_at timestamptz, -- когда писали в последний раз
  created_at timestamptz not null default now()
);

create table portal_sessions (
  id uuid primary key default uuidv7(),
  token_hash bytea not null unique,
  row_id uuid not null references rows on delete cascade,
  preview_by uuid references users on delete cascade, -- кабинет глазами клиента смотрит сотрудник: менять ничего нельзя
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ip text,
  agent text
);
create index portal_sessions_row on portal_sessions (row_id);

-- Начатый вход. Маршруты кабинета его не принимают. По этой же таблице считается, сколько кодов уже просили.
create table portal_flows (
  id uuid primary key default uuidv7(),
  token_hash bytea not null unique,
  way text not null check (way in ('email', 'sms', 'telegram')),
  address text not null, -- почта или телефон, которые ввёл человек
  contact_id uuid references contacts on delete cascade, -- переписка в Телеграме, куда ушёл код: войти можно только за её клиента
  sent boolean not null default false, -- код действительно отправляли
  passed_at timestamptz, -- код подошёл, осталось выбрать клиента или зарегистрироваться
  ip text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '15 minutes'
);
-- Ответ клиенту, в котором есть секрет. В переписке у сотрудников вместо него точки, а сам клиент читает его здесь, в кабинете или в чате на сайте.
create table portal_sealed (
  message_id uuid primary key references client_messages on delete cascade,
  value bytea not null
);
create index portal_flows_address on portal_flows (address, created_at desc);
create index portal_flows_ip on portal_flows (ip, created_at desc);
