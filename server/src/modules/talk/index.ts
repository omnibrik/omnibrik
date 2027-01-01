// Обсуждения, переписка с клиентами и обучение на шаге. Файлы миграций: 35x.
import type { FastifyInstance } from 'fastify';
import { mark } from '@crm/shared/i18n';
import { channelsIdle, channelTick, registerChannel } from '../../core/channels.ts';
import { everySecond } from '../../core/events.ts';
import accounts from './accounts.ts';
import acts from './acts.ts';
import './config-part.ts';
import discuss from './discuss.ts';
import { dialogTick } from './events.ts';
import inbox from './inbox.ts';
import learning from './learning.ts';
import unread from './unread.ts';

// Звонки приходят от любой телефонии через receive с полем call. Писать на телефон отсюда нельзя.
registerChannel({ id: 'phone', name: mark('Телефон'), icon: 'phone', address: 'phone', limits: { text: 0, files: 0, fileSize: 0 } });

export default async function talk(app: FastifyInstance) {
  for (const part of [discuss, inbox, unread, acts, accounts, learning]) await part(app);
  everySecond(channelTick);
  everySecond(dialogTick);
  app.addHook('onClose', channelsIdle);
}
