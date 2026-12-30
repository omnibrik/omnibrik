-- Какие строки и файлы названы в заявке и в строке (999_request_rows.sql, 210_bases_more.sql), база искала перебором: сколько номеров в значениях, она не знает, ждала десятки тысяч
-- и каждый раз читала таблицу строк целиком. На ста тысячах строк это треть секунды на каждый шаг каждой заявки. Подзапрос с limit 1 велит искать каждый номер по указателю.
create or replace function files_of_row(p_base uuid, p_data jsonb) returns setof uuid language sql stable as $$
  select distinct f.id from fields d, jsonb_array_elements_text(case when jsonb_typeof(p_data -> d.id) = 'array' then p_data -> d.id else '[]' end) v(id),
    lateral (select x.id from files x where x.id = uuid_or_null(v.id) limit 1) f
  where d.base_id = p_base and d.type = 'file'
$$;
-- Полей «Файл» единицы, а спрашивают про них при каждой правке строки.
create index fields_files on fields (base_id) where type = 'file';
create or replace function files_of_request(p_data jsonb) returns setof uuid language sql stable as $$
  select distinct f.id from jsonb_each(p_data) d, jsonb_array_elements(case when jsonb_typeof(d.value) = 'array' then d.value else '[]' end) v(x),
    lateral (select y.id from files y where y.id = uuid_or_null(v.x #>> '{}') limit 1) f
$$;
create or replace function rows_in(p_values jsonb) returns setof uuid language sql stable as $$
  select r.id from jsonb_each(case when jsonb_typeof(p_values) = 'object' then p_values else '{}' end) d,
    jsonb_array_elements_text(case jsonb_typeof(d.value) when 'array' then d.value when 'string' then jsonb_build_array(d.value) else '[]' end) v(id),
    lateral (select x.id from rows x where x.id = uuid_or_null(v.id) limit 1) r
$$;

/* Соединение с базой запоминает план первого раза, а правят то одну строку, то тысячи сразу. Поэтому план здесь один на все случаи: изменившиеся строки находятся вычитанием,
   а не сравнением каждой с каждой, нужные номера лежат списком рядом со строкой, прежние связи берутся по указателю. */
create or replace function link_row_files() returns trigger language plpgsql set enable_hashjoin = off set enable_mergejoin = off as $$
begin
  if tg_op = 'UPDATE' then
    with changed as materialized (select c.id, array(select x.id from files_of_row(c.base_id, c.data) x(id)) as need from (select id, base_id, data from fresh except select id, base_id, data from stale) c),
      gone as (delete from file_links l using changed c where l.row_id = c.id and l.file_id <> all (c.need))
    insert into file_links (file_id, row_id) select x.id, c.id from changed c, unnest(c.need) x(id) on conflict do nothing;
  else
    insert into file_links (file_id, row_id) select x.id, n.id from fresh n, files_of_row(n.base_id, n.data) x(id) on conflict do nothing;
  end if;
  return null;
end $$;
create or replace function link_request_files() returns trigger language plpgsql set enable_hashjoin = off set enable_mergejoin = off as $$
begin
  if tg_op = 'UPDATE' then
    with changed as materialized (select c.id, array(select x.id from files_of_request(c.data) x(id)) as need from (select id, data from fresh except select id, data from stale) c),
      gone as (delete from file_links l using changed c where l.request_id = c.id and l.file_id <> all (c.need))
    insert into file_links (file_id, request_id) select x.id, c.id from changed c, unnest(c.need) x(id) on conflict do nothing;
  else
    insert into file_links (file_id, request_id) select x.id, n.id from fresh n, files_of_request(n.data) x(id) on conflict do nothing;
  end if;
  return null;
end $$;
create or replace function link_request_rows() returns trigger language plpgsql set enable_hashjoin = off set enable_mergejoin = off as $$
begin
  if tg_op = 'UPDATE' then
    with changed as materialized (select c.id, array(select x.id from rows_of_request(c.data, c.steps) x(id)) as need from (select id, data, steps from fresh except select id, data, steps from stale) c),
      gone as (delete from request_rows l using changed c where l.request_id = c.id and l.row_id <> all (c.need))
    insert into request_rows (request_id, row_id) select c.id, x.id from changed c, unnest(c.need) x(id) on conflict do nothing;
  else
    insert into request_rows (request_id, row_id) select n.id, x.id from fresh n, rows_of_request(n.data, n.steps) x(id) on conflict do nothing;
  end if;
  return null;
end $$;
