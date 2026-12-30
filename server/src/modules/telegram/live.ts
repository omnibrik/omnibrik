// Приложение этой базы. Проверка по времени знает только соединение, а нажатия сотрудников идут обычными маршрутами.
import type { FastifyInstance } from 'fastify';
import type { Sql } from '../../db.ts';

const apps = new Map<string, FastifyInstance>();
const nameOf = (sql: Sql) => String(sql.options.database);
/** undefined: приложение уже остановлено, и новую работу начинать нельзя. */
export const appOf = (sql: Sql): FastifyInstance | undefined => apps.get(nameOf(sql));
export function openLive(app: FastifyInstance): void {
  apps.set(nameOf(app.sql), app);
}
export function closeLive(app: FastifyInstance): void {
  if (appOf(app.sql) === app) apps.delete(nameOf(app.sql));
}
