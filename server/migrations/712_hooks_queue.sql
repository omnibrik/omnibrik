-- Очередь каждого получателя читается отдельно: завал у одного не замедляет остальных.
drop index webhook_deliveries_todo;
create index webhook_deliveries_todo on webhook_deliveries (hook_id, next_at) where state in ('waiting', 'sending');
