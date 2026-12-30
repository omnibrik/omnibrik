-- Запись на время: какое время у кого занято. Одна запись это одно занятое время, даже если о нём знают и заявка, и строка базы.
create table slot_bookings (
  id uuid primary key default uuidv7(),
  spot text not null, -- user:<id>, row:<id> или field:<id>: человек, строка базы или общая очередь поля
  starts_at timestamptz not null,
  ends_at timestamptz not null, -- вместе с перерывом
  minutes int not null, -- сама запись, без перерыва
  request_id uuid references requests on delete set null,
  request_field text,
  row_id uuid references rows on delete cascade,
  row_field text,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check ((request_id is null) or request_field is not null),
  check ((row_id is null) = (row_field is null))
);
-- Пересечения проверяет код под замком на место. Этот указатель это последняя защита от двух записей на одно время.
create unique index slot_bookings_once on slot_bookings (spot, starts_at);
create index slot_bookings_ends on slot_bookings (spot, ends_at);
create unique index slot_bookings_request on slot_bookings (request_id, request_field) where request_id is not null;
create unique index slot_bookings_row on slot_bookings (row_id, row_field) where row_id is not null;
