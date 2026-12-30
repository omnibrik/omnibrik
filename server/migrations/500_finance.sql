-- Откуда набор берёт курсы. Источники по порядку: валюту даёт первый, кто её знает.
alter table rate_sets drop column source;
alter table rate_sets
  add column sources text[] not null default '{}',
  add column every_minutes int not null default 60 check (every_minutes between 10 and 1440),
  add column next_at timestamptz;

-- rate null: свой курс сняли, снова действует наценка к другому набору.
alter table rates alter column rate drop not null;
alter table rates
  add column source text,            -- имя поставщика; null: ввёл человек или процесс
  add column as_of date,             -- на какую дату курс установлен у поставщика
  add column checked_at timestamptz; -- когда поставщик последний раз подтвердил этот же курс

-- Подозрительный ответ поставщика ждёт решения человека, прежний курс продолжает действовать.
create table rate_doubts (
  set_id uuid not null references rate_sets on delete cascade,
  code text not null references currencies,
  rate numeric not null check (rate > 0),
  old_rate numeric not null,
  source text not null,
  as_of date,
  at timestamptz not null default now(),
  primary key (set_id, code)
);

-- Начальный остаток в основной валюте на день, когда его внесли: от него считается курсовая разница.
alter table accounts add column opening_main bigint;
create unique index accounts_name on accounts (lower(name)) where archived_at is null;
create unique index categories_name on categories (kind, lower(name)) where archived_at is null;
create unique index projects_name on projects (lower(name)) where archived_at is null;

alter table payrolls
  add column rev int not null default 1,                -- растёт при каждом изменении: утверждают то, что видели
  add column builders uuid[] not null default '{}',     -- кто собирал: им утверждать нельзя
  add column rates jsonb,                               -- курсы на день утверждения
  add column warnings jsonb not null default '[]',
  add column operation_id uuid references operations;
create table payroll_items (
  payroll_id uuid not null references payrolls on delete cascade,
  user_id uuid not null references users,
  team_id uuid references teams on delete set null,
  base_full bigint not null default 0, -- ставка за полный месяц
  base bigint not null default 0,      -- за отработанные дни
  base_currency text not null references currencies,
  days int not null default 0,
  days_total int not null default 0,
  currency text not null references currencies, -- валюта выплаты
  lines jsonb,        -- из чего сложилась сумма; заполняется при утверждении
  total bigint,       -- в валюте выплаты
  main_total bigint,  -- в основной валюте
  primary key (payroll_id, user_id)
);
create index payroll_items_user on payroll_items (user_id);
create index accruals_payroll on accruals (payroll_id);
-- Валюта выплаты, если она отличается от валюты ставки.
create table payout_currencies (
  user_id uuid primary key references users on delete cascade,
  currency text not null references currencies
);
