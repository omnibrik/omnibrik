-- Что уже закрыто или стёрто по сроку из настройки поля. Самого значения здесь нет.
create table sight_done (
  request_id uuid not null references requests on delete cascade,
  field_id text not null,
  what text not null check (what in ('dots', 'erase')),
  at timestamptz not null default now(),
  primary key (request_id, field_id, what)
);

-- Поле закрыли в новой версии процесса. Названия прежних заявок и задач хранятся текстом, поэтому переписываются порциями; after_id: докуда дошли.
create table sight_titles (
  id bigint generated always as identity primary key,
  process_id uuid not null references processes on delete cascade,
  fields text[] not null,
  after_id uuid,
  created_at timestamptz not null default now()
);

create index requests_closed_by on requests (process_id, version, finished_at) where finished_at is not null;
