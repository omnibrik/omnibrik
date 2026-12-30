-- Уборка старого, состояние сервера и частая чистка таблиц, которые всё время меняются.

-- Выполненное, которое пора убрать, находится без перебора всей таблицы.
create index outbox_done on outbox (done_at) where done_at is not null;
create index timers_done on timers (done_at) where done_at is not null;
create index row_history_when on row_history using brin (at);

-- О каких неполадках администраторам уже сказали: повторяем не чаще раза в сутки.
create table server_problems (
  kind text primary key,
  since timestamptz not null default now(),
  told_at timestamptz not null default now()
);

-- Старые версии строк база убирает, когда их наберётся пятая часть таблицы. Для больших таблиц это слишком поздно, а очереди за это время вырастают в разы.
alter table rows set (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);
alter table requests set (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);
alter table tasks set (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);
alter table issued_rows set (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);
alter table outbox set (autovacuum_vacuum_scale_factor = 0.01, autovacuum_vacuum_threshold = 1000);
alter table timers set (autovacuum_vacuum_scale_factor = 0.02, autovacuum_vacuum_threshold = 1000);
alter table notifications set (autovacuum_vacuum_scale_factor = 0.05);

-- Эти указатели появились в 951_growth.sql позже остальных: где её уже выполнили, их нет.
create index if not exists issued_key on issued_rows (scope_key, status) include (row_id, issued_at);
create index if not exists issued_active on issued_rows (row_id) where status = 'active';
