-- Когда в последний раз смотрели, не вышла ли новая версия модуля.
alter table plugins add column checked_at timestamptz;
