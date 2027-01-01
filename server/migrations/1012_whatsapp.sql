-- Подключения к Meta: WhatsApp Business и Instagram. Сами подключения с ключами лежат в channel_accounts, здесь то, что CRM узнала о них у Meta.

create table meta_accounts (
  account_id uuid primary key references channel_accounts on delete cascade,
  channel text not null,
  key text not null, -- id номера WhatsApp или аккаунта Instagram: по нему веб-хук находит подключение
  info jsonb not null default '{}', -- номер, имя, качество: что показать людям
  expires_at timestamptz, -- когда кончится ключ; null: бессрочный или срок неизвестен
  warned int, -- за сколько дней до конца ключа уже предупредили
  seen_at timestamptz, -- последнее событие с верной подписью
  bad_sign_at timestamptz, -- последнее событие с неверной подписью: в CRM вписан чужой App secret
  care_at timestamptz not null default now(), -- когда снова проверить срок ключа и обновить шаблоны
  created_at timestamptz not null default now()
);
create index meta_accounts_key on meta_accounts (channel, key);

-- Событие веб-хука сначала записывается, потом разбирается. Meta повторяет его до семи дней, поэтому номера хранятся дольше.
create table meta_events (
  id uuid primary key default uuidv7(),
  account_id uuid not null references channel_accounts on delete cascade,
  key text not null, -- отпечаток события: повтор не записывается
  chat text not null, -- события одного чата разбираются по очереди
  body jsonb, -- пусто, когда разобрано
  attempts int not null default 0,
  busy_until timestamptz,
  done_at timestamptz,
  at timestamptz not null default now(),
  unique (account_id, key)
);
create index meta_events_due on meta_events (account_id, chat, id) where done_at is null;

-- Наше сообщение с файлами сервис принимает частями: у каждой свой номер. Повтор отправляет только то, что не ушло.
create table channel_parts (
  message_id uuid not null references client_messages on delete cascade,
  part int not null,
  external_id text not null,
  primary key (message_id, part)
);
create index channel_parts_external on channel_parts (external_id);

-- Шаблоны, которые одобрила Meta.
create table whatsapp_templates (
  account_id uuid not null references channel_accounts on delete cascade,
  id text not null, -- имя:язык
  name text not null,
  lang text not null,
  text text not null, -- с местами {{1}}, {{2}}
  fields jsonb not null, -- названия мест
  slots jsonb not null, -- куда у Meta вставить каждое место
  primary key (account_id, id)
);
