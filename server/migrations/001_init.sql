-- Основа системы. Модули добавляют свои изменения отдельными файлами:
-- 1xx люди и доступ, 2xx базы, 3xx движок, 4xx процессы, 5xx финансы, 6xx разделы и отчёты.

-- Люди и доступ ---------------------------------------------------------------

create table teams (
  id uuid primary key default uuidv7(),
  name text not null,
  lead_id uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index teams_name on teams (lower(name)) where archived_at is null;

create table roles (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  color text not null default 'slate',
  about text not null default '',
  is_admin boolean not null default false,
  position int not null default 0,
  created_at timestamptz not null default now()
);
create unique index roles_name on roles (lower(name));

-- Права ролей на объекты. Один и тот же список открывают и из роли, и из базы или процесса.
create table grants (
  role_id uuid not null references roles on delete cascade,
  object text not null check (object in ('cap', 'base', 'kind', 'process', 'section', 'report')),
  object_id text not null, -- '*' правило по умолчанию; для cap имя права
  rights jsonb not null,
  primary key (role_id, object, object_id)
);
create index grants_object on grants (object, object_id);

create table users (
  id uuid primary key default uuidv7(),
  login text not null unique check (login = lower(login)),
  name text not null,
  password_hash text not null,
  must_change_password boolean not null default true,
  status text not null default 'active' check (status in ('active', 'blocked', 'dismissed')),
  team_id uuid references teams,
  substitute_id uuid references users,
  away_from date,
  away_until date,
  row_id uuid, -- карточка в базе «Сотрудники»
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table teams add foreign key (lead_id) references users on delete set null;

create table user_roles (
  user_id uuid not null references users on delete cascade,
  role_id uuid not null references roles on delete restrict,
  primary key (user_id, role_id)
);

create table sessions (
  token_hash bytea primary key,
  user_id uuid not null references users on delete cascade,
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ip text,
  agent text
);
create index sessions_user on sessions (user_id);

create table login_attempts (
  login text not null,
  ip text,
  at timestamptz not null default now(),
  ok boolean not null
);
create index login_attempts_recent on login_attempts (login, at desc);

create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid references users,
  action text not null,
  entity text not null,
  entity_id text,
  title text not null default '',
  data jsonb
);
create index audit_recent on audit_log (at desc);
create index audit_entity on audit_log (entity, entity_id, at desc);

create table settings (
  key text primary key,
  value jsonb not null
);
create table secrets (
  name text primary key,
  value bytea not null,
  created_by uuid references users,
  created_at timestamptz not null default now()
);

create table notifications (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  text text not null,
  link text,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user on notifications (user_id, created_at desc);

-- События, которые нужно обработать ровно один раз после записи в базу.
create table outbox (
  id bigint generated always as identity primary key,
  kind text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  done_at timestamptz,
  error text
);
create index outbox_todo on outbox (run_at, id) where done_at is null;

-- Базы ------------------------------------------------------------------------

create table bases (
  id uuid primary key default uuidv7(),
  key text unique, -- у баз, на которые опирается система: staff, partners, …
  name text not null,
  icon text not null default 'table-2',
  about text not null default '',
  title_field text, -- поле, которым называют строку
  position int not null default 0,
  next_no bigint not null default 1,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create table fields (
  id text primary key, -- короткий id, он же ключ в rows.data
  base_id uuid not null references bases on delete cascade,
  name text not null,
  type text not null,
  config jsonb not null default '{}', -- options, linkBaseId, expr, resultType, hint
  required boolean not null default false,
  is_unique boolean not null default false,
  personal boolean not null default false,
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index fields_name on fields (base_id, lower(name)) where archived_at is null;

create table rows (
  id uuid primary key default uuidv7(),
  base_id uuid not null references bases on delete cascade,
  no bigint not null,
  data jsonb not null default '{}',
  owner_id uuid references users,
  team_id uuid references teams,
  created_by uuid references users,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (base_id, no)
);
create index rows_live on rows (base_id, created_at desc, id) where deleted_at is null;
create index rows_data on rows using gin (data jsonb_path_ops) where deleted_at is null;
create index rows_owner on rows (base_id, owner_id) where deleted_at is null;
create index rows_team on rows (base_id, team_id) where deleted_at is null;
create index rows_trash on rows (deleted_at) where deleted_at is not null;

create table files (
  id uuid primary key default uuidv7(),
  name text not null,
  mime text not null,
  size bigint not null,
  path text not null, -- внутри папки data/files
  created_by uuid references users,
  created_at timestamptz not null default now(),
  used_at timestamptz -- null: загружен, но ещё не прикреплён
);

create table row_history (
  id bigint generated always as identity primary key,
  row_id uuid not null references rows on delete cascade,
  at timestamptz not null default now(),
  user_id uuid references users,
  request_id uuid,
  event text not null check (event in ('create', 'change', 'delete', 'restore', 'import')),
  changes jsonb not null default '{}' -- { fieldId: [было, стало] }
);
create index row_history_row on row_history (row_id, id desc);

create table row_comments (
  id uuid primary key default uuidv7(),
  row_id uuid not null references rows on delete cascade,
  user_id uuid not null references users,
  text text not null,
  created_at timestamptz not null default now()
);
create index row_comments_row on row_comments (row_id, created_at);

create table views (
  id uuid primary key default uuidv7(),
  base_id uuid not null references bases on delete cascade,
  name text not null,
  type text not null default 'table' check (type in ('table', 'board', 'calendar')),
  config jsonb not null default '{}', -- filter, sort, group, columns, dateField
  owner_id uuid references users, -- null: общий вид
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index views_base on views (base_id, position);

-- Процессы ----------------------------------------------------------------------

create table process_kinds (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  icon text not null default 'workflow',
  color text not null default 'slate',
  about text not null default '',
  position int not null default 0,
  archived_at timestamptz
);
create unique index process_kinds_name on process_kinds (lower(name)) where archived_at is null;

create table processes (
  id uuid primary key default uuidv7(),
  key text unique,
  kind_id uuid not null references process_kinds,
  name text not null,
  about text not null default '',
  icon text not null default 'workflow',
  is_block boolean not null default false, -- свой блок: виден в списке шагов конструктора
  draft jsonb not null, -- ProcessDef
  draft_rev int not null default 1,
  published int, -- номер работающей версии
  created_by uuid references users,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create table process_versions (
  process_id uuid not null references processes on delete cascade,
  version int not null,
  name text not null,
  def jsonb not null,
  published_by uuid references users,
  published_at timestamptz not null default now(),
  primary key (process_id, version)
);

-- Адреса для запуска по ссылке и из других сервисов.
create table process_links (
  process_id uuid primary key references processes on delete cascade,
  token text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table requests (
  id uuid primary key default uuidv7(),
  no bigint generated always as identity unique,
  process_id uuid not null references processes,
  version int not null,
  title text not null default '',
  status text not null default 'active' check (status in ('active', 'done', 'failed', 'cancelled', 'error')),
  result text, -- итог последнего шага «Закончить»
  error text, -- почему остановился автоматический шаг
  starter_id uuid references users,
  team_id uuid references teams,
  row_id uuid references rows, -- строка, с которой началась заявка
  parent_id uuid references requests, -- если запущена другим процессом
  parent_step text,
  depth int not null default 0, -- защита от бесконечной цепочки запусков
  data jsonb not null default '{}', -- значения полей форм
  steps jsonb not null default '{}', -- результаты шагов для ссылок step.<id>.<имя>
  state jsonb not null default '{}', -- где сейчас заявка, формат знает только движок
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index requests_process on requests (process_id, status, created_at desc);
create index requests_starter on requests (starter_id, created_at desc);
create index requests_team on requests (team_id, status);
create index requests_row on requests (row_id);
create index requests_parent on requests (parent_id);

create table tasks (
  id uuid primary key default uuidv7(),
  request_id uuid not null references requests on delete cascade,
  step_id text not null,
  visit int not null default 1, -- который раз заявка пришла на этот шаг
  kind text not null check (kind in ('task', 'approval')),
  title text not null,
  role_id uuid references roles, -- если шаг назначен на роль и его ещё не взяли
  team_id uuid references teams,
  assignee_id uuid references users,
  external text, -- «Покупатель»: выполняет по ссылке
  token text unique,
  status text not null default 'open' check (status in ('open', 'done', 'rejected', 'cancelled')),
  due_at timestamptz,
  late_at timestamptz, -- когда сообщили о просрочке
  comment text,
  result jsonb,
  created_at timestamptz not null default now(),
  taken_at timestamptz,
  done_at timestamptz,
  done_by uuid references users
);
create index tasks_assignee on tasks (assignee_id, status, due_at);
create index tasks_role on tasks (role_id, team_id) where status = 'open' and assignee_id is null;
create index tasks_request on tasks (request_id, step_id);
create index tasks_due on tasks (due_at) where status = 'open' and late_at is null;

create table timers (
  id bigint generated always as identity primary key,
  request_id uuid references requests on delete cascade,
  process_id uuid references processes on delete cascade,
  step_id text,
  visit int not null default 1,
  kind text not null,
  payload jsonb not null default '{}',
  fire_at timestamptz not null,
  done_at timestamptz
);
create index timers_todo on timers (fire_at) where done_at is null;

create table issued_rows (
  id bigint generated always as identity primary key,
  row_id uuid not null references rows on delete cascade,
  base_id uuid not null references bases on delete cascade,
  process_id uuid not null references processes,
  request_id uuid not null references requests on delete cascade,
  step_id text not null,
  user_id uuid references users,
  team_id uuid references teams,
  scope_key text not null, -- в пределах чего строка не повторяется
  status text not null default 'active' check (status in ('active', 'done', 'returned')),
  issued_at timestamptz not null default now(),
  return_at timestamptz,
  closed_at timestamptz
);
create unique index issued_once on issued_rows (row_id, scope_key) where status = 'active';
create index issued_row on issued_rows (row_id, scope_key, status, issued_at desc);
create index issued_user on issued_rows (user_id, issued_at desc);
create index issued_request on issued_rows (request_id);
create index issued_return on issued_rows (return_at) where status = 'active' and return_at is not null;

create table request_log (
  id bigint generated always as identity primary key,
  request_id uuid not null references requests on delete cascade,
  at timestamptz not null default now(),
  step_id text,
  user_id uuid references users,
  kind text not null,
  text text not null,
  data jsonb
);
create index request_log_request on request_log (request_id, id);

-- Финансы: суммы в минимальных единицах валюты --------------------------------

create table accounts (
  id uuid primary key default uuidv7(),
  name text not null,
  kind text not null default 'bank' check (kind in ('bank', 'cash', 'wallet')),
  currency text not null,
  opening bigint not null default 0,
  archived_at timestamptz
);
create table categories (
  id uuid primary key default uuidv7(),
  key text unique, -- salary: по этой статье проводится зарплата
  name text not null,
  kind text not null check (kind in ('income', 'expense')),
  parent_id uuid references categories,
  archived_at timestamptz
);
create table projects (
  id uuid primary key default uuidv7(),
  name text not null,
  archived_at timestamptz
);

create table operations (
  id uuid primary key default uuidv7(),
  no bigint generated always as identity unique,
  kind text not null check (kind in ('income', 'expense', 'transfer')),
  date date not null,
  account_id uuid not null references accounts,
  to_account_id uuid references accounts,
  amount bigint not null check (amount > 0),
  to_amount bigint check (to_amount > 0), -- для перевода между валютами
  category_id uuid references categories,
  team_id uuid references teams,
  project_id uuid references projects,
  partner_row_id uuid references rows,
  request_id uuid references requests,
  comment text not null default '',
  created_by uuid references users,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references users,
  cancel_reason text,
  check ((kind = 'transfer') = (to_account_id is not null)),
  check (to_account_id is distinct from account_id)
);
create index operations_date on operations (date desc, no desc);
create index operations_category on operations (category_id, date);
create index operations_request on operations (request_id);

create table budgets (
  month date not null check (extract(day from month) = 1),
  category_id uuid not null references categories,
  amount bigint not null check (amount >= 0),
  primary key (month, category_id)
);
create table closed_months (
  month date primary key check (extract(day from month) = 1),
  closed_by uuid references users,
  closed_at timestamptz not null default now()
);

create table payrolls (
  id uuid primary key default uuidv7(),
  month date not null check (extract(day from month) = 1),
  status text not null default 'draft' check (status in ('draft', 'review', 'approved', 'paid')),
  request_id uuid references requests,
  approved_by uuid references users,
  approved_at timestamptz,
  paid_at timestamptz,
  created_by uuid references users,
  created_at timestamptz not null default now()
);
create unique index payrolls_month on payrolls (month);

-- Начисления: ставка, за задачу, премия, штраф, процент. Штраф хранится отрицательным.
create table accruals (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users,
  kind text not null check (kind in ('base', 'task', 'bonus', 'penalty', 'percent')),
  amount bigint not null,
  date date not null,
  request_id uuid references requests,
  payroll_id uuid references payrolls,
  comment text not null default '',
  created_by uuid references users,
  created_at timestamptz not null default now()
);
create index accruals_user on accruals (user_id, date);
create index accruals_free on accruals (date) where payroll_id is null;

-- Разделы и отчёты ------------------------------------------------------------

create table sections (
  id uuid primary key default uuidv7(),
  name text not null,
  icon text not null default 'layout-dashboard',
  position int not null default 0,
  layout jsonb not null default '[]',
  created_by uuid references users,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create table reports (
  id uuid primary key default uuidv7(),
  name text not null,
  about text not null default '',
  config jsonb not null,
  schedule jsonb, -- кому и когда присылать
  created_by uuid references users,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
