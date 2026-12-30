// Пробная копия. Один и тот же модуль живёт в двух процессах: рабочий сервер копией управляет, а в самой копии он открывает ей внутренние адреса.
import type { FastifyInstance } from 'fastify';
import { config } from '../../config.ts';
import inside from './inside.ts';
import './ops.ts';
import routes from './routes.ts';

export default async function sandbox(app: FastifyInstance): Promise<void> {
  await app.register(config.sandbox ? inside : routes);
}
