-- Вид уведомления: shared/src/notices.ts.
alter table notifications add column kind text not null default 'system';

-- Кто отвечает за процесс: видит все его заявки и получает предупреждения. null: тот, кто его создал.
alter table processes add column owner_ids uuid[];
