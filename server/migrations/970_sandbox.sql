-- Пробная копия. Первые две таблицы заполняются только внутри неё, в рабочей системе они пустые.

-- Что копия отправила бы наружу.
create table outside_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null,
  target text not null default '', -- куда: адрес сервиса, телефон, почта
  title text not null default '',
  body text not null default '',
  request_id uuid references requests on delete cascade,
  timer_id bigint, -- дело, которое ждёт ответа
  place text not null, -- по нему узнаются такие же запросы
  ask jsonb not null default '[]', -- чего ждут в ответ: [{ id, name, example }]
  state text not null default 'shown' check (state in ('shown', 'example', 'waiting', 'answered')),
  answer jsonb,
  error text,
  contact_id uuid -- кому написали: за этого клиента можно ответить
);
create index outside_log_timer on outside_log (timer_id) where timer_id is not null;

-- Ответы, которые действуют и для следующих таких же запросов.
create table outside_answers (
  place text primary key,
  answer jsonb not null,
  error text,
  at timestamptz not null default now()
);

-- Сама копия. Эта запись лежит только в рабочей системе, и она всегда одна.
create table sandbox_copy (
  one boolean primary key default true check (one),
  status text not null check (status in ('making', 'ready', 'broken')),
  db text not null, -- имя базы копии
  stage text not null default '',
  error text,
  options jsonb not null,
  notes jsonb not null default '[]',
  live_doc json, -- настройка рабочей системы, когда копию создали
  copy_doc json, -- настройка копии сразу после создания: от неё считается, что в копии поменяли
  made_at timestamptz not null default now(),
  made_by uuid references users
);

-- Внедрение из копии видно в истории настройки отдельным источником.
alter table config_history drop constraint config_history_source_check;
alter table config_history add constraint config_history_source_check check (source in ('hand', 'file', 'template', 'agent', 'undo', 'copy'));
