-- Поиск похожих строк проходит по всей базе и для каждой строки зовёт match_key. Прежняя запись с вложенным запросом выполнялась как отдельная
-- программа. Одно выражение база встраивает в сам запрос и оставляет в нём только нужный вид поля. Ответ тот же.
create or replace function match_key(kind text, v text) returns text language sql immutable parallel safe as $$
  select nullif(case kind
    when 'phone' then regexp_replace(v, '[^0-9]', '', 'g')
    when 'email' then lower(btrim(v))
    when 'url' then regexp_replace(regexp_replace(lower(btrim(v)), '^https?://(www\.)?', ''), '/+$', '')
    when 'text' then btrim(regexp_replace(translate(lower(v), 'ё', 'е'), '[ \t\r\n\f\v\u00a0\u202f]+', ' ', 'g'))
    when 'long' then btrim(regexp_replace(translate(lower(v), 'ё', 'е'), '[ \t\r\n\f\v\u00a0\u202f]+', ' ', 'g'))
    else v end, '')
$$;
