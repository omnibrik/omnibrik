-- Наши компании (юрлица). Счёт принадлежит одной из них, операция узнаёт компанию по счёту.
create table companies (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  main boolean not null default false,
  data jsonb not null default '{}', -- реквизиты, поля описаны в settings.company_fields
  pay_account_id uuid references accounts, -- с какого счёта платится зарплата, если в процессе указан счёт другой компании
  position int not null default 0,
  archived_at timestamptz
);
create unique index companies_main on companies (main) where main;
create unique index companies_name on companies (lower(name)) where archived_at is null;
insert into companies (key, name, main) values ('main', coalesce(nullif((select value->>'name' from settings where key = 'brand'), ''), 'Моя компания'), true);
insert into settings (key, value) values ('company_fields', '[
  {"id": "full_name", "name": "Полное название", "type": "text"},
  {"id": "tax_id", "name": "Налоговый номер", "type": "text"},
  {"id": "address", "name": "Адрес", "type": "long"},
  {"id": "bank", "name": "Банковские реквизиты", "type": "long"},
  {"id": "head", "name": "Руководитель", "type": "text"},
  {"id": "phone", "name": "Телефон", "type": "phone"},
  {"id": "email", "name": "Почта", "type": "email"}
]') on conflict (key) do nothing;

-- Всё, что было раньше, относится к основной компании.
create function main_company() returns uuid language sql stable as 'select id from companies where main';
alter table accounts add column company_id uuid not null default main_company() references companies;
create index accounts_company on accounts (company_id);
alter table budgets add column company_id uuid not null default main_company() references companies;
alter table budgets drop constraint budgets_pkey, add primary key (month, category_id, company_id);

-- Кто платит сотруднику с этого месяца. Нет записи: основная компания.
create table pay_companies (
  user_id uuid not null references users on delete cascade,
  from_month date not null check (extract(day from from_month) = 1),
  company_id uuid not null references companies,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  primary key (user_id, from_month)
);

-- На месяц у каждой компании своя ведомость зарплаты и своя ведомость аванса.
alter table payrolls add column company_id uuid not null default main_company() references companies;
alter table payrolls add column kind text not null default 'salary' check (kind in ('salary', 'advance'));
drop index payrolls_month;
create unique index payrolls_month on payrolls (month, kind, company_id);
alter table dismissals add column company_id uuid not null default main_company() references companies;
