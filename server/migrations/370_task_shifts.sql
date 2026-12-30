-- Задачи для тех, кто сейчас на смене, и сроки по часам смены. Номер больше 300: таблицу задач дополняет движок.

-- duty: задачу видят и держат только те, кто на смене; wait: на смене никого нет, ждём ближайшую. Пусто: смена ни при чём.
alter table tasks add column shift text check (shift in ('duty', 'wait'));
-- Срок по часам смены: сколько рабочих минут осталось, считая от shift_from.
alter table tasks add column shift_left int;
alter table tasks add column shift_from timestamptz;
create index tasks_shift on tasks (id) where status = 'open' and shift is not null;
create index tasks_shift_due on tasks (id) where status = 'open' and shift_left is not null;
create index timers_shift on timers ((payload ->> 'key')) where done_at is null and kind = 'shift';

-- Личный календарь в телефоне: показывать ли в нём свои смены. У ссылок, выданных раньше, ничего не меняется.
alter table calendar_links add column shifts boolean not null default false;
