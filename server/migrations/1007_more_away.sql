-- Отпусков у сотрудника бывает несколько: этот согласовали на август, а следующий уже на декабрь.
-- В учётной записи лежит ближайший, по нему работает вся система. Здесь остальные: прошедшие и те, до которых очередь ещё не дошла.
create table away_more (
  user_id uuid not null references users on delete cascade,
  from_day date not null,
  until_day date not null,
  substitute_id uuid references users,
  primary key (user_id, from_day),
  check (until_day >= from_day)
);
