-- История заявки и её итог читают люди с разными языками. Рядом с готовым текстом лежит фраза с подстановками:
-- её переводят, когда показывают. Пусто у записей, сделанных раньше, и у того, что написал человек.
alter table request_log add column phrase jsonb;
alter table requests add column result_phrase jsonb;
