// Единая настройка: выгрузка, сравнение, применение, история, шаблоны и первый запуск. Файлы миграций: 70x.
// Раздел документа добавляет сам модуль: registerConfigPart из ./registry.ts, образец в parts/teams.ts.
import type { FastifyInstance } from 'fastify';
import catalog from './catalog-http.ts';
import routes from './routes.ts';
import './parts/system.ts';
import './parts/money.ts';
import './parts/teams.ts';
import './parts/roles.ts';
import './parts/bases.ts';
import './parts/processes.ts';

export default async function config(app: FastifyInstance) {
  await app.register(routes);
  await app.register(catalog);
}
