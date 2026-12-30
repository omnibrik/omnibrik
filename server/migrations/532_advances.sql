-- Выплаченные авансы. Действует, пока не отменили операцию. Остаток вычитают ближайшие ведомости.
create table advances (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users,
  company_id uuid not null references companies,
  amount bigint not null check (amount > 0),
  currency text not null references currencies,
  date date not null,
  month date check (extract(day from month) = 1), -- аванс по ведомости за этот месяц; null: по просьбе сотрудника
  payroll_id uuid references payrolls,
  request_id uuid references requests,
  operation_id uuid not null references operations,
  comment text not null default '',
  closed_at timestamptz, -- остаток больше не вычитать, например его вернули наличными
  closed_by uuid references users,
  close_reason text,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  check (num_nonnulls(payroll_id, request_id) = 1)
);
create index advances_user on advances (user_id);
create index advances_operation on advances (operation_id);
-- Сколько аванса вычла утверждённая ведомость или расчёт при увольнении, в валюте аванса.
create table advance_returns (
  id uuid primary key default uuidv7(),
  advance_id uuid not null references advances,
  payroll_id uuid references payrolls,
  dismissal_id uuid references dismissals on delete cascade,
  amount bigint not null check (amount > 0),
  check (num_nonnulls(payroll_id, dismissal_id) = 1)
);
create unique index advance_returns_payroll on advance_returns (advance_id, payroll_id) where payroll_id is not null;
create unique index advance_returns_dismissal on advance_returns (advance_id, dismissal_id) where dismissal_id is not null;

-- Правила удержаний с сотрудника и взносов, которые компания платит сверху. Ставки задаёт сама компания.
create table deductions (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  kind text not null default 'withhold' check (kind in ('withhold', 'contribution')),
  percent numeric check (percent > 0 and percent <= 100),
  amount bigint check (amount > 0),
  currency text references currencies, -- валюта суммы и пределов
  base text not null default 'accrued' check (base in ('accrued', 'salary', 'rest')),
  month_limit bigint check (month_limit > 0), -- не больше за одну ведомость
  total_limit bigint check (total_limit > 0), -- не больше за всё время: например, пока не выплачен долг
  scope text not null default 'all' check (scope in ('all', 'role', 'user')),
  role_id uuid references roles,
  user_id uuid references users on delete cascade,
  company_id uuid references companies, -- null: во всех компаниях
  category_id uuid references categories, -- статья расхода для взноса; null: «Зарплата»
  from_month date check (extract(day from from_month) = 1),
  to_month date check (extract(day from to_month) = 1),
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  check (num_nonnulls(percent, amount) = 1),
  check ((amount is null and month_limit is null and total_limit is null) or currency is not null),
  check ((scope = 'role') = (role_id is not null) and (scope = 'user') = (user_id is not null))
);
-- Что удержано на самом деле, в валюте правила. По этим записям правило узнаёт, что предел исчерпан.
create table withholdings (
  id uuid primary key default uuidv7(),
  deduction_id uuid not null references deductions,
  user_id uuid not null references users,
  payroll_id uuid references payrolls,
  dismissal_id uuid references dismissals on delete cascade,
  amount bigint not null check (amount > 0),
  currency text not null references currencies,
  check (num_nonnulls(payroll_id, dismissal_id) = 1)
);
create index withholdings_user on withholdings (user_id, deduction_id);

-- slip: начислено, удержано, вычтено аванса и взносы; заполняется при утверждении. manual: сумма аванса, которую исправил человек.
alter table payroll_items add column slip jsonb, add column manual bigint check (manual >= 0);
-- Взносы компании проводятся отдельными расходами вместе с выплатой и отменяются вместе с ней.
alter table payrolls add column contribution_ops uuid[] not null default '{}';
alter table dismissals add column contribution_ops uuid[] not null default '{}', add column slip jsonb;
