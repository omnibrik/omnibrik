-- Телефон для сравнения: одни цифры с кодом страны. Номер с плюсом везде один и тот же, а местный зависит от страны, которую компания выбрала
-- в «Правилах»: code её код, trunk приставка внутри страны, sizes сколько цифр в номере без кода. Страна не выбрана: номер без плюса остаётся
-- как написан. То же самое в JavaScript делает phoneKey из shared/src/phones.ts.
create function phone_key(v text, code text, trunk text, sizes int[]) returns text language sql immutable parallel safe as $$
  select nullif(case
    when ltrim(v) like '+%' then regexp_replace(v, '[^0-9]', '', 'g')
    when regexp_replace(v, '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(v, '[^0-9]', '', 'g'), 3)
    when code is null then regexp_replace(v, '[^0-9]', '', 'g')
    when starts_with(regexp_replace(v, '[^0-9]', '', 'g'), code) and length(regexp_replace(v, '[^0-9]', '', 'g')) - length(code) = any(sizes) then regexp_replace(v, '[^0-9]', '', 'g')
    when trunk <> '' and starts_with(regexp_replace(v, '[^0-9]', '', 'g'), trunk) and length(regexp_replace(v, '[^0-9]', '', 'g')) - length(trunk) = any(sizes)
      then code || substr(regexp_replace(v, '[^0-9]', '', 'g'), length(trunk) + 1)
    when length(regexp_replace(v, '[^0-9]', '', 'g')) = any(sizes) then code || regexp_replace(v, '[^0-9]', '', 'g')
    else regexp_replace(v, '[^0-9]', '', 'g') end, '')
$$;
