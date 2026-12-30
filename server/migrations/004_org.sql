-- Отдел это команда, в которую входят другие команды. Вложенность любая, круг запрещает модуль access.
alter table teams add column parent_id uuid references teams on delete set null, add check (parent_id is distinct from id);
create index teams_parent on teams (parent_id);
