-- По начислению находят комиссию: чужому вместо ставки показывают название правила.
create index commissions_accrual on commissions (accrual_id) where accrual_id is not null;
