// Мосты: чужие программы, через которые CRM пишет с обычного аккаунта компании. Здесь их страница, просьбы к службе и новые версии. О переписке модуль не знает: её ведёт modules/messengers.
//   state.ts что рассказала служба, list.ts подписанный список и скачивание, work.ts просьбы и наблюдение, ops.ts то же для ИИ-агента
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BridgeNet, BridgesPage } from '@crm/shared/upgrade/bridges';
import { VERSION } from '@crm/shared/upgrade/system';
import { need } from '../../core/access.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad, missing } from '../../core/errors.ts';
import { everySecond, push } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import { atomic } from '../engine/run.ts';
import { look } from './list.ts';
import './ops.ts';
import { bridgesOff, numbersIn } from './state.ts';
import { askBridge, bridgesIdle, bridgesPage, bridgesTick } from './work.ts';

coverRoutes(
  [{ op: ['bridges.install', 'bridges.update', 'bridges.back', 'bridges.run', 'bridges.remove'] }, 'POST /bridges/:net/ask'],
  [{ op: 'bridges.look' }, 'POST /bridges/look'],
);

export default async function bridges(app: FastifyInstance) {
  const { sql } = app;
  everySecond(bridgesTick);
  app.addHook('onClose', bridgesIdle);

  app.get('/bridges', async (req): Promise<BridgesPage> => {
    need(req, 'settings');
    return bridgesPage(sql);
  });
  // Чужая программа на сервере: её не должна поставить оставленная без присмотра вкладка.
  app.post('/bridges/:net/ask', { config: { fresh: true } }, async (req): Promise<{ id: string; version: string | null }> => {
    const u = need(req, 'settings');
    const { net } = read(z.object({ net: z.string().max(10) }), req.params);
    if (!numbersIn.has(net as BridgeNet)) throw missing('Такого моста эта версия CRM ещё не знает');
    const b = read(z.object({ do: z.enum(['install', 'start', 'stop', 'restart', 'update', 'back', 'remove']), version: z.string().regex(VERSION, 'Номер версии вида 1.2.0').optional() }), req.body);
    return atomic(sql, (tx) => askBridge(tx, { net: net as BridgeNet, do: b.do, version: b.version, by: { id: u.id, name: u.name } }));
  });
  app.post('/bridges/look', async (req): Promise<BridgesPage> => {
    need(req, 'settings');
    const off = bridgesOff();
    if (off) throw bad(off.text);
    await look(sql);
    push('all', 'messengers');
    return bridgesPage(sql);
  });
}
