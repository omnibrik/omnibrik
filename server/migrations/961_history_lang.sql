-- На каком языке записаны изменения настройки. Читающему на другом языке их описывают заново по before и after.
alter table config_history add column lang text not null default 'ru';
