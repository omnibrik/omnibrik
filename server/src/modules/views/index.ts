// Отчёты, разделы меню, главная и поиск. Файлы миграций: 6xx.
import type { FastifyInstance } from 'fastify';
import './config-part.ts';
import home from './home.ts';
import menu from './menu.ts';
import reports from './reports.ts';
import search from './search.ts';
import sections from './sections.ts';

export default async function views(app: FastifyInstance) {
  for (const part of [reports, sections, menu, home, search]) await app.register(part);
}
