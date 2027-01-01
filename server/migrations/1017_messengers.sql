-- Номера, подключённые через мост: server/src/modules/messengers. Сам номер это запись в channel_accounts, здесь то, что нужно только мосту.
-- Мост говорит на открытом протоколе чатов: комнаты, люди, события. Текст сообщений здесь не повторяется, он лежит в client_messages.

create table messenger_accounts (
  account_id uuid primary key references channel_accounts on delete cascade,
  net text not null check (net in ('wa', 'tg', 'ig', 'x')),
  phone text not null default '', -- номер компании цифрами, так его называет мост. Пусто: ещё не входили
  state text not null default 'new' check (state in ('new', 'on', 'wait', 'out', 'limited', 'failed')),
  error text, -- код причины от моста; слова для человека подбирает CRM
  since timestamptz, -- с какого времени это состояние
  heard_at timestamptz, -- когда мост говорил об этом номере в последний раз
  login jsonb, -- вход, который идёт: шаг, код, срок. Кончился вход: кода здесь нет
  agreed_version int, -- с каким предупреждением согласились
  agreed_by uuid references users,
  agreed_at timestamptz,
  created_at timestamptz not null default now()
);
create index messenger_accounts_phone on messenger_accounts (net, phone) where phone <> '';

-- Чаты, которые взяли. Диалог появляется с первым сообщением, а не вместе с чатом.
create table messenger_rooms (
  id text primary key, -- !чат.номер:crm.local
  account_id uuid not null references channel_accounts on delete cascade,
  chat text not null, -- то же, что contacts.address
  peer text not null, -- собеседник: messenger_people.id
  state jsonb not null default '{}', -- что мост записал о чате и спросит снова: { "вид ключ": { sender, content, id, ts } }
  created_at timestamptz not null default now()
);
create index messenger_rooms_chat on messenger_rooms (account_id, chat);
create index messenger_rooms_peer on messenger_rooms (peer);

-- Собеседники и все контакты телефона: мост рассказывает о человеке один раз, задолго до его первого сообщения. Снимков нет.
create table messenger_people (
  id text primary key,
  profile jsonb not null default '{}',
  phone text, -- цифрами с кодом страны, если сервис его назвал
  updated_at timestamptz not null default now()
);
create index messenger_people_phone on messenger_people (phone) where phone is not null;

-- Каждое событие чата: сообщение, правка, отклик, удаление, в обе стороны. По ним мост узнаёт прежнее, а CRM повтор.
create table messenger_events (
  id text primary key, -- то же, что client_messages.external_id
  room_id text not null references messenger_rooms on delete cascade,
  sender text not null,
  type text not null check (type in ('message', 'edit', 'react', 'remove', 'other')),
  kind text not null default '', -- вид сообщения: m.text, m.image
  out boolean not null, -- написали мы, отсюда или с телефона
  here boolean not null default false, -- отправлено из CRM
  target text, -- к какому событию относится правка, отклик или удаление
  message_id uuid references client_messages on delete set null,
  part int not null default 0, -- сообщение с несколькими файлами уходит частями
  txn text, -- номер запроса моста: с тем же номером событие не записывается второй раз. Через неделю стирается
  tries int not null default 0, -- сколько раз отдали мосту: у каждой попытки свой номер посылки
  status text check (status in ('wait', 'bridge', 'sent', 'delivered', 'read', 'failed')), -- только у отправленного из CRM
  error text, -- код причины от моста
  at timestamptz not null, -- по часам сервиса
  created_at timestamptz not null default now()
);
create unique index messenger_events_txn on messenger_events (sender, txn) where txn is not null;
create unique index messenger_events_part on messenger_events (message_id, part) where here and type = 'message' and message_id is not null;
create index messenger_events_message on messenger_events (message_id) where message_id is not null;
create index messenger_events_target on messenger_events (target) where target is not null;
create index messenger_events_room on messenger_events (room_id, at);

-- Файлы, которые прислал мост: вложения клиентов и снимки людей. Сам файл сразу лежит в общем хранилище (files), сообщение заберёт его оттуда.
-- По этой записи CRM знает, что мост говорит о своём файле, а не о чужом. Через сутки она не нужна, а незабранный файл стирает обычная уборка.
create table messenger_media (
  id uuid primary key references files on delete cascade,
  created_at timestamptz not null default now()
);

-- Чаты, которые не берём: «Личное» выбрал человек, остальные отсекаются сами. Тот же список получает мост.
create table messenger_skip (
  id uuid primary key default uuidv7(),
  account_id uuid not null references channel_accounts on delete cascade,
  kind text not null check (kind in ('personal', 'group', 'status', 'channel', 'self', 'service')),
  chat text not null default '', -- пусто: пока известен только телефон
  phone text not null default '', -- цифрами; у групп пусто
  name text not null default '', -- только у «Личного»: чтобы человек узнал, кого убрал
  user_id uuid references users,
  created_at timestamptz not null default now(),
  check (chat <> '' or phone <> '')
);
create unique index messenger_skip_chat on messenger_skip (account_id, chat) where chat <> '';
create unique index messenger_skip_phone on messenger_skip (account_id, phone) where phone <> '';
