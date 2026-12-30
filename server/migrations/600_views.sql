-- Отчёты, разделы меню и быстрый поиск.
alter table reports add column if not exists next_at timestamptz; -- когда отправить в следующий раз
alter table reports add column if not exists version int not null default 1;
alter table sections add column if not exists version int not null default 1;
create index if not exists reports_next on reports (next_at) where next_at is not null and archived_at is null;
-- Просрочки и исполнители заявки считаются по её задачам.
create index if not exists tasks_request_doer on tasks (request_id, done_by);

create extension if not exists pg_trgm;
-- pg_trgm делит на тройки только буквы, известные системе, а базы у нас создаются с правилами C: кириллица для него знаки препинания.
-- Поэтому буквы подменяются латинскими. Совпадение неточное, точную проверку делает сам запрос поиска.
create or replace function rough_text(t text) returns text language sql immutable strict parallel safe as $$
  select translate(lower(t), 'абвгдеёжзийклмнопрстуфхцчшщъыьэюяәғқңөұүһі', 'abvgdeejziiklmnoprstufhcqwx0y1987agknouuhi')
$$;
-- Только значения: названия полей в поиск не попадают.
create or replace function rough_values(d jsonb) returns text language sql immutable strict parallel safe as $$
  select translate(lower(jsonb_path_query_array(d, '$.*')::text), 'абвгдеёжзийклмнопрстуфхцчшщъыьэюяәғқңөұүһі', 'abvgdeejziiklmnoprstufhcqwx0y1987agknouuhi')
$$;
create index if not exists rows_rough on rows using gin (rough_values(data) gin_trgm_ops) where deleted_at is null;
create index if not exists requests_rough on requests using gin (rough_text(title) gin_trgm_ops);
