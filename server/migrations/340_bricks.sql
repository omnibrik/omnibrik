-- «Для каждой строки»: один проход по списку строк. Список составляется один раз, когда заявка пришла на шаг.
create table each_passes (
  id bigint generated always as identity primary key,
  request_id uuid not null references requests on delete cascade,
  step_id text not null,
  visit int not null,
  base_id uuid not null references bases on delete cascade,
  status text not null default 'run' check (status in ('run', 'held', 'done', 'cancelled')), -- held: строки готовы, но итоги не сложились и заявка ждёт повтора
  stopped_by uuid references users, -- кто нажал «Остановить»
  total int not null,
  done int not null default 0, -- итоги; пока проход идёт, их считают по each_rows
  failed int not null default 0,
  skipped int not null default 0,
  touched_at timestamptz not null default clock_timestamp(), -- проходы разных заявок обрабатываются по очереди
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (request_id, step_id, visit)
);
create index each_passes_run on each_passes (touched_at) where status = 'run';

-- Строка прохода это маленькая заявка внутри большой: своё место на схеме и свои значения. После прохода остаются только строки с ошибкой.
create table each_rows (
  id bigint generated always as identity primary key,
  pass_id bigint not null references each_passes on delete cascade,
  n int not null,
  row_id uuid not null, -- без внешнего ключа: строку могут удалить, пока до неё не дошла очередь
  status text not null default 'wait' check (status in ('wait', 'busy', 'child', 'done', 'failed', 'skipped')),
  error text,
  sum numeric,
  currency text,
  data jsonb not null default '{}', -- только то, чем значения строки отличаются от значений заявки
  steps jsonb not null default '{}',
  state jsonb,
  message_id uuid, -- сообщение клиенту, судьбы которого ждёт строка
  unique (pass_id, row_id)
);
create index each_rows_next on each_rows (pass_id, status, n);

-- Без внешних ключей: обработанные строки удаляются тысячами, а искать по этим полям после прохода уже нечего.
alter table timers add column item_id bigint; -- строка прохода, которой принадлежит ожидание
alter table requests add column parent_item bigint; -- строка прохода, для которой запущена заявка

-- «Ждать ответа сервиса»: адрес создаётся до самого шага, чтобы его успели отправить сервису. Новый заход на шаг получает новый адрес.
create table answer_links (
  token text primary key,
  request_id uuid not null references requests on delete cascade,
  step_id text not null,
  visit int not null,
  created_at timestamptz not null default now(),
  used_at timestamptz, -- подходящий ответ принят или срок вышел: следующие ничего не меняют
  taken boolean not null default false, -- принят именно ответ, а не вышел срок
  refused_at timestamptz, -- о неверной подписи и об опоздавшем ответе пишем в историю один раз, а не на каждую попытку
  late_at timestamptz,
  unique (request_id, step_id, visit)
);
-- Ответы, которые пришли раньше, чем заявка дошла до шага. После шага удаляются.
create table answers (
  id bigint generated always as identity primary key,
  token text not null references answer_links on delete cascade,
  hash bytea not null,
  body jsonb not null,
  at timestamptz not null default now(),
  unique (token, hash)
);

-- Старт по дате из строки: до какого момента даты процесса уже проверены и по каким он сработал.
create table date_checks (
  process_id uuid primary key references processes on delete cascade,
  until timestamptz not null default now()
);
create table date_runs (
  process_id uuid not null references processes on delete cascade,
  row_id uuid not null references rows on delete cascade,
  moment text not null, -- значение даты, а для ежегодных ещё и год: перенесённая дата даёт новую запись
  at timestamptz not null default now(),
  primary key (process_id, row_id, moment)
);
create index date_runs_row on date_runs (row_id);
