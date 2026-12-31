-- Запись длится столько, сколько указано у выбранных услуг. Поправили минуты у услуги: её будущие записи находят по этим полям и считают заново.
alter table slot_bookings
  add column service_rows uuid[], -- выбранные услуги: от них зависит, сколько длится запись или кто принимает
  add column service_field text, -- поле базы услуг, в котором стоят минуты. null: минуты не из услуги
  add column usual int; -- сколько минут занимает услуга без своего числа
create index slot_bookings_service on slot_bookings using gin (service_rows) where service_rows is not null;
-- Бронь по дням: первый занятый день и первый свободный после неё. Сменили часовой пояс компании: начало и конец считаются от этих дней заново.
alter table slot_bookings add column from_day date, add column free_day date, add check ((from_day is null) = (free_day is null));
