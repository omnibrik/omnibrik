-- Мостов может быть несколько: у каждой сети свой, а таблицы из 1017_messengers.sql общие. Здесь то, чего не было у WhatsApp.
-- Свой аккаунт теперь сверяют по own, а phone остаётся для показа: его знает не каждая сеть.

alter table messenger_accounts
  add column own text not null default '', -- как мост зовёт наш аккаунт: у WhatsApp цифры телефона, у Телеграма внутренний номер. Пусто: ещё не входили
  add column nick text not null default '', -- @имя аккаунта без «@», если сеть его даёт
  add column name text not null default '', -- имя аккаунта в самом сервисе
  add column cold_until timestamptz, -- до этого времени первыми не пишем: сервис попросил не писать незнакомым
  add column quiet_until timestamptz; -- до этого времени не отправляем ничего: сервис попросил подождать
update messenger_accounts set own = phone;
drop index messenger_accounts_phone;
create index messenger_accounts_own on messenger_accounts (net, own) where own <> '';

alter table messenger_people
  add column nick text, -- @имя без «@»
  add column bot boolean not null default false,
  add column contact boolean not null default false, -- записан в телефоне компании. Остальных без чата стираем через несколько минут
  add column seen_at timestamptz not null default now(); -- когда мост назвал его впервые. infinity: имя и телефон уже стёрты, остался только признак бота
create index messenger_people_nick on messenger_people (lower(nick)) where nick is not null;
create index messenger_people_idle on messenger_people (seen_at) where not contact;

-- Звонки, о конце которых сервис ещё не сказал: их проверяют раз в минуту.
create index messenger_events_calls on messenger_events (created_at) where kind = 'call';
alter table messenger_events
  add column timer boolean not null default false, -- у сообщения был таймер: исчезнет само, и текст стирается и здесь
  add column unsure boolean not null default false; -- отправлено из CRM, а дошло ли, неизвестно: оно ещё может вернуться от моста как новое

alter table messenger_skip
  add column nick text not null default '', -- @имя без «@», строчными
  drop constraint messenger_skip_check,
  add constraint messenger_skip_check check (chat <> '' or phone <> '' or nick <> '');
create unique index messenger_skip_nick on messenger_skip (account_id, lower(nick)) where nick <> '';
