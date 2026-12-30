-- Документы по шаблону. Версии шаблона не меняются: по каждому документу видно, из какой он сделан.
create table papers (
  id uuid primary key default uuidv7(),
  key text unique, -- адрес в документе настройки
  name text not null,
  about text not null default '',
  icon text not null default 'file-text',
  version int not null default 1,
  position int not null default 0,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create table paper_versions (
  paper_id uuid not null references papers on delete cascade,
  version int not null,
  def jsonb not null,
  saved_by uuid references users,
  saved_at timestamptz not null default now(),
  primary key (paper_id, version)
);

-- Последний выданный номер. year 0: счёт не начинается заново. scope: id нашей компании, если нумерация у каждой своя, иначе ''.
create table paper_counters (
  paper_id uuid not null references papers on delete cascade,
  year int not null,
  scope text not null default '',
  last int not null,
  primary key (paper_id, year, scope)
);

create table documents (
  id uuid primary key default uuidv7(),
  paper_id uuid not null references papers,
  version int not null,
  -- Первая версия этого документа. У следующих номер тот же, а edition больше.
  first_id uuid not null,
  edition int not null default 1,
  year int not null default 0,
  scope text not null default '',
  no int,
  number text not null default '',
  title text not null default '',
  lang text not null,
  company_id uuid references companies,
  request_id uuid references requests on delete set null,
  row_id uuid references rows on delete set null,
  -- Место в процессе, которое ждёт этот файл. item: строка прохода «Для каждой строки».
  step_id text,
  visit int,
  item bigint,
  status text not null default 'making' check (status in ('making', 'ready', 'failed')),
  error text,
  -- Готовые к печати значения. Хранятся, только пока файлы не собраны.
  content jsonb,
  formats text[] not null,
  tries int not null default 0,
  run_at timestamptz not null default now(),
  pdf_id uuid references files,
  word_id uuid references files,
  -- SHA-256 файлов на момент создания.
  pdf_hash bytea,
  word_hash bytea,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  ready_at timestamptz,
  unique (first_id, edition)
);
-- Последняя защита от повтора номера, если когда-нибудь ошибётся счётчик.
create unique index documents_number on documents (paper_id, year, scope, no) where edition = 1 and no is not null;
create index documents_request on documents (request_id);
create index documents_row on documents (row_id);
create index documents_files on documents (pdf_id, word_id);
create index documents_queue on documents (run_at) where status = 'making';

create table document_consents (
  id uuid primary key default uuidv7(),
  document_id uuid not null references documents on delete cascade,
  token text not null unique,
  -- Чем приходит код: sms, email или chat (address тогда это id из contacts).
  way text not null check (way in ('sms', 'email', 'chat')),
  address text not null,
  -- Адрес взят из скрытого поля: сотрудники и лист согласия показывают его с точками.
  covered boolean not null default false,
  -- Ответа ждёт заявка, а не только сотрудник.
  waits boolean not null default false,
  state text not null default 'open' check (state in ('open', 'agreed', 'refused', 'closed')),
  -- Отпечаток файла, который показали клиенту.
  hash bytea not null,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  sent int not null default 0,
  sent_at timestamptz,
  opened_at timestamptz,
  answered_at timestamptz,
  -- Почему не согласились.
  note text not null default '',
  ip text,
  agent text,
  sheet_id uuid references files
);
create index document_consents_document on document_consents (document_id);
-- Просьба о согласии у документа одна: новая закрывает прежнюю.
create unique index document_consents_open on document_consents (document_id) where state = 'open';
