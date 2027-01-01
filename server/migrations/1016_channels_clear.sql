-- Понятные причины и ничего не теряется: что осталось после первого просмотра экранов «Каналы», «Входящие» и журнала чужих сообщений.

-- Причина, по которой сообщение, действие или подключение не работает, фразой с подстановками: каждый читает её на своём языке. Текст в error остаётся для процессов и программ.
alter table client_messages add column why jsonb;
alter table client_acts add column why jsonb;
alter table channel_accounts add column why jsonb;

-- Сколько клиент ждал до этого ответа. Ответ не ушёл: диалог снова ждёт с того же времени.
alter table client_messages add column waited_since timestamptz;

-- К какому месту мастера относится причина: id поля или шага. По нему окно само открывается на нужном шаге.
alter table channel_accounts add column error_at text;

-- Заявка началась, но часть значений сообщения в неё не попала.
alter table hook_log add column partly boolean not null default false;

-- Примеры значений и кнопки шаблона: их показывает форма, в которой шаблон заполняют.
alter table whatsapp_templates add column examples jsonb not null default '[]';
alter table whatsapp_templates add column buttons jsonb not null default '[]';
