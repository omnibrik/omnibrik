// Мотивация: уровни, комиссии, повышения. Файлы миграций: 8xx.
import type { FastifyInstance } from 'fastify';
import { everySecond, on } from '../../core/events.ts';
import { registerLevelPrices } from '../../core/ledger.ts';
import commissions from './commissions.ts';
import './config-part.ts';
import './source.ts';
import './ops.ts';
import { mainSums } from './facts.ts';
import grades, { levelPrices } from './grades.ts';
import { checkPerson, growthTick, requestFinished } from './growth.ts';
import people from './people.ts';
import promotions from './promotions.ts';

export default async function motivation(app: FastifyInstance) {
  registerLevelPrices(levelPrices);
  on('request_finished', (tx, e) => requestFinished(tx, e));
  on('growth_check', (tx, e: { userId: string }) => checkPerson(tx, e.userId));
  on('main_chosen', (tx, e: { first?: boolean }) => mainSums(tx, !!e.first));
  everySecond(growthTick);
  for (const part of [grades, commissions, promotions, people]) await app.register(part);
}
