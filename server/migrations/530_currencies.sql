-- Каталог валют мира лежит в коде, в базе только включённые. Пустое название берётся из каталога на языке читателя.
alter table currencies alter column name drop not null;
update currencies set name = null where (code, name) in (('USD', 'Доллар США'), ('EUR', 'Евро'), ('GBP', 'Фунт стерлингов'), ('CNY', 'Китайский юань'), ('USDT', 'USDT'), ('BTC', 'Биткоин'));
-- Есть суммы, счета или процессы в этой валюте: такие валюты стоят в списках первыми, а курс к ним точнее. Пересчитывается вместе с курсами.
alter table currencies add column used boolean not null default false;

-- Своя валюта как доля от другой, например балл = 0,01 USD. base null: доли больше нет, курс вводят или берут из источника.
-- Прежние доли остаются: по ним считается прошлое.
create table currency_pegs (
  code text not null references currencies,
  at timestamptz not null default now(),
  base text references currencies,
  rate numeric check (rate > 0),
  created_by uuid references users,
  primary key (code, at),
  check ((base is null) = (rate is null)),
  check (base <> code)
);

-- Источник включён с первого дня. Там, где основная валюта уже выбрана, выбор источника остаётся за человеком.
update rate_sets set sources = '{frankfurter}' where key = 'main' and sources = '{}'
  and coalesce((select value from settings where key = 'currency'), 'null'::jsonb) = 'null'::jsonb and not exists (select 1 from rates);
-- О каких валютах уже предупредили, что курс устарел: напоминание приходит один раз.
alter table rate_sets add column stale_told text[] not null default '{}';

-- Избранные пары каждого сотрудника.
create table rate_pairs (
  user_id uuid not null references users on delete cascade,
  base text not null references currencies,
  quote text not null references currencies,
  position int not null default 0,
  primary key (user_id, base, quote),
  check (base <> quote)
);
