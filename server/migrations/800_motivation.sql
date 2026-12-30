-- Мотивация: уровни, комиссии, повышения.

-- Линейка уровней своя у каждого вида работы.
create table grade_lines (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  about text not null default '',
  role_id uuid references roles on delete set null, -- получивший эту роль сразу встаёт на первый уровень
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index grade_lines_name on grade_lines (lower(name)) where archived_at is null;

create table grades (
  id uuid primary key default uuidv7(),
  key text unique,
  line_id uuid not null references grade_lines,
  name text not null,
  color text not null default 'slate',
  about text not null default '',
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index grades_name on grades (line_id, lower(name)) where archived_at is null;

-- Ставка часа уровня с выбранного дня. Прошлые дни считаются по прежней. rate null: с этого дня ставки у уровня нет.
create table grade_hours (
  grade_id uuid not null references grades on delete cascade,
  from_day date not null,
  rate bigint check (rate > 0),
  currency text references currencies, -- null: основная
  primary key (grade_id, from_day)
);

-- История уровней человека. Действует последняя запись в линейке, начавшаяся не позже нужного момента.
create table user_grades (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  line_id uuid not null references grade_lines,
  grade_id uuid references grades, -- null: из линейки убрали
  since timestamptz not null default clock_timestamp(),
  how text not null check (how in ('role', 'hand', 'process')),
  reason text not null default '',
  set_by uuid references users, -- кто поставил или одобрил
  request_id uuid references requests
);
create index user_grades_last on user_grades (user_id, line_id, since desc);
create index user_grades_grade on user_grades (grade_id);

-- Роль выдают из нескольких мест: карточка сотрудника, процесс приёма, удаление другой роли. Первый уровень должен появиться при любом из них.
create function first_grade() returns trigger language plpgsql as $$
begin
  insert into user_grades (user_id, line_id, grade_id, how)
  select new.user_id, l.id, g.id, 'role' from grade_lines l
    join lateral (select id from grades where line_id = l.id and archived_at is null order by position, created_at, id limit 1) g on true
  where l.role_id = new.role_id and l.archived_at is null
    and exists (select 1 from users u where u.id = new.user_id and u.kind = 'person')
    and (select x.grade_id from user_grades x where x.user_id = new.user_id and x.line_id = l.id order by x.since desc, x.id desc limit 1) is null;
  return null;
end $$;
create trigger user_roles_grade after insert on user_roles for each row execute function first_grade();

create table commission_rules (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  active boolean not null default false,
  enabled_at timestamptz,               -- заявки, закрытые раньше, комиссии не дают
  version int not null default 1,
  base_version int not null default 1,  -- какая версия действовала в день включения: по ней идут и заявки, начатые до него
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index commission_rules_name on commission_rules (lower(name)) where archived_at is null;
-- Заявка идёт по той версии, что действовала, когда её начали.
create table commission_rule_versions (
  rule_id uuid not null references commission_rules on delete cascade,
  version int not null,
  def jsonb not null, -- CommissionDef
  since timestamptz not null default clock_timestamp(),
  created_by uuid references users,
  primary key (rule_id, version)
);

-- Комиссия за одну заявку по одному правилу одному человеку, вместе с тем, из чего она сложилась.
create table commissions (
  id uuid primary key default uuidv7(),
  request_id uuid not null references requests,
  rule_id uuid not null references commission_rules,
  version int not null,
  user_id uuid not null references users,
  at timestamptz not null,   -- когда закрыта заявка
  day date not null,         -- тот же день по часам компании: по нему месяц ведомости и предел
  company_id uuid not null references companies,
  grade_id uuid references grades,
  rate numeric,              -- процент, сумма или {rate} в формуле
  base_amount bigint,        -- от какой суммы считали процент
  base_currency text,
  fx numeric,                -- курс пересчёта на момент закрытия
  people int not null default 1, -- между сколькими разделили
  amount bigint not null default 0,
  currency text,
  full_amount bigint,        -- сколько вышло до месячного предела
  main_amount bigint,        -- в основной валюте по тому же курсу
  limit_amount bigint,       -- сколько из предела израсходовано, в валюте предела
  limit_currency text,
  problem text,              -- почему не посчитано
  accrual_id uuid references accruals,
  reversed_at timestamptz,
  reversed_by uuid references users,
  reverse_reason text,
  reversal_id uuid references accruals,
  created_at timestamptz not null default now(),
  unique (request_id, rule_id, user_id)
);
create index commissions_user on commissions (user_id, day desc);
create index commissions_month on commissions (day desc, id);
create index commissions_problem on commissions (rule_id) where problem is not null;

-- Денежные поля закрытых заявок: по ним считаются показатели «на какую сумму». Заодно отмечает, какие заявки уже учтены.
create table counted_requests (
  request_id uuid primary key references requests on delete cascade,
  at timestamptz not null default now()
);
create table request_sums (
  request_id uuid not null references requests on delete cascade,
  field text not null,       -- data.<id> или row.<id>
  main boolean not null,     -- первое денежное поле: сумма заявки, если другое не выбрали
  amount bigint not null,
  currency text not null,
  main_amount bigint,        -- по курсу на момент закрытия; null: курса не было
  primary key (request_id, field)
);
create index requests_done on requests (finished_at desc) where status = 'done';
create index tasks_done_by on tasks (done_by, done_at) where done_by is not null;

-- Переход на следующий уровень.
create table promotion_rules (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  from_id uuid not null references grades,
  to_id uuid not null references grades,
  active boolean not null default false,
  match text not null default 'all' check (match in ('all', 'any')),
  period text not null default 'month' check (period in ('month', 'days30', 'days90', 'grade')),
  items jsonb not null, -- PromotionItem[]
  process_id uuid references processes,
  wait_days int not null default 30 check (wait_days between 0 and 3650), -- через сколько дней после отказа предлагать снова
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  check (from_id <> to_id)
);
create unique index promotion_rules_from on promotion_rules (from_id) where archived_at is null;

create table promotions (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  line_id uuid not null references grade_lines,
  rule_id uuid not null references promotion_rules,
  from_id uuid not null references grades,
  to_id uuid not null references grades,
  facts jsonb not null, -- показатели в день предложения
  request_id uuid references requests,
  status text not null default 'open' check (status in ('open', 'accepted', 'declined', 'failed')),
  reason text not null default '',
  decided_by uuid references users,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  again_at timestamptz -- раньше новое предложение не создаётся
);
create unique index promotions_open on promotions (user_id, line_id) where status = 'open';
create index promotions_user on promotions (user_id, line_id, created_at desc);
create index promotions_request on promotions (request_id);

-- В какие дни уже проверили всех: проверка раз в день, даже если серверов несколько.
create table growth_days (day date primary key);

-- Кто на каком уровне сейчас. grade_id null: из линейки убрали.
create view current_grades as
  select distinct on (g.user_id, g.line_id) g.user_id, g.line_id, g.grade_id, g.since
  from user_grades g join grade_lines l on l.id = g.line_id and l.archived_at is null order by g.user_id, g.line_id, g.since desc, g.id desc;
