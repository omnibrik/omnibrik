// Сотрудники, команды, роли, права, журнал, настройки и секреты. Файлы миграций: 1xx.
import type { FastifyInstance } from 'fastify';
import { registerUserActions } from './actions.ts';
import roles from './roles.ts';
import settings from './settings.ts';
import teams from './teams.ts';
import users from './users.ts';

export default async function access(app: FastifyInstance) {
  registerUserActions();
  for (const part of [users, teams, roles, settings]) await app.register(part);
}
