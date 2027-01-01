// Каталог процессов: список, вопросы с планом и создание черновика.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { OPENS, type CatalogItem, type CatalogMade, type CatalogPlan } from '@crm/shared/config/catalog';
import { need } from '../../core/access.ts';
import { read } from '../../core/read.ts';
import { createFromCatalog, listCatalog, planCatalog } from './catalog.ts';

const word = z.string().max(120);
/** Ответы человека. Чего в них нет, подставляется само. */
export const answers = z.object({ name: z.string().trim().max(120).optional(), numbers: z.record(word, z.union([z.number(), z.string().max(20)])).optional(), use: z.record(word, word).optional(), fields: z.record(word, word).optional(), open: z.record(word, z.array(z.enum(OPENS)).max(OPENS.length)).optional(), start: z.array(word).max(200).optional() });
const id = z.object({ id: z.string().max(120) });

export default async function catalog(app: FastifyInstance) {
  app.get('/catalog', async (req): Promise<CatalogItem[]> => {
    need(req, 'processes');
    return listCatalog();
  });
  /** Ничего не записывает: показывает вопросы, похожее своё и что создастся. */
  app.post('/catalog/:id/plan', async (req): Promise<CatalogPlan> => {
    const user = need(req, 'processes');
    const { doc: _, ...plan } = await planCatalog(app, user, read(id, req.params).id, read(answers, req.body ?? {}), { offer: true });
    return plan;
  });
  app.post('/catalog/:id/create', async (req): Promise<CatalogMade> => {
    const user = need(req, 'processes');
    const { stamp, ...a } = read(answers.extend({ stamp: z.string().min(1, 'Сначала посмотрите, что изменится').max(100) }), req.body);
    return createFromCatalog(app, user, read(id, req.params).id, a, { stamp, source: 'template', offer: true, stale: !!req.session && !req.session.fresh });
  });
}
