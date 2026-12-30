-- Роли можно открыть финансы только выбранных своих компаний: rights = {"only": [id, …]}, нет записи: открыты все.
alter table grants drop constraint grants_object_check;
alter table grants add constraint grants_object_check check (object in ('cap', 'base', 'kind', 'process', 'section', 'report', 'calculator', 'inbox', 'companies'));
