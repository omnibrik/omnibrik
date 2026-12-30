-- Роль, которую при приёме может выдать и тот, чьи права уже. Отметку ставит администратор.
alter table roles add column hireable boolean not null default false;
