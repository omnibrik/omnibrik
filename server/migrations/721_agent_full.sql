-- Полный доступ ИИ-агента. Сами разрешения лежат в api_keys.rights -> full.

-- Когда подключение последний раз читало письмо, переписку или форму клиента: после чужого текста необратимое снова ждёт человека.
alter table api_keys add column foreign_at timestamptz;

-- Значения поля до смены его типа: откат настройки вернёт тип, а пропавшие значения возьмёт отсюда.
create table agent_copies (
  id uuid primary key default uuidv7(),
  history_id bigint references config_history on delete cascade, -- какое изменение это вернёт
  base_id uuid not null references bases on delete cascade,
  field_id text not null,
  data jsonb not null, -- { id строки: значение }
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index agent_copies_history on agent_copies (history_id);
create index agent_copies_age on agent_copies (created_at);
