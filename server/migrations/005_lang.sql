-- Язык сотрудника (пусто: язык компании) и уведомления, которые читают на разных языках.
alter table users add column lang text;
alter table notifications add column phrase jsonb;
