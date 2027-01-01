-- Удобные «Входящие»: личное «непрочитано», заметки при передаче, привычки сотрудника. server/src/modules/talk/unread.ts и notes.ts.

-- Когда клиент написал в последний раз. Автоответы и отвеченные звонки сюда не попадают: из-за них диалог новым не становится.
alter table dialogs add column in_at timestamptz;
create index dialogs_fresh on dialogs (in_at desc) where status = 'open' and in_at is not null;
create index client_messages_failed on client_messages (dialog_id) where status = 'failed' and removed_at is null;

-- Что сотрудник уже видел. Нет записи: всё, что было до inbox_people.since, прочитано.
create table dialog_reads (
  dialog_id uuid not null references dialogs on delete cascade,
  user_id uuid not null references users on delete cascade,
  seen_at timestamptz, -- created_at последнего сообщения, которое было на экране
  marked boolean not null default false, -- «вернуться позже»: отметил сам или диалог передали
  primary key (user_id, dialog_id)
);
create index dialog_reads_dialog on dialog_reads (dialog_id);

-- Привычки во «Входящих». Пусто: как решила компания в «Правилах».
create table inbox_people (
  user_id uuid primary key references users on delete cascade,
  since timestamptz not null default now(), -- всё, что пришло раньше, считается прочитанным
  enter text check (enter in ('ctrl', 'enter')), -- чем отправляется ответ
  sound boolean, -- звук, когда клиент написал
  popup boolean -- уведомление браузера, пока CRM не на экране
);
-- После обновления вся прежняя переписка прочитана: тысяча новых сообщений у каждого никому не нужна.
insert into inbox_people (user_id) select id from users;

-- Заметка коллеге, которому передали диалог. Клиент её не видит, и канал о ней не знает.
create table dialog_notes (
  id uuid primary key default uuidv7(),
  dialog_id uuid not null references dialogs on delete cascade,
  user_id uuid not null references users,
  to_user uuid references users,
  to_team uuid references teams,
  text text not null,
  created_at timestamptz not null default now()
);
create index dialog_notes_dialog on dialog_notes (dialog_id, created_at);
