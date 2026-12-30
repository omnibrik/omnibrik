-- Калькуляторы: поля ввода и строки расчёта. Работающий процесс держится за номер версии, поэтому версии не меняются.
create table calculators (
  id uuid primary key default uuidv7(),
  key text unique,
  name text not null,
  about text not null default '',
  icon text not null default 'scale',
  version int not null default 1,
  position int not null default 0,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create table calculator_versions (
  calculator_id uuid not null references calculators on delete cascade,
  version int not null,
  def jsonb not null,
  saved_by uuid references users,
  saved_at timestamptz not null default now(),
  primary key (calculator_id, version)
);

alter table grants drop constraint grants_object_check;
alter table grants add constraint grants_object_check check (object in ('cap', 'base', 'kind', 'process', 'section', 'report', 'calculator'));

-- Задания на выполнение кода: движок берёт их по одному.
create index timers_code on timers (fire_at, id) where done_at is null and kind = 'code';
