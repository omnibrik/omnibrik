-- Расчёт при увольнении записывается один раз, вместе с выплатой: что закрыто и какой операцией.
alter table dismissals
  add column from_day date,        -- с какого дня закрыты дни
  add column amount bigint,        -- выплачено, в валюте currency
  add column currency text references currencies,
  add column operation_id uuid references operations; -- отменили операцию: расчёта больше нет. Пусто: платить было нечего
update dismissals d set operation_id = o.id, amount = coalesce(o.orig_amount, o.amount), currency = coalesce(o.orig_currency, (select currency from accounts where id = o.account_id)), from_day = date_trunc('month', d.last_day)::date
  from operations o where o.request_id = d.request_id and o.kind = 'expense' and d.separate;
delete from dismissals where operation_id is null;
alter table dismissals alter column from_day set not null, alter column amount set not null, alter column currency set not null, drop column separate;
drop index dismissals_request;
create index dismissals_operation on dismissals (operation_id);

-- Схемы оплаты: оклад из карточки, за час или вместе. Ставка часа и день, с которого она действует, у каждого свои.
create table pay_schemes (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  monthly boolean not null default true,
  hourly boolean not null default false,
  hour_rate bigint check (hour_rate > 0), -- подставляется при назначении
  currency text references currencies,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  check (monthly or hourly)
);
create unique index pay_schemes_name on pay_schemes (lower(name)) where archived_at is null;
create table pay_terms (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  from_day date not null,
  scheme_id uuid not null references pay_schemes,
  hour_rate bigint check (hour_rate > 0),
  currency text references currencies,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  unique (user_id, from_day)
);
alter table payroll_items add column hours jsonb not null default '[]'; -- оплата по часам: период, часы, ставка, сумма

-- Свои источники курсов: число из JSON по адресу.
create table rate_sources (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  base text not null references currencies,  -- чья цена
  quote text not null references currencies, -- в какой валюте цена
  url text not null,
  path text not null,
  every_minutes int not null default 5 check (every_minutes between 1 and 1440),
  header text,        -- заголовок с секретом
  header_value text,
  secret text,        -- имя секрета из настроек
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  check (base <> quote)
);
create unique index rate_sources_name on rate_sources (lower(name)) where archived_at is null;
-- Разрешения на коммерческое использование курсов этой биржи нет.
update rate_sets set sources = array_remove(sources, 'kraken') where 'kraken' = any(sources);
