// Модули: установка, код в песочнице, шаги, каналы, кнопки и страницы. Файлы миграций: 74x. Файл модуля описан в shared/src/plugin.ts.
import type { FastifyInstance } from 'fastify';
import { hear, single } from '../../core/bus.ts';
import { everySecond } from '../../core/events.ts';
import './config-part.ts';
import inbound from './inbound.ts';
import './ops.ts';
import routes from './routes.ts';
import { closeRuns, pluginTick } from './runner.ts';
import { registerAll, stepQueue } from './steps.ts';
import { onPlugins, refreshPlugins, TOPIC } from './store.ts';
import { updatesIdle, updateTick } from './updates.ts';

export default async function plugins(app: FastifyInstance) {
  const { sql } = app;
  onPlugins((list) => registerAll(app, list));
  // Модуль поставил или выключил другой процесс сервера: этот перечитает их по его сообщению.
  hear(TOPIC, single(() => refreshPlugins(sql)).run, { again: true });
  await refreshPlugins(sql);
  everySecond(async function moduleTick() {
    await pluginTick(app);
    updateTick(app);
  });
  everySecond(async function moduleStepTick(db) {
    await stepQueue.tick(db);
  });
  app.addHook('onClose', async () => {
    await Promise.all([closeRuns(), stepQueue.idle(), updatesIdle()]);
  });
  for (const part of [routes, inbound]) await part(app);
}
