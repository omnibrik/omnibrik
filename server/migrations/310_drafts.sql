-- Незаконченное: черновик формы задачи или формы запуска. Содержимое видит только автор.
create table drafts (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  task_id uuid references tasks on delete cascade,
  process_id uuid references processes on delete cascade,
  row_id uuid references rows on delete cascade, -- строка, с которой запускают процесс
  data jsonb not null default '{}', -- значения так, как их набрали: проверит их отправка
  comment text not null default '',
  team_id uuid references teams on delete set null, -- команда, выбранная при запуске
  last_field text, -- поле, на котором остановились
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  dismissed_at timestamptz, -- убрали из «Продолжить»; новое продвижение вернёт задачу туда
  check ((task_id is null) <> (process_id is null)),
  unique nulls not distinct (user_id, task_id, process_id, row_id)
);
create index drafts_task on drafts (task_id, updated_at) where task_id is not null;

-- «Не получается»: исполнитель остановился и ждёт помощи.
alter table tasks add column blocked_at timestamptz;
alter table tasks add column blocked_note text;
alter table tasks add column blocked_pass boolean not null default false; -- просит передать задачу другому
create index tasks_blocked on tasks (blocked_at) where status = 'open' and blocked_at is not null;

-- Задачу закрывают и передают из разных мест: человек, голосование, отпуск, отмена заявки. Черновик и метка снимаются во всех.
create function task_moved() returns trigger language plpgsql as $$
begin
  if new.status <> 'open' then
    delete from drafts where task_id = new.id;
  end if;
  if new.status <> 'open' or new.assignee_id is distinct from old.assignee_id then
    new.blocked_at := null;
    new.blocked_note := null;
    new.blocked_pass := false;
  end if;
  return new;
end $$;
create trigger task_moved before update of status, assignee_id on tasks for each row execute function task_moved();
