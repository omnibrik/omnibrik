-- Какие строки баз названы в заявке: их выбрали в её полях, создал или нашёл её шаг. По ним в карточке клиента видны все его заявки, а не только те, что запустили из неё.
-- Заполняет сама таблица заявок, как и связи с файлами (210_bases_more.sql): какой бы код ни менял заявку, связь не потеряется.
create table request_rows (
  request_id uuid not null references requests on delete cascade,
  row_id uuid not null, -- без внешнего ключа: он брал бы замок на строку при каждом шаге заявки. Строки нет, значит и карточки, где это видно, тоже
  primary key (row_id, request_id)
);
create index request_rows_request on request_rows (request_id);

/* Значение связи это номер строки или их список. Что это именно строка, а не файл или сотрудник, видно по самой таблице rows. */
create function rows_in(p_values jsonb) returns setof uuid language sql stable as $$
  select r.id from jsonb_each(case when jsonb_typeof(p_values) = 'object' then p_values else '{}' end) d,
    jsonb_array_elements_text(case jsonb_typeof(d.value) when 'array' then d.value when 'string' then jsonb_build_array(d.value) else '[]' end) v(id)
    join rows r on r.id = uuid_or_null(v.id)
$$;
create function rows_of_request(p_data jsonb, p_steps jsonb) returns setof uuid language sql stable as $$
  select rows_in(p_data) union select x.id from jsonb_each(case when jsonb_typeof(p_steps) = 'object' then p_steps else '{}' end) s, rows_in(s.value) x(id)
$$;

create function link_request_rows() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    delete from request_rows l using fresh n, stale o where o.id = n.id and l.request_id = n.id and (n.data is distinct from o.data or n.steps is distinct from o.steps) and l.row_id not in (select rows_of_request(n.data, n.steps));
    insert into request_rows (request_id, row_id) select n.id, x.id from fresh n join stale o on o.id = n.id and (n.data is distinct from o.data or n.steps is distinct from o.steps), rows_of_request(n.data, n.steps) x(id) on conflict do nothing;
  else
    insert into request_rows (request_id, row_id) select n.id, x.id from fresh n, rows_of_request(n.data, n.steps) x(id) on conflict do nothing;
  end if;
  return null;
end $$;
create trigger requests_rows_new after insert on requests referencing new table as fresh for each statement execute function link_request_rows();
create trigger requests_rows_change after update on requests referencing old table as stale new table as fresh for each statement execute function link_request_rows();

insert into request_rows (request_id, row_id) select q.id, x.id from requests q, rows_of_request(q.data, q.steps) x(id) on conflict do nothing;
