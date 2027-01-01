// Мосты: чужие программы, через которые CRM пишет с обычного аккаунта компании. Здесь их страница, просьбы к службе и новые версии. О переписке модуль не знает: её ведёт modules/messengers.
//   state.ts что рассказала служба, list.ts подписанный список и скачивание, app.ts ключи приложения, work.ts просьбы и наблюдение, ops.ts то же для ИИ-агента
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mark } from '@crm/shared/i18n';
import { needsApp, type BridgeNet, type BridgesPage } from '@crm/shared/upgrade/bridges';
import { VERSION } from '@crm/shared/upgrade/system';
import { need } from '../../core/access.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad, missing } from '../../core/errors.ts';
import { everySecond, push } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import { atomic } from '../engine/run.ts';
import { dropApp, layApp, readApp, saveApp } from './app.ts';
import { look } from './list.ts';
import './ops.ts';
import { bridgesFile, bridgesOff, numbersIn } from './state.ts';
import { askBridge, bridgesIdle, bridgesPage, bridgesTick, needNoApp } from './work.ts';

coverRoutes(
  [{ op: ['bridges.install', 'bridges.update', 'bridges.back', 'bridges.run', 'bridges.remove'] }, 'POST /bridges/:net/ask'],
  [{ op: 'bridges.look' }, 'POST /bridges/look'],
  [{ human: mark('Ключи приложения человек получает у самого сервиса, войдя туда своим телефоном, и вписывает на странице «Каналы». Агенту их не дают.') }, 'PUT /bridges/:net/app', 'DELETE /bridges/:net/app'],
);

function netIn(params: unknown): BridgeNet {
  const { net } = read(z.object({ net: z.string().max(10) }), params);
  if (!numbersIn.has(net as BridgeNet)) throw missing('Такого моста эта версия CRM ещё не знает');
  return net as BridgeNet;
}
function appNetIn(params: unknown): BridgeNet {
  const net = netIn(params);
  if (!needsApp(net)) throw missing('Этому мосту ключи приложения не нужны');
  return net;
}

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
    const net = netIn(req.params);
    const b = read(z.object({ do: z.enum(['install', 'start', 'stop', 'restart', 'update', 'back', 'remove']), version: z.string().regex(VERSION, 'Номер версии вида 1.2.0').optional() }), req.body);
    return atomic(sql, (tx) => askBridge(tx, { net, do: b.do, version: b.version, by: { id: u.id, name: u.name } }));
  });
  // Ключи нужны раньше программы, поэтому вписывают их и там, где она ещё не стоит. Стоит: мост перезапустится с новыми.
  app.put('/bridges/:net/app', { config: { fresh: true } }, async (req): Promise<BridgesPage> => {
    const u = need(req, 'settings');
    const net = appNetIn(req.params);
    const off = bridgesOff();
    if (off) throw bad(off.text);
    const keys = readApp(net, read(z.object({ id: z.union([z.number(), z.string().max(100)], 'Впишите число из строки App api_id'), hash: z.string('Впишите значение из строки App api_hash').max(200, 'Впишите значение из строки App api_hash') }), req.body));
    await atomic(sql, async (tx) => {
      await saveApp(tx, keys, u.id);
      if (bridgesFile()?.nets[net]?.on) await askBridge(tx, { net, do: 'restart', by: { id: u.id, name: u.name } });
    });
    await layApp(sql, net);
    push('all', 'messengers');
    return bridgesPage(sql);
  });
  app.delete('/bridges/:net/app', { config: { fresh: true } }, async (req): Promise<BridgesPage> => {
    const u = need(req, 'settings');
    const net = appNetIn(req.params);
    await atomic(sql, async (tx) => {
      await needNoApp(tx, net);
      await dropApp(tx, net, u.id);
    });
    await layApp(sql, net);
    push('all', 'messengers');
    return bridgesPage(sql);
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
