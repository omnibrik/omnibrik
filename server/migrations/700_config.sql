-- Единая настройка: постоянные ключи объектов, история изменений, шаблоны.

-- Ключ, под которым объект живёт в документе настройки. Переименование объекта его не меняет.
create table config_keys (
  scope text not null, -- раздел документа: roles, bases; для вложенного: bases/<id>/fields
  key text not null,
  object_id text not null,
  primary key (scope, key),
  unique (scope, object_id)
);

-- before и after хранятся как json, а не jsonb: порядок объектов в документе важен.
create table config_history (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  started_at timestamptz not null default now(), -- начало серии правок руками
  user_id uuid references users,
  source text not null check (source in ('hand', 'file', 'template', 'agent', 'undo')),
  label text not null default '',
  changes json not null,
  before json not null, -- только затронутые объекты: { раздел: { ключ: объект } }
  after json not null,
  undo_of bigint references config_history,
  undone_by bigint references config_history,
  format int not null -- версия формата документа, в которой записаны before и after
);

create table config_templates (
  id uuid primary key default uuidv7(),
  name text not null,
  about text not null default '',
  doc json not null,
  created_by uuid references users,
  created_at timestamptz not null default now()
);
create unique index config_templates_name on config_templates (lower(name));
