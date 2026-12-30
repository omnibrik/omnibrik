-- Удалённая группа закрыта для всех (closed_at), но переписка лежит в корзине, пока не выйдет её срок.
alter table chats add column closed_by uuid references users;
create index chats_trash on chats (closed_at) where kind = 'group' and closed_at is not null;
