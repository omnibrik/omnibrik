-- ИИ внутри CRM работает, только если его включили.
alter table ai_settings add column enabled boolean not null default false;
