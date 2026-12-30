-- Секреты строк и заявок. В rows.data и requests.data лежит только ссылка { "secret": id }.
create table sealed_values (
  id uuid primary key default uuidv7(),
  field_id text not null,
  row_id uuid references rows on delete cascade,
  request_id uuid references requests on delete cascade,
  value bytea not null, -- зашифровано ключом, которого в базе нет
  print bytea not null, -- отпечаток HMAC: по нему ищут точное совпадение и повторы, не расшифровывая
  dropped_at timestamptz, -- значение заменили. Начатая заявка ещё может на него ссылаться, поэтому стирается через 30 дней
  created_at timestamptz not null default now()
);
create index sealed_values_find on sealed_values (field_id, print) where dropped_at is null;
create index sealed_values_row on sealed_values (row_id);
create index sealed_values_request on sealed_values (request_id) where request_id is not null;
create index sealed_values_dropped on sealed_values (dropped_at) where dropped_at is not null;

-- Сколько сотрудник посмотрел: по часам. kind: list строки в списках, card карточки, reveal раскрытые значения.
create table view_counts (
  user_id uuid not null references users on delete cascade,
  base_id uuid not null references bases on delete cascade,
  kind text not null check (kind in ('list', 'card', 'reveal')),
  day date not null, -- по часам компании
  hour smallint not null,
  n int not null,
  at timestamptz not null default now(),
  primary key (user_id, day, base_id, kind, hour)
);
create index view_counts_day on view_counts (day);
create index view_counts_at on view_counts (at desc);
-- Какие строки сотрудник сегодня уже видел: повторный показ не считается, иначе предел съедало бы само обновление экрана. Хранится два дня.
create table view_seen (
  user_id uuid not null references users on delete cascade,
  day date not null,
  base_id uuid not null,
  kind text not null,
  row_id uuid not null,
  primary key (user_id, day, base_id, kind, row_id)
);
create index view_seen_day on view_seen (day);

/*
 * Считает просмотр и решает, можно ли его показать. Возвращает строки, которые показать можно, в прежнем порядке.
 * Замок держит только счётчик одного человека в одной базе: одновременные запросы не пройдут под пределом вдвоём.
 * again: каждое обращение считается заново, даже к той же строке.
 */
create function take_views(p_user uuid, p_base uuid, p_kind text, p_rows uuid[], p_day date, p_hour int, p_per_hour int, p_per_day int, p_again boolean) returns uuid[]
language plpgsql as $$
declare
  fresh uuid[];
  room int;
  used_hour int;
  used_day int;
begin
  if p_per_hour is null and p_per_day is null then
    if p_again then
      fresh := p_rows;
    else
      with x as (insert into view_seen (user_id, day, base_id, kind, row_id) select p_user, p_day, p_base, p_kind, r from unnest(p_rows) r order by r on conflict do nothing returning row_id)
      select coalesce(array_agg(row_id), '{}') into fresh from x;
    end if;
  else
    perform pg_advisory_xact_lock(hashtextextended(p_user::text || p_base::text || p_kind, 7));
    if p_again then
      fresh := p_rows;
    else
      select coalesce(array_agg(r order by i), '{}') into fresh from unnest(p_rows) with ordinality t(r, i)
        where not exists (select 1 from view_seen s where s.user_id = p_user and s.day = p_day and s.base_id = p_base and s.kind = p_kind and s.row_id = r);
    end if;
    select coalesce(sum(n) filter (where hour = p_hour), 0), coalesce(sum(n), 0) into used_hour, used_day
      from view_counts where user_id = p_user and day = p_day and base_id = p_base and kind = p_kind;
    room := greatest(0, least(coalesce(p_per_hour - used_hour, 2147483647), coalesce(p_per_day - used_day, 2147483647)));
    if cardinality(fresh) > room then
      p_rows := array(select r from unnest(p_rows) with ordinality t(r, i) where r <> all(fresh[room + 1:]) order by i);
      fresh := fresh[1:room];
    end if;
    if not p_again then
      insert into view_seen (user_id, day, base_id, kind, row_id) select p_user, p_day, p_base, p_kind, r from unnest(fresh) r on conflict do nothing;
    end if;
  end if;
  if cardinality(fresh) > 0 then
    insert into view_counts as c (user_id, base_id, kind, day, hour, n) values (p_user, p_base, p_kind, p_day, p_hour, cardinality(fresh))
      on conflict (user_id, day, base_id, kind, hour) do update set n = c.n + excluded.n, at = now();
  end if;
  return p_rows;
end $$;

-- Предел, в который упёрлись сегодня, и насколько его подняли.
create table view_limits (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  base_id uuid not null references bases on delete cascade,
  kind text not null,
  day date not null,
  hit_at timestamptz not null default now(),
  extra int not null default 0, -- сколько разрешили сверх предела на этот день
  raised_by uuid references users,
  raised_at timestamptz,
  unique (user_id, base_id, kind, day)
);

-- Кто что открывал: карточки, раскрытые значения, выгрузки и просмотр самого отчёта. Строки в списках лежат в view_counts.
create table view_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid not null references users,
  kind text not null check (kind in ('card', 'reveal', 'copy', 'export', 'log')),
  base_id uuid,
  row_id uuid,
  request_id uuid,
  field_id text,
  n int, -- сколько строк выгрузили
  field text, -- название поля в тот момент: поле могут удалить
  key_id uuid -- открыто по ключу программы или ИИ-агентом
);
create index view_log_at on view_log (at desc, id desc);
create index view_log_user on view_log (user_id, at desc);
create index view_log_base on view_log (base_id, at desc);
create index view_log_row on view_log (row_id, at desc) where row_id is not null;

-- Один сигнал о необычной активности на человека в день: следующие причины дописываются к нему без новых уведомлений.
create table view_alerts (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  day date not null,
  reasons jsonb not null default '[]', -- [{ kind, at, … }]
  at timestamptz not null default now(),
  seen_by uuid references users,
  seen_at timestamptz,
  unique (user_id, day)
);

-- Секрет, который автор процесса разрешил показать покупателю: на странице заказа или в сообщении. Одна запись на значение.
create table secret_handouts (
  id uuid primary key default uuidv7(),
  request_id uuid not null references requests on delete cascade,
  sealed_id uuid not null,
  field text not null,
  way text not null check (way in ('page', 'message')),
  message_id uuid,
  at timestamptz not null default now(),
  unique (request_id, sealed_id)
);

-- Имя сотрудника и время поверх страниц баз.
alter table roles add column watermark boolean not null default false;

-- Сообщение, в котором клиент получает секрет: в переписке остаются точки, настоящий текст лежит здесь до отправки.
create table sealed_messages (
  message_id uuid primary key,
  value bytea not null,
  created_at timestamptz not null default now()
);
