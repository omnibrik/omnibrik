-- Движок процессов.

-- Комментарий, с которым заявку вернули на этот шаг.
alter table tasks add column returned_with text;
alter table tasks add column late_mode text not null default 'lead' check (late_mode in ('remind', 'lead', 'return'));
-- Роли, которым открыт ход хотя бы одного пройденного шага.
alter table requests add column watch_roles uuid[] not null default '{}';
create index requests_watch on requests using gin (watch_roles);
create index requests_open on requests (process_id) where status in ('active', 'error');

-- Каких строк и чего ждут заявки.
create index timers_row on timers ((payload ->> 'rowId')) where done_at is null and kind = 'change';
create index timers_base on timers ((payload ->> 'baseId')) where done_at is null and kind = 'rows';
create index timers_step on timers (request_id, step_id, visit) where done_at is null;
create unique index timers_schedule on timers (process_id) where done_at is null and kind = 'schedule';

-- Сколько строк сотрудник получил сегодня на этом шаге.
create index issued_day on issued_rows (process_id, step_id, user_id, issued_at);

-- Файлы, загруженные по ссылке без входа: прикрепить их можно только по той же ссылке.
create table link_files (
  file_id uuid primary key references files on delete cascade,
  token text not null
);
create index link_files_token on link_files (token);
