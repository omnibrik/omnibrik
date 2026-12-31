// API, ключи и веб-хуки. Файлы миграций: 71x.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import type { Sql } from '../../db.ts';
import './config-part.ts';
import hooks from './hooks-http.ts';
import { closeHooks, hooksTick } from './hooks.ts';
import keys from './keys.ts';
// Порядок задаёт порядок разделов в настройках и в описании API.
import './ops/rows.ts';
import './ops/doubles.ts';
import './ops/work.ts';
import './ops/choices.ts';
import './ops/talk.ts';
import './ops/company.ts';
import './ops/catalog.ts';
import './ops/issued.ts';
import './ops/people.ts';
import './ops/money.ts';
import './ops/payroll.ts';
import './ops/journal.ts';
import './ops/system.ts';
import v1 from './http.ts';

let cleaned = 0;
/** Ответы для повторов живут сутки. */
async function apiTick(sql: Sql): Promise<void> {
  if (Date.now() - cleaned < 600_000) return;
  cleaned = Date.now();
  await sql`delete from operation_replies where at < now() - interval '1 day'`;
}

export default async function api(app: FastifyInstance) {
  everySecond(apiTick);
  everySecond(hooksTick);
  app.addHook('onClose', closeHooks);
  await app.register(keys);
  await app.register(hooks);
  await app.register(v1, { prefix: '/v1' });
}
