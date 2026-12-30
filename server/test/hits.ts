// Запись вызовов: какие адреса, операции и инструменты агента трогают проверки и чем они ответили.
//   CRM_HITS=hits.jsonl node --test test/x.test.ts
//   node server/scripts/hits.mjs hits.jsonl
// Подключает helpers.ts, когда переменная задана. Сервер о записи ничего не знает: хук ставит канал, который Fastify сам открывает при создании.
import diagnostics from 'node:diagnostics_channel';
import { appendFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { quiet } from './every-read.ts';
import { inside } from '../src/core/inside.ts';
import { listOperations } from '../src/core/operations.ts';
import { isAdmin } from '@crm/shared/rights';

const file = resolve(process.env.INIT_CWD ?? '', process.env.CRM_HITS!);
const from = basename(process.argv[1] ?? '');
const seen = new Map<string, number>();
const note = (x: Record<string, unknown>) => {
  const key = JSON.stringify(x);
  seen.set(key, (seen.get(key) ?? 0) + 1);
};
const within = new WeakSet<object>();

const who = (req: FastifyRequest): string => {
  if (within.has(req)) return 'операция';
  if (!req.user) return req.headers.authorization ? 'ключ' : 'без входа';
  if (isAdmin(req.user.access)) return 'администратор';
  return req.user.roleIds.length ? 'сотрудник' : 'без ролей';
};
/** Ответ MCP всегда 200, а отказ лежит внутри. Стенд отвечает мимо сети, поэтому сам ответ ещё под рукой. */
function failed(reply: FastifyReply): boolean {
  const chunks = (reply.raw as unknown as { _lightMyRequest?: { payloadChunks: Buffer[] } })._lightMyRequest?.payloadChunks;
  return !!chunks && /"isError":true|"error":\{/.test(Buffer.concat(chunks).toString());
}
function record(req: FastifyRequest, reply: FastifyReply): void {
  const at = { m: req.method, u: req.routeOptions.url ?? '', s: reply.statusCode, by: who(req), from };
  note(at);
  if (at.u === '/api/v1/:operation' && req.method === 'POST') note({ op: (req.params as { operation: string }).operation, s: at.s, by: at.by, from });
  if (at.u !== '/mcp' || req.method !== 'POST') return;
  for (const x of [req.body].flat() as { method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }[]) {
    if (x?.method !== 'tools/call') continue;
    const s = at.s >= 400 ? at.s : failed(reply) ? 400 : 200;
    note({ tool: x.params?.name, s, by: at.by, from });
    if (typeof x.params?.arguments?.operation === 'string') note({ op: x.params.arguments.operation, s, by: at.by, from });
  }
}

diagnostics.subscribe('fastify.initialization', (message) => {
  const { fastify } = message as { fastify: FastifyInstance };
  const routes: string[] = [];
  fastify.addHook('onRoute', (r) => { for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS' && /^\/(api|mcp|embed|\.well-known)\b/.test(r.url) && !r.url.includes('*')) routes.push(`${m} ${r.url}`); });
  fastify.addHook('onRequest', (req, _reply, done) => {
    if (inside()) within.add(req);
    done();
  });
  fastify.addHook('onResponse', (req, reply, done) => {
    // Испорченные нарочно запросы (every-replay.ts) проверкой адреса не считаются.
    if (!quiet.getStore()) record(req, reply);
    done();
  });
  // Полный список пишет тот, кто первым поднял весь сервер: с ним и сверяют.
  fastify.addHook('onReady', async () => {
    if (!routes.includes('POST /api/login')) return;
    const { TOOLS } = await import('../src/modules/agent/server.ts');
    const list = { routes: routes.sort(), operations: listOperations().map((x) => ({ id: x.id, kind: x.kind })), tools: TOOLS.map((x) => x.name) };
    writeFileSync(`${file}.list`, JSON.stringify(list));
  });
});
process.on('exit', () => {
  if (seen.size) appendFileSync(file, [...seen].map(([key, n]) => `${key.slice(0, -1)},"n":${n}}\n`).join(''));
});
