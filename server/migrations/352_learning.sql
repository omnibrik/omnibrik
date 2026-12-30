-- Обучение: кто что прочитал и у кого свёрнуто. Сами инструкции лежат в описании процесса.
create table guide_state (
  user_id uuid not null references users on delete cascade,
  process_id uuid not null references processes on delete cascade,
  step_id text not null default '', -- '': общая инструкция процесса
  read_rev int, -- какую редакцию прочитал
  read_at timestamptz,
  folded boolean not null default false,
  primary key (user_id, process_id, step_id)
);
create index guide_state_process on guide_state (process_id);

create table guide_files (
  file_id uuid primary key references files on delete cascade,
  process_id uuid not null references processes on delete cascade
);
create index guide_files_process on guide_files (process_id);

-- null: как задано для ролей сотрудника.
alter table users add column guides boolean;
