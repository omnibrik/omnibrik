-- Удаление строки насовсем не должно упираться в старые заявки: у них пропадает только ссылка на строку.
alter table requests drop constraint requests_row_id_fkey;
alter table requests add constraint requests_row_id_fkey foreign key (row_id) references rows on delete set null;

-- Загруженная таблица, пока её сопоставляют с полями и переносят в базу. Разобранные ячейки лежат в файле рядом с остальными файлами.
create table imports (
  id uuid primary key default uuidv7(),
  base_id uuid not null references bases on delete cascade,
  user_id uuid not null references users,
  name text not null,
  path text not null,
  columns jsonb not null, -- названия колонок
  total int not null,
  status text not null default 'ready' check (status in ('ready', 'running', 'done', 'failed')),
  done int not null default 0,
  report jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index imports_old on imports (created_at);
