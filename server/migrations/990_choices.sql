-- То, что нужно ответам компании на вопросы из shared/src/choices.ts.

-- Остаток, который не поместился в зарплату: из какой ведомости его перенесли. Ведомость вернули, и перенос исчезает вместе с ней.
alter table accruals add column from_payroll uuid references payrolls;
create index accruals_from_payroll on accruals (from_payroll) where from_payroll is not null;

-- Почему строку удалили.
alter table row_history add column reason text;

-- Когда администратору были открыты чаты. Написанное в другое время закрыто навсегда. until_at пусто: открыты сейчас.
create table chats_open (
  from_at timestamptz primary key default now(),
  until_at timestamptz,
  by_id uuid references users
);
create unique index chats_open_now on chats_open ((true)) where until_at is null;

-- Автор закончил и ждёт, пока опубликует другой. asked_for: на какое время он просил; пусто: сразу.
alter table news add column asked_at timestamptz, add column asked_for timestamptz;
alter table kb_articles add column asked_at timestamptz, add column asked_by uuid references users;

-- Отписка только от одного ящика.
create table mail_box_offs (
  address text not null,
  mailbox_id uuid not null references mailboxes on delete cascade,
  off_at timestamptz not null default now(),
  how text not null,
  primary key (address, mailbox_id)
);

-- Когда в пробную копию заходили последний раз.
alter table sandbox_copy add column used_at timestamptz not null default now();

-- Кто удалил сообщение. Удалённое другим автор сам вернуть не может.
alter table talk_messages add column deleted_by uuid references users;
