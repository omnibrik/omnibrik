// ИИ-агенты: сервер MCP, вход программ через CRM, подключения. Файлы миграций: 72x.
import type { FastifyInstance } from 'fastify';
import { everySecond } from '../../core/events.ts';
import { pagePolicy } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { sweepCopies } from '../bases/copies.ts';
import './coverage.ts';
import oauth, { sweepAgents, wellKnown } from './oauth.ts';
import routes from './routes.ts';
import { mcp } from './server.ts';

let swept = 0;
async function agentTick(sql: Sql): Promise<void> {
  if (Date.now() - swept < 600_000) return;
  swept = Date.now();
  await sweepAgents(sql);
  await sweepCopies(sql);
}

/** Адреса вне /api: их ищут сами программы. */
export async function agentRoot(app: FastifyInstance): Promise<void> {
  wellKnown(app);
  await app.register(mcp);
  // Страницу «Разрешить доступ» нельзя показывать внутри чужой: по ней нажали бы вслепую.
  app.addHook('onRequest', async (req, reply) => {
    if (/^\/authorize(?:[/?]|$)/.test(req.url)) reply.header('x-frame-options', 'DENY').header('content-security-policy', pagePolicy("'none'")).header('referrer-policy', 'no-referrer');
  });
}

export default async function agent(app: FastifyInstance) {
  everySecond(agentTick);
  await app.register(oauth);
  await app.register(routes);
}
