-- База знаний.
create table kb_sections (
  id uuid primary key default uuidv7(),
  parent_id uuid references kb_sections,
  name text not null,
  position int not null default 0,
  readers jsonb, -- { everyone, roles, teams }. Пусто: как у раздела выше, а наверху всем
  writers jsonb not null default '{"everyone": false, "roles": [], "teams": []}',
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  check (parent_id is distinct from id)
);
create index kb_sections_parent on kb_sections (parent_id);

create table kb_articles (
  id uuid primary key default uuidv7(),
  section_id uuid not null references kb_sections,
  position int not null default 0,
  title text not null default '', -- что видят читатели. До первой публикации пусто
  text text not null default '',
  plain text not null default '', -- то же без разметки: по нему ищут
  version int,
  published_at timestamptz,
  draft_title text not null,
  draft_text text not null default '',
  draft_rev int not null default 1, -- растёт с каждым сохранением: по нему второй редактор узнаёт о первом
  draft_by uuid references users,
  draft_at timestamptz not null default now(),
  owner_id uuid references users,
  review_months int check (review_months between 1 and 36),
  review_on date,
  review_told date, -- о какой дате уже напомнили
  must_version int, -- какую редакцию обязаны прочитать
  archived_at timestamptz,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  -- Настройка russian разбирает и русские, и английские слова.
  search tsvector generated always as (
    setweight(to_tsvector('russian', replace(lower(title collate "und-x-icu"), 'ё', 'е')), 'A') || setweight(to_tsvector('russian', replace(lower(plain collate "und-x-icu"), 'ё', 'е')), 'B')
  ) stored
);
create index kb_articles_section on kb_articles (section_id);
create index kb_articles_search on kb_articles using gin (search);
create index kb_articles_review on kb_articles (review_on) where review_on is not null and archived_at is null;

-- no пустой у черновика, поверх которого сознательно записали другой: ничья правка не пропадает.
create table kb_versions (
  id uuid primary key default uuidv7(),
  article_id uuid not null references kb_articles on delete cascade,
  no int,
  title text not null,
  text text not null,
  author_id uuid references users,
  at timestamptz not null default now(),
  unique (article_id, no)
);
create index kb_versions_article on kb_versions (article_id, at desc);

-- Кто обязан прочитать: роль, человек или, если оба пустые, все.
create table kb_musts (
  id uuid primary key default uuidv7(),
  article_id uuid not null references kb_articles on delete cascade,
  role_id uuid references roles on delete cascade,
  user_id uuid references users on delete cascade,
  days int not null check (days between 1 and 365),
  check (num_nonnulls(role_id, user_id) <= 1),
  constraint kb_musts_one unique nulls not distinct (article_id, role_id, user_id)
);
-- Срок у каждого свой: он считается с дня, когда статья досталась человеку.
create table kb_duties (
  article_id uuid not null references kb_articles on delete cascade,
  user_id uuid not null references users on delete cascade,
  since timestamptz not null default now(),
  due_on date not null,
  late_told boolean not null default false,
  primary key (article_id, user_id)
);
create index kb_duties_user on kb_duties (user_id);
create table kb_reads (
  article_id uuid not null references kb_articles on delete cascade,
  user_id uuid not null references users on delete cascade,
  version int not null,
  at timestamptz not null default now(),
  primary key (article_id, user_id)
);

-- Картинки, видео и вложения статей и объявлений.
create table page_files (
  file_id uuid primary key references files on delete cascade,
  article_id uuid references kb_articles on delete cascade,
  news_id uuid references news on delete cascade,
  check (num_nonnulls(article_id, news_id) = 1)
);
create index page_files_article on page_files (article_id) where article_id is not null;
create index page_files_news on page_files (news_id) where news_id is not null;
