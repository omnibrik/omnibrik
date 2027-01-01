// Базы, поля, строки, виды, импорт, выгрузка, файлы, корзина. Файлы миграций: 2xx.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import agenda from './agenda.ts';
import calendar from './calendar.ts';
import doubles from './doubles.ts';
import exporting from './export.ts';
import files from './files.ts';
import importing from './import.ts';
import pick from './pick.ts';
import rows from './rows.ts';
import structure from './structure.ts';
import { cleanBases } from './trash.ts';
import views from './views.ts';

export default async function bases(app: FastifyInstance) {
  for (const part of [structure, rows, pick, doubles, files, views, agenda, calendar, importing, exporting]) await part(app);
  everySecond(cleanBases);
}
