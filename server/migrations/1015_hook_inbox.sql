-- Сообщения других сервисов для старта «Из другого сервиса»: пробное, журнал и номера для защиты от повторов. server/src/modules/engine/hook/.

-- Одно пробное сообщение процесса: его поймали или вставили, чтобы показать человеку, что присылает сервис.
create table hook_samples (
  process_id uuid primary key references processes on delete cascade,
  waits_until timestamptz, -- до какого времени ждём сообщение. Пусто: не ждём
  by_id uuid references users on delete set null, -- кто ждёт или вставил
  body bytea, -- сообщение, запечатано: в нём бывают чужие телефоны. Пусто: ещё не пришло
  at timestamptz,
  own boolean not null default false, -- прислал сам этот человек: вставил пример или процесс ещё не принимал настоящих сообщений
  signed text check (signed in ('ok', 'wrong')), -- сошлась ли подпись. Пусто: проверки нет
  probe jsonb -- сервис проверил адрес запросом GET: имена значений, без самих значений
);

create table hook_log (
  id bigint generated always as identity primary key,
  process_id uuid not null references processes on delete cascade,
  at timestamptz not null default now(),
  state text not null check (state in ('taken', 'skipped', 'repeat', 'failed', 'refused')),
  why jsonb, -- фраза без значений: её читает и тот, кому сами сообщения закрыты
  detail jsonb, -- причина подробнее, со значением из сообщения
  request_ids uuid[] not null default '{}',
  version int, -- по какой версии процесса разбирали: по ней решается, что закрыто
  digest bytea, -- отпечаток тела: повторная попытка сервиса прислать то же сообщение не плодит записи
  times int not null default 1, -- сколько раз пришло
  size int not null default 0,
  body bytea -- запечатано. Пусто: не хранится (отправитель не проверен, слишком большое или стёрто по сроку)
);
create index hook_log_process on hook_log (process_id, id desc);
create index hook_log_same on hook_log (process_id, digest) where state in ('failed', 'refused');
create index hook_log_requests on hook_log using gin (request_ids);
create index hook_log_at on hook_log (at);

-- Номера, по которым узнаётся повтор. Сам номер не хранится, только отпечаток. Живут, пока жив процесс.
create table hook_keys (
  process_id uuid not null references processes on delete cascade,
  key bytea not null,
  request_id uuid references requests on delete set null,
  at timestamptz not null default now(),
  primary key (process_id, key)
);
create index hook_keys_request on hook_keys (request_id);
