-- Внутреннее обсуждение заявок и строк. Переписка с клиентом лежит в других таблицах (351), поэтому уйти наружу отсюда ничего не может.
create table talk_messages (
  id uuid primary key default uuidv7(),
  request_id uuid references requests on delete cascade,
  row_id uuid references rows on delete cascade,
  user_id uuid not null references users,
  text text not null default '',
  reply_to uuid references talk_messages on delete set null,
  mentions jsonb not null default '[]', -- [{ kind: user | role | team, id, name }]
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz, -- удалённое можно вернуть, но его текст никому не отдаётся
  check ((request_id is null) <> (row_id is null))
);
create index talk_messages_request on talk_messages (request_id, created_at) where request_id is not null;
create index talk_messages_row on talk_messages (row_id, created_at) where row_id is not null;

create table talk_files (
  message_id uuid not null references talk_messages on delete cascade,
  file_id uuid not null references files on delete cascade,
  position int not null default 0,
  own boolean not null, -- загружен именно сюда: такой файл клиенту не отправить
  primary key (message_id, file_id)
);
create index talk_files_file on talk_files (file_id);

-- Кто подписан и до какого места прочитал.
create table talk_state (
  user_id uuid not null references users on delete cascade,
  request_id uuid references requests on delete cascade,
  row_id uuid references rows on delete cascade,
  follows boolean, -- null: ещё не писал и не упомянут; false: отписался сам
  seen_at timestamptz,
  check ((request_id is null) <> (row_id is null)),
  unique nulls not distinct (user_id, request_id, row_id)
);
create index talk_state_request on talk_state (request_id) where follows;
create index talk_state_row on talk_state (row_id) where follows;

-- Комментарии строк переезжают в обсуждение. Старая таблица больше не читается, её уберёт следующий выпуск.
insert into talk_messages (id, row_id, user_id, text, created_at) select id, row_id, user_id, text, created_at from row_comments;
insert into talk_state (user_id, row_id, follows, seen_at) select distinct user_id, row_id, true, now() from row_comments;
