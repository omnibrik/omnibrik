// Узнаёт, что ждёт каждый адрес и какие запросы он уже выполнил. Подключается раньше стенда, поэтому сам стенд проверка берёт так:
//   const { testApp } = await import('./helpers.ts');
// Схемы слышны в единственном месте, где сервер разбирает чужой ввод: это функция read из core/read.ts.
import { AsyncLocalStorage } from 'node:async_hooks';
import diagnostics from 'node:diagnostics_channel';
import { registerHooks } from 'node:module';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';

export type Part = 'body' | 'query' | 'params';
/** «POST /api/bases» → схемы того, что он читает. Один адрес может разобрать тело несколькими схемами. */
export const shapes = new Map<string, Partial<Record<Part, z.ZodType[]>>>();
/** Настоящий запрос, на который сервер ответил согласием. */
export interface Shot {
  route: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}
/** Удачные запросы проверок по адресам: из них получаются испорченные. */
export const done = new Map<string, Shot[]>();
export const routes = new Map<string, { public: boolean; fresh: boolean }>();
/** Свои же испорченные запросы образцами не становятся. */
export const quiet = new AsyncLocalStorage<true>();

const owners = new WeakMap<object, { route: string; part: Part }>();
const WAS = 'schema.parse(value ?? {})';
(globalThis as Record<string, unknown>).crmRead = (schema: z.ZodType, value: unknown) => {
  const x = typeof value === 'object' && value !== null ? owners.get(value) : undefined;
  if (!x) return;
  const known = shapes.get(x.route) ?? {};
  shapes.set(x.route, known);
  // Схему часто собирают на каждый запрос заново: достаточно последних.
  known[x.part] = [...(known[x.part] ?? []).filter((s) => s !== schema), schema].slice(-3);
};
registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith('/server/src/core/read.ts')) return r;
    const text = typeof r.source === 'string' ? r.source : Buffer.from(r.source as Uint8Array).toString();
    if (!text.includes(WAS)) throw new Error('Функция read в core/read.ts изменилась: поправьте server/test/every-read.ts');
    return { ...r, source: text.replace(WAS, `(globalThis.crmRead(schema, value), ${WAS})`) };
  },
});

const HEADERS = ['cookie', 'authorization', 'x-crm', 'x-lang', 'user-agent', 'host', 'origin', 'x-site'];
diagnostics.subscribe('fastify.initialization', (message) => {
  const { fastify } = message as { fastify: FastifyInstance };
  const start = new WeakMap<object, unknown>();
  fastify.addHook('onRoute', (r) => { for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') routes.set(`${m} ${r.url}`, { public: !!r.config?.public, fresh: !!(r.config as { fresh?: boolean } | undefined)?.fresh }); });
  fastify.addHook('preHandler', (req, _reply, next) => {
    const route = `${req.method} ${req.routeOptions.url}`;
    for (const part of ['body', 'query', 'params'] as const) if (typeof req[part] === 'object' && req[part] !== null) owners.set(req[part], { route, part });
    // Обработчик может поправить тело на месте, а повторять нужно присланное.
    if (req.body !== undefined && !Buffer.isBuffer(req.body) && !quiet.getStore()) try { start.set(req, structuredClone(req.body)); } catch { /* форма с файлом: её повторяют отдельно */ }
    next();
  });
  fastify.addHook('onResponse', (req, reply, next) => {
    next();
    if (reply.statusCode >= 400 || quiet.getStore()) return;
    const route = `${req.method} ${req.routeOptions.url}`;
    const list = done.get(route) ?? [];
    done.set(route, list);
    if (list.length >= 12) list.splice(Math.floor(list.length / 2), 1);
    list.push({ route, method: req.method, url: req.url, headers: Object.fromEntries(HEADERS.flatMap((h) => (typeof req.headers[h] === 'string' ? [[h, req.headers[h]]] : []))), ...(start.has(req) ? { body: start.get(req) } : {}) });
  });
});
