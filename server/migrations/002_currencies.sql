-- Валюты и курсы. Основная валюта лежит в settings.currency.

create table currencies (
  code text primary key check (code ~ '^[A-Z0-9]{2,10}$'),
  name text not null,
  symbol text not null default '',
  digits int not null default 2 check (digits between 0 and 8),
  position int not null default 0,
  archived_at timestamptz
);
insert into currencies (code, name, symbol, digits, position) values
  ('USD', 'Доллар США', '$', 2, 1),
  ('EUR', 'Евро', '€', 2, 2),
  ('GBP', 'Фунт стерлингов', '£', 2, 3),
  ('CNY', 'Китайский юань', '¥', 2, 4),
  ('USDT', 'USDT', '', 6, 5),
  ('BTC', 'Биткоин', '₿', 8, 6);

-- Наборы курсов: основной, покупка, продажа, свой для отдельного вида сделок.
create table rate_sets (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  source text not null default 'manual', -- manual или имя поставщика курсов
  parent_id uuid references rate_sets, -- курс считается от другого набора
  markup numeric not null default 0 check (markup > -100), -- наценка к нему в процентах
  position int not null default 0,
  updated_at timestamptz,
  error text, -- почему не удалось последнее обновление
  archived_at timestamptz,
  check (parent_id is distinct from id)
);
insert into rate_sets (key, name, position) values ('main', 'Основной', 0);
insert into rate_sets (key, name, position, parent_id) select 'buy', 'Покупка', 1, id from rate_sets where key = 'main';
insert into rate_sets (key, name, position, parent_id) select 'sell', 'Продажа', 2, id from rate_sets where key = 'main';

-- Сколько основной валюты стоит единица code. Старые курсы не удаляются: по ним считается прошлое.
create table rates (
  set_id uuid not null references rate_sets on delete cascade,
  code text not null references currencies,
  at timestamptz not null default now(),
  rate numeric not null check (rate > 0),
  created_by uuid references users, -- null: пришёл от поставщика
  primary key (set_id, code, at)
);

alter table accounts add foreign key (currency) references currencies;

-- Операция хранится в валюте счёта. Если платили в другой, рядом лежат исходная сумма и курс.
alter table operations
  add column orig_amount bigint,
  add column orig_currency text references currencies,
  add column rate numeric,
  add column main_amount bigint, -- в основной валюте по курсу на дату операции; null, если курса не было
  add check ((orig_amount is null) = (orig_currency is null));

alter table accruals add column currency text references currencies; -- null: основная валюта
