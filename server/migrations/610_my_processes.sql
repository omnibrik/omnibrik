-- «Мои процессы» в боковом меню: что человек уже открывал и чем пользуется чаще.
create table process_visits (
  user_id uuid not null references users on delete cascade,
  process_id uuid not null references processes on delete cascade,
  weight double precision not null default 1, -- сколько раз открывал и запускал. За 30 дней вес падает вдвое
  visited_at timestamptz not null default now(), -- на какой момент посчитан вес
  primary key (user_id, process_id)
);
-- Процессы, которые уже работали до обновления, новыми не считаются, а их порядок сразу берётся из заявок.
insert into process_visits (user_id, process_id, weight)
  select u.id, p.id, coalesce(s.weight, 0)
  from users u cross join processes p left join (
    select starter_id, process_id, sum(power(0.5, extract(epoch from now() - created_at) / 2592000)) as weight
    from requests where starter_id is not null and created_at > now() - interval '90 days' group by 1, 2
  ) s on s.starter_id = u.id and s.process_id = p.id
  where u.status <> 'dismissed' and p.published is not null and p.archived_at is null and not p.is_block;
