// WhatsApp Business и Instagram официально, напрямую с Meta. Файлы миграций: 1012, 1013.
//   graph запросы и ошибки, hooks приём событий, common проверка ключей и файлы, whatsapp и templates, instagram и link
import type { FastifyInstance } from 'fastify';
import { coverRoutes } from '../../core/coverage.ts';
import { everySecond } from '../../core/events.ts';
import { closeHooks, metaTick, openHooks } from './hooks.ts';
import { openInstagram } from './instagram.ts';
import { openLinks } from './link.ts';
import { openWhatsapp } from './whatsapp.ts';

coverRoutes([{ none: 'Адреса для серверов Meta: сюда она присылает сообщения клиентов. Программе они не нужны, переписку читает dialogs.get' }, 'POST /whatsapp/hook', 'POST /instagram/hook']);

export default async function meta(app: FastifyInstance) {
  openWhatsapp(app);
  openInstagram(app);
  openLinks(app);
  everySecond(metaTick);
  app.addHook('onClose', () => closeHooks(app.sql));
  await openHooks(app);
}
