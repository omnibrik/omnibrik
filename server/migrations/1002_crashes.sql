-- На чём сломалась сама программа. Администратор видит причину в «Сервере и хранении», а не в журнале на сервере.
-- Одинаковые поломки складываются в одну строку.
create table crashes (
  id uuid primary key default uuidv7(),
  place text not null,
  reason text not null,
  source text not null,
  version text not null,
  times int not null default 1,
  -- У кого случилось в последний раз. Пусто: в фоновой работе.
  user_id uuid references users on delete set null,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  constraint crashes_same unique (place, reason, source, version)
);
create index crashes_last on crashes (last_at);
