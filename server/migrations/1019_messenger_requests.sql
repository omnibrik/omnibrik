-- Третья сеть: вход именем и паролем, старая переписка, которую мост отдаёт сам, и «Запросы», откуда первое сообщение может не прийти. Таблица из 1017_messengers.sql.

alter table messenger_accounts
  add column take_from timestamptz, -- берём только написанное с этого времени: первый вход в этот аккаунт, следующие его не двигают. Пусто: ещё не входили, или сеть старого не присылает
  add column requests jsonb not null default '{}', -- какие отметки о «Запросах» уже сверены и что из них потерялось: Requests в server/src/modules/messengers/numbers.ts. Вести это может любой процесс
  add column pulled timestamptz[] not null default '{}', -- когда за последние сутки нажимали «Забрать переписку»: по ним считается предел. Кого искали, не пишем
  add column refused int not null default 0, -- сколько раз подряд сервис не дал войти. Удачный вход обнуляет
  add column rest_until timestamptz; -- до этого времени новый вход не начинаем: сервис принял бы его за взлом

-- Описание чата мост присылал вместе с именем и снимком собеседника. Нужны из него только номера и признак «Запроса», имя лежит в messenger_people.
update messenger_rooms r set state = (
  select jsonb_object_agg(x.key, case when x.key like 'm.bridge %' or x.key like 'uk.half-shot.bridge %'
    then jsonb_set(x.value, '{content}', jsonb_build_object('channel', coalesce((select jsonb_object_agg(c.key, c.value) from jsonb_each(x.value #> '{content,channel}') c where c.key in ('id', 'fi.mau.receiver', 'com.beeper.message_request')), '{}')))
    else x.value end)
  from jsonb_each(r.state) x
) where exists (select 1 from jsonb_each(r.state) x where (x.key like 'm.bridge %' or x.key like 'uk.half-shot.bridge %') and jsonb_typeof(x.value #> '{content,channel}') = 'object');
