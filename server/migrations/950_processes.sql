-- Несколько процессов сервера на одной базе: core/bus.ts.

-- Курсы и язык компании лежат в памяти каждого процесса. О переменах сообщает сама база: чем бы их ни поменяли, узнают все.
create function tell_processes() returns trigger language plpgsql as $$
begin
  perform pg_notify('crm', json_build_object('topic', tg_argv[0], 'data', null)::text);
  return null;
end $$;
create trigger rates_told after insert or update or delete or truncate on rates for each statement execute function tell_processes('money');
create trigger rate_sets_told after insert or update or delete or truncate on rate_sets for each statement execute function tell_processes('money');
create trigger currencies_told after insert or update or delete or truncate on currencies for each statement execute function tell_processes('money');
create trigger currency_pegs_told after insert or update or delete or truncate on currency_pegs for each statement execute function tell_processes('money');

create function tell_settings() returns trigger language plpgsql as $$
begin
  if coalesce(new.key, old.key) in ('currency', 'rates') then perform pg_notify('crm', '{"topic":"money","data":null}');
  elsif coalesce(new.key, old.key) in ('brand', 'choices') then perform pg_notify('crm', '{"topic":"lang","data":null}');
  end if;
  return null;
end $$;
create trigger settings_told after insert or update or delete on settings for each row execute function tell_settings();

-- Сколько раз обращались с одного адреса или по одной ссылке. Счёт общий для всех процессов, после сбоя базы начинается заново.
create unlogged table hits (
  key text primary key,
  n int not null,
  until timestamptz not null
);
create index hits_until on hits (until);

-- Какие процессы сейчас работают. Строку обновляет сам процесс, пропавшие убирает дежурный.
create unlogged table server_processes (
  id uuid primary key,
  host text not null,
  pid int not null,
  duty boolean not null default false, -- ведёт очередь событий, таймеры и расписания
  memory int not null default 0, -- занято, МБ
  started_at timestamptz not null default now(),
  seen_at timestamptz not null default now()
);
