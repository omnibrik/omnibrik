-- Как платят последний месяц при увольнении. Решение запоминается на каждое увольнение:
-- если настройку потом сменят, человеку не заплатят дважды и не забудут.
create table dismissals (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  request_id uuid not null references requests on delete cascade,
  last_day date not null,
  separate boolean not null, -- true: платит процесс, в ведомость последний месяц не входит
  created_at timestamptz not null default now()
);
create index dismissals_user on dismissals (user_id, created_at desc);
create unique index dismissals_request on dismissals (request_id, user_id);
alter table accruals add column dismissal_id uuid references dismissals on delete set null; -- начисление вошло в отдельный расчёт
