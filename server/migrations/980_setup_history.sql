-- Откат настройки возвращает и значения: копию делает сама смена типа, кто бы её ни начал, человек или агент.
alter table agent_copies add column was jsonb; -- каким было поле: { type, currency, currencyField }

-- Действия программ, которые меняют устройство системы, видны в истории настройки и откатываются.
alter table config_history drop constraint config_history_source_check;
alter table config_history add constraint config_history_source_check check (source in ('hand', 'file', 'template', 'agent', 'undo', 'copy', 'api'));
