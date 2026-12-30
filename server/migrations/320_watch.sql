-- «Присмотр»: где стоят заявки, что застряло и какие шаги идут хуже обычного.

-- Сколько заявка простояла на каждом шаге. Пишет движок при переходе (modules/watch/follow.ts), поэтому проверке не нужно читать сами заявки.
create table request_stays (
  id bigint generated always as identity primary key,
  -- Копия requests.process_id. Внешнего ключа нет намеренно: он держал бы замок на процессе при каждом шаге каждой заявки.
  process_id uuid not null,
  request_id uuid not null references requests on delete cascade,
  token int not null, -- место в заявке, номера выдаёт движок. 0: заявка целиком, от запуска до конца
  step_id text, -- пусто у заявки целиком
  visit int not null default 0,
  wait text, -- чего ждёт
  came_at timestamptz not null,
  from_at timestamptz not null, -- с какого момента считать, что стоит слишком долго. У ожидания со сроком это сам срок
  left_at timestamptz,
  returned boolean not null default false, -- отсюда заявку вернули назад
  failed boolean not null default false, -- здесь она останавливалась ошибкой
  late boolean not null default false,
  slow_at timestamptz, -- когда заметили, что стоит дольше обычного
  unique (request_id, token)
);
create index request_stays_here on request_stays (process_id, step_id, from_at) where left_at is null and slow_at is null;
create index request_stays_bad on request_stays (process_id, step_id) where left_at is null and (failed or late);
create index request_stays_past on request_stays (process_id, step_id, left_at) where left_at is not null;
create index request_stays_old on request_stays (left_at) where left_at is not null;

create table watch_cases (
  id uuid primary key default uuidv7(),
  process_id uuid not null references processes on delete cascade,
  request_id uuid references requests on delete cascade, -- пусто: дело не в заявке, а в самом шаге процесса
  token int, -- место в заявке
  step_id text not null,
  kind text not null check (kind in ('error', 'blocked', 'returns', 'late', 'slow', 'step_returns', 'step_errors', 'step_late')),
  data jsonb not null default '{}',
  opened_at timestamptz not null default now(),
  told_at timestamptz, -- пусто: о случае ещё не сообщили
  closed_at timestamptz
);
-- Один случай на одно и то же, сколько бы проверок ни шло одновременно.
create unique index watch_cases_one on watch_cases (process_id, request_id, token, step_id, kind) nulls not distinct where closed_at is null;
create index watch_cases_request on watch_cases (request_id, token);
create index watch_cases_untold on watch_cases (process_id) where told_at is null and closed_at is null;

-- Как шаг идёт обычно.
create table watch_steps (
  process_id uuid not null references processes on delete cascade,
  step_id text not null,
  usual int, -- рабочих минут. Пусто: заявок прошло слишком мало
  counted_at timestamptz not null default now(),
  primary key (process_id, step_id)
);
-- Когда ответственным писали последний раз.
create table watch_told (
  process_id uuid primary key references processes on delete cascade,
  told_at timestamptz,
  digest_on date
);

-- Когда тревожить и как сообщать: { hours, returns, tell }. Пусто: как у всех, см. shared/src/watch.ts.
alter table processes add column watch jsonb;
alter table tasks add column reminded_at timestamptz;
create index tasks_open_due on tasks (due_at) where status = 'open' and due_at is not null;

-- Заявки, которые уже идут, и время шагов за последние два месяца.
insert into request_stays (process_id, request_id, token, step_id, visit, wait, came_at, from_at, failed)
select r.process_id, r.id, (t ->> 'id')::int, t ->> 'step', coalesce((t ->> 'visit')::int, 0), t ->> 'wait', (t ->> 'since')::timestamptz,
  case when t ->> 'wait' = 'child' then 'infinity' else coalesce((select max(x.fire_at) from timers x where x.request_id = r.id and x.step_id = t ->> 'step' and x.visit = (t ->> 'visit')::int and x.done_at is null and x.kind = t ->> 'wait'
    and x.kind in ('time', 'change', 'reply', 'answer', 'consent') and (x.kind = 'change' or isfinite(x.fire_at))), (t ->> 'since')::timestamptz) end,
  t ->> 'wait' = 'error'
from requests r cross join lateral jsonb_array_elements(case when jsonb_typeof(r.state -> 'tokens') = 'array' then r.state -> 'tokens' else '[]' end) t
where r.status in ('active', 'error') and t ->> 'wait' is not null
on conflict do nothing;

insert into request_stays (process_id, request_id, token, step_id, visit, wait, came_at, from_at, left_at, returned, late)
select r.process_id, t.request_id, -row_number() over (partition by t.request_id order by min(t.created_at), t.step_id, t.visit), t.step_id, t.visit, 'task', min(t.created_at), min(t.created_at), max(t.done_at),
  bool_or(t.status = 'rejected') and r.status in ('active', 'error', 'done'), bool_or(coalesce(t.done_at > t.due_at, false))
from tasks t join requests r on r.id = t.request_id where t.done_at > now() - interval '60 days' and t.status in ('done', 'rejected')
  and not exists (select 1 from tasks x where x.request_id = t.request_id and x.step_id = t.step_id and x.visit = t.visit and x.status = 'open')
group by r.process_id, r.status, t.request_id, t.step_id, t.visit;

insert into request_stays (process_id, request_id, token, came_at, from_at, left_at)
select process_id, id, 0, created_at, created_at, finished_at from requests where status in ('done', 'failed') and finished_at > now() - interval '60 days'
on conflict do nothing;
