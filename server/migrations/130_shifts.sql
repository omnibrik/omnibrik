-- График смен. Время хранится по часам компании, без привязки к моменту: сменили часовой пояс, а «с 9 до 18» осталось «с 9 до 18».

create table shift_kinds (
  id uuid primary key default uuidv7(),
  name text not null,
  color text not null default 'blue',
  from_at time not null,
  to_at time not null, -- не позже начала: смена кончается на следующий день
  rest int not null default 0 check (rest between 0 and 720), -- перерыв, минут
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index shift_kinds_name on shift_kinds (lower(name)) where archived_at is null;

-- Сколько людей нужно по ролям и часам.
create table shift_needs (
  id uuid primary key default uuidv7(),
  name text not null,
  team_id uuid references teams, -- пусто: считаются люди всех команд
  role_id uuid not null references roles on delete cascade,
  days int[] not null, -- 1 понедельник … 7 воскресенье
  from_at time not null,
  to_at time not null,
  people int not null check (people between 1 and 1000),
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

-- Опубликованный график: по нему люди работают, на него смотрят движок, табель и календарь.
create table shifts (
  id uuid primary key default uuidv7(),
  user_id uuid references users on delete cascade, -- пусто: свободная смена
  team_id uuid references teams, -- чья смена. У свободной без команды её может взять любой
  role_id uuid references roles on delete set null, -- в какой роли работают; у свободной ещё и кто может её взять
  kind_id uuid references shift_kinds on delete set null,
  day date not null, -- день, когда смена начинается
  from_at time not null,
  to_at time not null,
  rest int not null default 0 check (rest between 0 and 720),
  note text not null default '',
  rev int not null default 1, -- растёт с каждой правкой: обмен, о котором договорились раньше, к новой смене не относится
  changed_by uuid references users,
  changed_at timestamptz not null default now()
);
create index shifts_day on shifts (day);
create index shifts_user on shifts (user_id, day);

-- Черновик: чем график станет после публикации. id тот же, что у смены; если её в графике нет, это новая.
create table shift_drafts (
  id uuid primary key,
  gone boolean not null default false, -- смену убирают
  user_id uuid references users on delete cascade,
  team_id uuid references teams,
  role_id uuid references roles on delete set null,
  kind_id uuid references shift_kinds on delete set null,
  day date not null,
  from_at time not null,
  to_at time not null,
  rest int not null default 0 check (rest between 0 and 720),
  note text not null default '',
  author_id uuid references users,
  changed_at timestamptz not null default now()
);
create index shift_drafts_day on shift_drafts (day);

-- Правки черновика, чтобы вернуть любую из последних. Опубликованное так не возвращается.
create table shift_edits (
  id uuid primary key default uuidv7(),
  author_id uuid references users on delete cascade,
  before jsonb not null, -- { id смены: черновик или null }
  after jsonb not null,
  undone_at timestamptz,
  created_at timestamptz not null default now()
);
create index shift_edits_old on shift_edits (created_at);

-- «Поменяться», «Отдать смену» и просьба взять свободную. До решения график не меняется.
create table shift_asks (
  id uuid primary key default uuidv7(),
  kind text not null check (kind in ('swap', 'give', 'take')), -- take: свободную смену просит себе user_id
  shift_id uuid not null references shifts on delete cascade,
  rev int not null,
  user_id uuid not null references users on delete cascade,
  to_user_id uuid references users on delete cascade, -- пусто: отдаёт любому, кто согласится
  to_shift_id uuid references shifts on delete cascade,
  to_rev int,
  note text not null default '',
  status text not null default 'peer' check (status in ('peer', 'lead', 'done', 'declined', 'cancelled')), -- peer: ждёт коллегу, lead: ждёт руководителя
  decided_by uuid references users,
  decided_at timestamptz,
  answer text,
  created_at timestamptz not null default now(),
  check ((kind = 'swap') = (to_shift_id is not null))
);
-- Свою смену отдают одной просьбой за раз, а свободную могут просить несколько человек.
create unique index shift_asks_open on shift_asks (shift_id, user_id) where status in ('peer', 'lead');
create index shift_asks_user on shift_asks (user_id, created_at desc);

-- «Не могу в этот день».
create table shift_wishes (
  user_id uuid not null references users on delete cascade,
  day date not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  primary key (user_id, day)
);

-- Смену отменили, пока она шла: до until человек не на смене, даже если забыл нажать «Закончить».
create table shift_cuts (
  user_id uuid not null references users on delete cascade,
  at timestamptz not null default now(),
  until timestamptz not null
);
create index shift_cuts_user on shift_cuts (user_id, until);
