-- Когда процесс в последний раз отдал сотруднику строку этой базы: по этому времени строки раздаются по очереди.
-- Отметка лежит отдельно от строк: строку потом передают дальше, и след о выдаче пропал бы вместе с ней.
create table row_turns (
  base_id uuid not null references bases on delete cascade,
  user_id uuid not null references users on delete cascade,
  at timestamptz not null,
  primary key (base_id, user_id)
);
-- Кому достались строки баз, пока «Для каждой строки» обрабатывал эту: [{ base, owner, id }]. Сотрудник узнаёт обо всех сразу, когда проход закончится.
alter table each_rows add column given jsonb;
