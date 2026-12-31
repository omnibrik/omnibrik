-- Примеры строк, которые пришли вместе с шаблоном: откат установки уберёт те, которых с тех пор не касались.
alter table config_history
  add column examples uuid[] not null default '{}', -- строки, которые добавила эта запись
  add column examples_gone uuid[] not null default '{}'; -- строки, которые убрал откат: их вернёт откат отката
