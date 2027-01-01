-- Instagram: ключ бывает двух видов, и каждый живёт на своём сервере Meta. Вид CRM узнаёт сама при проверке.
alter table meta_accounts
  add column login text check (login in ('instagram', 'unified')),
  add column renewed_at timestamptz; -- когда CRM последний раз продлила ключ
