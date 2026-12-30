// База знаний. Файлы миграций: 760–769.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import articles from './articles.ts';
import './config-part.ts';
import folder from './folder.ts';
import must, { knowledgeTick } from './must.ts';
import './ops.ts';
import search from './search.ts';
import sections from './sections.ts';

export default async function knowledge(app: FastifyInstance) {
  everySecond(knowledgeTick);
  for (const part of [sections, articles, must, search, folder]) await part(app);
}
