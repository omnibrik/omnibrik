-- Телеграм с обычного аккаунта (бизнес-бот): кто подключил к нашему боту свой аккаунт и кому из них верить.
-- Подключиться к боту может любой человек в Телеграме, поэтому сообщения берутся только у тех, кого подтвердил администратор.

create table telegram_business (
  id uuid primary key default uuidv7(),
  bot_id uuid not null references telegram_bots on delete cascade,
  tg_id bigint not null, -- аккаунт, от имени которого пишет бот
  connection text not null, -- business_connection_id: меняется, когда владелец меняет настройки подключения
  name text not null default '',
  username text not null default '',
  rights jsonb not null default '{}', -- что владелец разрешил боту
  enabled boolean not null default true, -- владелец не отключил бота
  account_id uuid references channel_accounts on delete set null, -- null: администратор ещё не решил
  refused_at timestamptz, -- администратор сказал, что аккаунт чужой
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bot_id, tg_id)
);
create unique index telegram_business_connection on telegram_business (bot_id, connection);
create index telegram_business_account on telegram_business (account_id);
