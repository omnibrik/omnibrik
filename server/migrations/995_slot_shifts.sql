-- Запись по графику смен: запись держится на том, что кто-то в это время на смене.
alter table slot_bookings add column shift boolean not null default false;
-- Смену отменили, а записаться стало не к кому: запись осталась, ответственному сообщили.
alter table slot_bookings add column lost_at timestamptz;
create index slot_bookings_shift on slot_bookings (starts_at) where shift;
