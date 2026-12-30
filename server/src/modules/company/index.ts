// Жизнь компании: чаты, объявления, «Кто есть кто». Файлы миграций: 760–769.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import cards from './cards.ts';
import chats, { groupsTick } from './chats.ts';
import './config-part.ts';
import news, { newsTick } from './news.ts';
import './ops.ts';
import people from './people.ts';
import settings, { forgetTick } from './settings.ts';

export default async function company(app: FastifyInstance) {
  everySecond(newsTick);
  everySecond(forgetTick);
  everySecond(groupsTick);
  for (const part of [settings, chats, news, people, cards]) await part(app);
}
