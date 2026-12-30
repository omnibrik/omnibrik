-- Временный пароль, который показывают один раз тому, кто запустил заявку на приём. Лежит зашифрованным.
create table password_slips (
  id uuid primary key default uuidv7(),
  user_id uuid not null references users on delete cascade,
  viewer_id uuid not null references users on delete cascade,
  sealed bytea not null,
  expires_at timestamptz not null default now() + interval '7 days'
);
create index password_slips_user on password_slips (user_id);

create index audit_user on audit_log (user_id, id desc);
create index audit_action on audit_log (action, id desc);
