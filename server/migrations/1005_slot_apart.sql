-- Последняя защита от двух записей на одно место. Прежний указатель ловит только одинаковое начало, а длина у записей теперь разная.
-- Пересечения по-прежнему проверяет код под замком на место, а база не примет их и тогда, когда код ошибся. firm: записано новой версией. Прежние записи
-- под проверку не попадают: если среди них уже есть накладка, обновление из-за неё не остановится.
alter table slot_bookings add column firm boolean not null default false;
-- Место превращается в число, и у каждого места свой отрезок на общей числовой прямой. Так не нужны расширения, которых в базе может не быть.
alter table slot_bookings add constraint slot_bookings_apart exclude using gist (numrange(
  hashtextextended(spot, 1005)::numeric * 1000000000000 + extract(epoch from starts_at - timestamptz '2000-01-01 00:00:00+00'),
  hashtextextended(spot, 1005)::numeric * 1000000000000 + extract(epoch from ends_at - timestamptz '2000-01-01 00:00:00+00')) with &&) where (firm);
