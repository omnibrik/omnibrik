-- Часовой пояс компании тоже лежит в памяти каждого процесса: по нему формулы считают «сегодня».
create or replace function tell_settings() returns trigger language plpgsql as $$
begin
  if coalesce(new.key, old.key) in ('currency', 'rates') then perform pg_notify('crm', '{"topic":"money","data":null}');
  elsif coalesce(new.key, old.key) in ('brand', 'choices', 'workdays') then perform pg_notify('crm', '{"topic":"lang","data":null}');
  end if;
  return null;
end $$;
