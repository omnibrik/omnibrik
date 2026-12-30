-- Что роль даёт руководителю команды: видеть ставки, оклады, время своих людей, назначать им премии. Отметки лежат рядом с остальными правами роли.
alter table grants drop constraint grants_object_check;
alter table grants add constraint grants_object_check check (object in ('cap', 'base', 'kind', 'process', 'section', 'report', 'calculator', 'inbox', 'companies', 'lead'));
