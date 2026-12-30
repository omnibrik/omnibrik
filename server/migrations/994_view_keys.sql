-- «Кто что открывал» отличает человека от его ИИ-агентов и программ. Предел просмотров у человека и его подключений остаётся общим.
alter table view_seen drop constraint view_seen_pkey;
alter table view_seen add column key_id uuid; -- null: смотрел сам человек
create unique index view_seen_one on view_seen (user_id, day, base_id, kind, row_id, key_id) nulls not distinct;

-- Списки для журнала: сколько разных строк за час показали человеку, а сколько каждому его подключению. По view_counts считают только пределы.
create table view_lists (
  user_id uuid not null references users on delete cascade,
  day date not null, -- по часам компании
  base_id uuid not null references bases on delete cascade,
  hour smallint not null,
  key_id uuid,
  n int not null,
  at timestamptz not null default now(),
  unique nulls not distinct (user_id, day, base_id, hour, key_id)
);
create index view_lists_at on view_lists (at desc);
create index view_lists_key on view_lists (key_id, at desc) where key_id is not null;
insert into view_lists (user_id, day, base_id, hour, n, at) select user_id, day, base_id, hour, n, at from view_counts where kind = 'list';
create index view_log_key on view_log (key_id, at desc) where key_id is not null;

/*
 * Считает просмотр и решает, можно ли его показать. Возвращает строки, которые показать можно, в прежнем порядке.
 * fresh: строки, которых сегодня не видел ни человек, ни его подключения. Только они тратят предел.
 * own: строки, новые для того, кто смотрит сейчас. По ним пишется журнал, поэтому просмотр человека не прячется за просмотром его агента и наоборот.
 * Замок держит только счётчик одного человека в одной базе: одновременные запросы не пройдут под пределом вдвоём.
 * p_again: каждое обращение считается заново, даже к той же строке. p_key: чем смотрят, null значит сам человек.
 */
drop function take_views(uuid, uuid, text, uuid[], date, int, int, int, boolean);
create function take_views(p_user uuid, p_base uuid, p_kind text, p_rows uuid[], p_day date, p_hour int, p_per_hour int, p_per_day int, p_again boolean, p_key uuid default null) returns uuid[]
language plpgsql as $$
declare
  fresh uuid[];
  own uuid[];
  room int;
  used_hour int;
  used_day int;
begin
  if p_per_hour is null and p_per_day is null then
    if p_again then
      fresh := p_rows;
    else
      with x as (insert into view_seen (user_id, day, base_id, kind, row_id, key_id) select p_user, p_day, p_base, p_kind, r, p_key from unnest(p_rows) r order by r on conflict do nothing returning row_id)
      select coalesce(array_agg(row_id), '{}') into own from x;
      select coalesce(array_agg(r), '{}') into fresh from unnest(own) r
        where not exists (select 1 from view_seen s where s.user_id = p_user and s.day = p_day and s.base_id = p_base and s.kind = p_kind and s.row_id = r and s.key_id is distinct from p_key);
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
      with x as (insert into view_seen (user_id, day, base_id, kind, row_id, key_id) select p_user, p_day, p_base, p_kind, r, p_key from unnest(p_rows) r order by r on conflict do nothing returning row_id)
      select coalesce(array_agg(row_id), '{}') into own from x;
    end if;
  end if;
  if cardinality(fresh) > 0 then
    insert into view_counts as c (user_id, base_id, kind, day, hour, n) values (p_user, p_base, p_kind, p_day, p_hour, cardinality(fresh))
      on conflict (user_id, day, base_id, kind, hour) do update set n = c.n + excluded.n, at = now();
  end if;
  if p_kind = 'list' and cardinality(own) > 0 then
    insert into view_lists as c (user_id, day, base_id, hour, key_id, n) values (p_user, p_day, p_base, p_hour, p_key, cardinality(own))
      on conflict (user_id, day, base_id, hour, key_id) do update set n = c.n + excluded.n, at = now();
  end if;
  return p_rows;
end $$;
