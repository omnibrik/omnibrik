// Телеграм: боты для сотрудников и клиентов, группы, уведомления, коды входа. Файлы миграций: 90x.
//   net запросы к Bot API, updates приём, queue отправка, staff и client разговор, business обычный аккаунт компании, gist что можно сказать наружу, routes настройка
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import './action.ts';
import { openBusiness } from './business.ts';
import { openChannel } from './client.ts';
import './config-part.ts';
import { closeLive, openLive } from './live.ts';
import './ops.ts';
import people from './people.ts';
import { queueIdle, telegramSendTick } from './queue.ts';
import routes from './routes.ts';
import { closeUpdates, telegramReadTick } from './updates.ts';

export default async function telegram(app: FastifyInstance) {
  openChannel(app.sql);
  openBusiness(app);
  openLive(app);
  everySecond(telegramReadTick);
  everySecond(telegramSendTick);
  app.addHook('onClose', async () => {
    closeLive(app);
    await closeUpdates(app);
    await queueIdle();
  });
  await people(app);
  await routes(app);
}
