-- Чаты и объявления. Сообщения, файлы и «до какого места прочитал» лежат в таблицах обсуждения (350): второго чата в системе нет.
create table chats (
  id uuid primary key default uuidv7(),
  kind text not null check (kind in ('all', 'team', 'group', 'direct')),
  name text not null default '', -- у группы; остальные называются сами
  team_id uuid unique references teams on delete cascade,
  pair text unique, -- оба id личного чата по порядку: второй такой же не появится
  created_by uuid references users,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  check ((kind = 'team') = (team_id is not null)),
  check ((kind = 'direct') = (pair is not null))
);
create unique index chats_all on chats (kind) where kind = 'all';

-- Участники групп и личных чатов. Состав чата команды нигде не записан: его даёт сама команда.
create table chat_members (
  chat_id uuid not null references chats on delete cascade,
  user_id uuid not null references users on delete cascade,
  admin boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (chat_id, user_id)
);
create index chat_members_user on chat_members (user_id);

-- Единственный ответ на вопрос «кто сейчас в чате». Уволенного и заблокированного здесь нет сразу.
create view chat_seats as
with recursive inside as (
  select id as top, id as team_id from teams where archived_at is null
  union
  select i.top, t.id from inside i join teams t on t.parent_id = i.team_id and t.archived_at is null
)
select c.id as chat_id, u.id as user_id from inside i join chats c on c.team_id = i.top and c.closed_at is null join users u on u.team_id = i.team_id and u.status = 'active'
union
select c.id, u.id from chats c join teams t on t.id = c.team_id and t.archived_at is null join users u on u.id = t.lead_id and u.status = 'active' where c.closed_at is null
union
select c.id, u.id from chats c join users u on u.status = 'active' and u.kind = 'person' where c.kind = 'all' and c.closed_at is null
union
select m.chat_id, m.user_id from chat_members m join chats c on c.id = m.chat_id and c.closed_at is null join users u on u.id = m.user_id and u.status = 'active';

insert into chats (kind) values ('all');
insert into chats (kind, team_id) select 'team', id from teams;
create function team_chat() returns trigger language plpgsql as $$
begin
  insert into chats (kind, team_id) values ('team', new.id);
  return new;
end $$;
create trigger teams_chat after insert on teams for each row execute function team_chat();

create table news (
  id uuid primary key default uuidv7(),
  title text not null,
  text text not null default '',
  author_id uuid not null references users,
  audience jsonb not null, -- { everyone, roles, teams }: shared/src/company.ts
  pinned boolean not null default false,
  must boolean not null default false, -- каждый подтверждает, что прочитал
  reactions boolean not null default true,
  comments boolean not null default true,
  publish_at timestamptz, -- выйдет само в это время
  published_at timestamptz, -- пусто: черновик или ждёт своего времени
  rev int not null default 1,
  edited_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index news_feed on news (published_at desc) where archived_at is null;
create index news_queue on news (publish_at) where published_at is null and archived_at is null;

create table news_reads (
  news_id uuid not null references news on delete cascade,
  user_id uuid not null references users on delete cascade,
  seen_at timestamptz not null default now(),
  confirmed_at timestamptz,
  primary key (news_id, user_id)
);
create index news_reads_user on news_reads (user_id);

-- Обсуждение теперь бывает ещё в чате и под объявлением.
alter table talk_messages add column chat_id uuid references chats on delete cascade, add column news_id uuid references news on delete cascade;
alter table talk_messages drop constraint talk_messages_check, add constraint talk_messages_place check (num_nonnulls(request_id, row_id, chat_id, news_id) = 1);
create index talk_messages_chat on talk_messages (chat_id, created_at) where chat_id is not null;
create index talk_messages_news on talk_messages (news_id, created_at) where news_id is not null;
create index talk_messages_rough on talk_messages using gin (rough_text(text) gin_trgm_ops) where chat_id is not null and deleted_at is null;
alter table talk_state add column chat_id uuid references chats on delete cascade, add column news_id uuid references news on delete cascade;
alter table talk_state drop constraint talk_state_check, drop constraint talk_state_user_id_request_id_row_id_key,
  add constraint talk_state_one check (num_nonnulls(request_id, row_id, chat_id, news_id) = 1),
  add constraint talk_state_place unique nulls not distinct (user_id, request_id, row_id, chat_id, news_id);

create table reactions (
  user_id uuid not null references users on delete cascade,
  message_id uuid references talk_messages on delete cascade,
  news_id uuid references news on delete cascade,
  kind text not null,
  at timestamptz not null default now(),
  check (num_nonnulls(message_id, news_id) = 1),
  constraint reactions_once unique nulls not distinct (user_id, message_id, news_id, kind)
);
create index reactions_message on reactions (message_id) where message_id is not null;
create index reactions_news on reactions (news_id) where news_id is not null;

-- Что человек сам решил показывать коллегам. Чего здесь нет, то как настроил администратор.
create table company_cards (
  user_id uuid primary key references users on delete cascade,
  shown text[] not null default '{}', -- поля карточки, которые он открыл
  birthday boolean not null default true
);
