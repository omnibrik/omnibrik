-- Пробная копия одна, а процессов сервера бывает несколько: где она слушает и по какому слову узнаёт своих, видно всем.
alter table sandbox_copy add column pipe text;
alter table sandbox_copy add column secret bytea; -- зашифровано ключом сервера
