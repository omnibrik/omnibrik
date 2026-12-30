-- Похожие строки, объединение, связи файлов и календарь по ссылке.

-- В каком виде значения сравниваются, когда ищут похожие строки. То же самое в JavaScript делает matchKey из shared/src/match.ts. Телефоны: phone_key.
create function match_key(kind text, v text) returns text language sql immutable parallel safe as $$
  select nullif(case kind
    when 'phone' then x.digits
    when 'email' then lower(btrim(v))
    when 'url' then regexp_replace(regexp_replace(lower(btrim(v)), '^https?://(www\.)?', ''), '/+$', '')
    when 'text' then btrim(regexp_replace(translate(lower(v), 'ё', 'е'), '[ \t\r\n\f\v\u00a0\u202f]+', ' ', 'g'))
    when 'long' then btrim(regexp_replace(translate(lower(v), 'ё', 'е'), '[ \t\r\n\f\v\u00a0\u202f]+', ' ', 'g'))
    else v end, '')
  from (select case when kind = 'phone' then regexp_replace(v, '[^0-9]', '', 'g') end as digits) x
$$;
-- По каким полям система ищет похожую строку, когда добавляют новую. null: по телефонам и почте, пустой список: не искать.
alter table bases add column doubles text[];

-- Объединение двух строк. Пока вторая лежит в корзине, его можно вернуть: здесь записано всё, что изменилось и переехало.
create table row_merges (
  id uuid primary key default uuidv7(),
  row_id uuid not null references rows on delete cascade, -- вторая строка, она в корзине
  into_id uuid not null references rows on delete cascade, -- главная
  user_id uuid references users,
  at timestamptz not null default now(),
  changes jsonb not null, -- что изменилось в главной: { поле: [было, стало] }
  moved jsonb not null, -- что переехало
  undone_at timestamptz
);
create unique index row_merges_row on row_merges (row_id) where undone_at is null;
create index row_merges_into on row_merges (into_id);

-- Где лежит файл. Заполняют сами таблицы: какой бы код ни менял строку или заявку, связь не потеряется.
-- Файлы обсуждений и переписки с клиентами связаны со своими сообщениями в talk_files и client_files.
create table file_links (
  file_id uuid not null references files on delete cascade,
  row_id uuid references rows on delete cascade,
  request_id uuid references requests on delete cascade,
  check ((row_id is null) <> (request_id is null)),
  unique nulls not distinct (file_id, row_id, request_id)
);
create index file_links_row on file_links (row_id) where row_id is not null;
create index file_links_request on file_links (request_id) where request_id is not null;

create function uuid_or_null(v text) returns uuid language sql immutable parallel safe as $$
  select case when v ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then v::uuid end
$$;
/* Файлы лежат только в полях типа «Файл». У заявки поля описаны в процессе, поэтому там это любой список, в котором нашёлся файл. */
create function files_of_row(p_base uuid, p_data jsonb) returns setof uuid language sql stable as $$
  select distinct f.id from fields d, jsonb_array_elements_text(case when jsonb_typeof(p_data -> d.id) = 'array' then p_data -> d.id else '[]' end) v(id) join files f on f.id = uuid_or_null(v.id)
  where d.base_id = p_base and d.type = 'file'
$$;
create function files_of_request(p_data jsonb) returns setof uuid language sql stable as $$
  select distinct f.id from jsonb_each(p_data) d, jsonb_array_elements(case when jsonb_typeof(d.value) = 'array' then d.value else '[]' end) v(x) join files f on f.id = uuid_or_null(v.x #>> '{}')
$$;

create function link_row_files() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    delete from file_links l using fresh n, stale o where o.id = n.id and l.row_id = n.id and n.data is distinct from o.data and l.file_id not in (select files_of_row(n.base_id, n.data));
    insert into file_links (file_id, row_id) select x.id, n.id from fresh n join stale o on o.id = n.id and n.data is distinct from o.data, files_of_row(n.base_id, n.data) x(id)
      where n.base_id in (select base_id from fields where type = 'file') on conflict do nothing;
  else
    insert into file_links (file_id, row_id) select x.id, n.id from fresh n, files_of_row(n.base_id, n.data) x(id)
      where n.base_id in (select base_id from fields where type = 'file') on conflict do nothing;
  end if;
  return null;
end $$;
create trigger rows_files_new after insert on rows referencing new table as fresh for each statement execute function link_row_files();
create trigger rows_files_change after update on rows referencing old table as stale new table as fresh for each statement execute function link_row_files();

create function link_request_files() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    delete from file_links l using fresh n, stale o where o.id = n.id and l.request_id = n.id and n.data is distinct from o.data and l.file_id not in (select files_of_request(n.data));
    insert into file_links (file_id, request_id) select x.id, n.id from fresh n join stale o on o.id = n.id and n.data is distinct from o.data, files_of_request(n.data) x(id) on conflict do nothing;
  else
    insert into file_links (file_id, request_id) select x.id, n.id from fresh n, files_of_request(n.data) x(id) on conflict do nothing;
  end if;
  return null;
end $$;
create trigger requests_files_new after insert on requests referencing new table as fresh for each statement execute function link_request_files();
create trigger requests_files_change after update on requests referencing old table as stale new table as fresh for each statement execute function link_request_files();

insert into file_links (file_id, row_id) select x.id, r.id from rows r, files_of_row(r.base_id, r.data) x(id) where r.base_id in (select base_id from fields where type = 'file') on conflict do nothing;
insert into file_links (file_id, request_id) select x.id, q.id from requests q, files_of_request(q.data) x(id) on conflict do nothing;

-- Личный адрес календаря. Сам адрес зашифрован: его показывают только владельцу, чтобы добавить на второе устройство.
create table calendar_links (
  user_id uuid primary key references users on delete cascade,
  print bytea not null unique, -- по отпечатку секретной части адреса находят владельца
  value bytea not null,
  tasks boolean not null default true, -- мои задачи со сроками
  views uuid[] not null default '{}', -- виды баз типа «Календарь»
  made_at timestamptz not null default now(),
  read_at timestamptz -- когда его последний раз забирал календарь
);

-- История второй строки переезжает в главную: здесь видно, от какой строки пришла запись.
alter table row_history add column from_row uuid;
alter table row_history add column from_no bigint;
