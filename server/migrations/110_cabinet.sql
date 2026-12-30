-- Личный кабинет и учёт рабочего времени.

alter table users add column photo_id uuid references files on delete set null;
-- Виды уведомлений, от которых сотрудник отказался: shared/src/notices.ts.
alter table users add column muted text[] not null default '{}';
-- Когда человек прочитал, что в компании ведётся учёт времени.
alter table users add column time_known_at timestamptz;

-- Изменения своих данных, которые ждут подтверждения. Новые значения лежат здесь, заявка несёт только их пересказ.
create table profile_changes (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  data jsonb not null, -- { поле: новое значение }
  before jsonb not null,
  request_id uuid references requests on delete cascade,
  applied_at timestamptz,
  created_at timestamptz not null default now()
);
create index profile_changes_user on profile_changes (user_id, created_at desc);
create unique index profile_changes_request on profile_changes (request_id);

-- Активность: одна запись на человека и день. Что именно делал человек, здесь нет и быть не должно.
create table work_days (
  user_id uuid not null references users on delete cascade,
  day date not null, -- по часам компании
  starts_at timestamptz not null, -- начало этих суток: от него отсчитываются минуты
  marks bit(1500) not null, -- единица: в эту минуту человек работал. В день перевода часов сутки длятся до 25 часов
  by_shift boolean not null default false, -- в этот день время отмечали кнопкой, поэтому в табель идут смены, а не активность
  primary key (user_id, day)
);

create table work_shifts (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  day date not null, -- день, когда смена началась
  started_at timestamptz not null,
  ended_at timestamptz check (ended_at >= started_at),
  breaks jsonb not null default '[]', -- [{ from, to }], у идущего перерыва to пустой
  rest int not null default 0 check (rest >= 0), -- законченные перерывы, минут
  forgotten boolean not null default false, -- человек забыл закончить, смену закрыла система
  created_at timestamptz not null default now()
);
create unique index work_shifts_open on work_shifts (user_id) where ended_at is null;
create index work_shifts_day on work_shifts (user_id, day);

-- Одобренное время: за него платят. Дальше оно меняется только через исправление.
create table work_approvals (
  user_id uuid not null references users on delete cascade,
  day date not null,
  minutes int not null check (minutes between 0 and 1500),
  by_id uuid references users,
  at timestamptz not null default now(),
  primary key (user_id, day)
);

create table work_fixes (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  day date not null,
  shift_id uuid references work_shifts on delete set null, -- пусто: смены в этот день не было или время считают по активности
  before jsonb not null, -- { minutes, from, to, rest }
  after jsonb not null,
  reason text not null,
  status text not null default 'waiting' check (status in ('waiting', 'approved', 'declined', 'cancelled')),
  author_id uuid references users,
  decided_by uuid references users,
  decided_at timestamptz,
  answer text,
  created_at timestamptz not null default now()
);
create unique index work_fixes_waiting on work_fixes (user_id, day) where status = 'waiting';
create index work_fixes_day on work_fixes (user_id, day, created_at);

-- Один ответ на вопрос «сколько отработано за день»: его берут табель, зарплата, статистика и отчёты.
create view work_sheet as
select d.user_id, d.day, w.starts_at, w.marks, coalesce(bit_count(w.marks), 0)::int as active, coalesce(w.by_shift, false) or s.n > 0 as by_shift,
  s.n::int as shifts, coalesce(s.open, false) as open, coalesce(s.forgotten, false) as forgotten,
  (case when s.n > 0 then coalesce(s.minutes, 0) when w.by_shift then 0 else coalesce(bit_count(w.marks), 0) end)::int as minutes,
  a.minutes as approved, a.by_id as approved_by, a.at as approved_at
from (select user_id, day from work_days union select user_id, day from work_shifts union select user_id, day from work_approvals) d
left join work_days w on w.user_id = d.user_id and w.day = d.day
left join work_approvals a on a.user_id = d.user_id and a.day = d.day
cross join lateral (
  select count(*) as n, bool_or(x.ended_at is null) as open, bool_or(x.forgotten) as forgotten, sum(greatest(0, floor(extract(epoch from x.ended_at - x.started_at) / 60)::int - x.rest)) as minutes
  from work_shifts x where x.user_id = d.user_id and x.day = d.day
) s;
