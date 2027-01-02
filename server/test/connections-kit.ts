// Общее для тестов подключений: местные заглушки сервера MCP, входа через сервис и поставщиков ИИ. В интернет тесты не ходят.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { AiStep, ToolStep } from '@crm/shared/process';
import { ok, turn, type TestApp } from './bricks-kit.ts';
import { answering } from './fake-http.ts';
import { config } from '../src/config.ts';
import { runTicks } from '../src/core/events.ts';
import { aiQueue } from '../src/modules/connections/ai-step.ts';
import { endpoints } from '../src/modules/connections/ai.ts';
import { toolQueue } from '../src/modules/connections/tool-step.ts';

export interface Seen {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}
export interface Stub {
  host: string;
  url: string;
  seen: Seen[];
  close: () => Promise<void>;
}
/** Местный сервер, адрес которого разрешён «файлом настроек сервера». */
export async function serve(handle: (req: Seen, res: ServerResponse) => unknown): Promise<Stub> {
  const seen: Seen[] = [];
  const server = createServer(answering(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const p of req) parts.push(p as Buffer);
    const x: Seen = { method: req.method!, path: req.url!, headers: req.headers, body: Buffer.concat(parts).toString('utf8') };
    seen.push(x);
    try {
      await handle(x, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.innerHosts.push(host);
  return {
    host, url: `http://${host}`, seen,
    close: () => new Promise((r) => {
      config.innerHosts = config.innerHosts.filter((h) => h !== host);
      server.closeAllConnections();
      server.close(() => r());
    }),
  };
}
export const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

// ——— Сервер MCP ———

export interface FakeTool {
  name: string;
  title?: string;
  about?: string;
  input: z.ZodObject;
  output?: z.ZodObject;
  reads?: boolean;
  destroys?: boolean;
  run: (args: any) => unknown;
}
export interface FakeService extends Stub {
  tools: FakeTool[];
  calls: { name: string; args: any }[];
  /** Что ответить вместо MCP. */
  gate: ((req: Seen, res: ServerResponse) => boolean | Promise<boolean>) | null;
}
/** Настоящий сервер MCP из SDK. run возвращает объект (придёт как данные), строку (как текст) или бросает ошибку. */
export async function fakeService(tools: FakeTool[]): Promise<FakeService> {
  const calls: FakeService['calls'] = [];
  const build = () => {
    const server = new McpServer({ name: 'fake', version: '1' }, { capabilities: { tools: {} } });
    for (const t of out.tools) {
      server.registerTool(t.name, {
        title: t.title, description: t.about, inputSchema: t.input, ...(t.output ? { outputSchema: t.output } : {}), annotations: { ...(t.reads ? { readOnlyHint: true } : {}), ...(t.destroys ? { destructiveHint: true } : {}) },
      }, async (args: unknown) => {
        calls.push({ name: t.name, args });
        try {
          const r = await t.run(args);
          return typeof r === 'string' ? { content: [{ type: 'text' as const, text: r }] } : { content: [{ type: 'text' as const, text: JSON.stringify(r) }], ...(t.output ? { structuredContent: r as Record<string, unknown> } : {}) };
        } catch (e) {
          return { content: [{ type: 'text' as const, text: (e as Error).message }], isError: true };
        }
      });
    }
    return server;
  };
  const handler = createMcpHandler(build, { onerror: () => {} });
  const stub = await serve(async (req, res) => {
    if (out.gate && (await out.gate(req, res))) return;
    if (!req.path.startsWith('/mcp')) return json(res, 404, {});
    const post = req.method === 'POST';
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !['connection', 'content-length', 'transfer-encoding'].includes(k)) headers.set(k, String(v));
    const r = await handler.fetch(new Request(`http://${req.headers.host}${req.path}`, { method: req.method, headers, ...(post ? { body: req.body } : {}) }));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body) for await (const part of r.body) res.write(part);
    res.end();
  });
  const out: FakeService = Object.assign(stub, { tools, calls, gate: null });
  return out;
}

/** Подключает сервис и разрешает перечисленные инструменты. */
export async function connect(t: TestApp, s: FakeService, allowed: string[], extra: object = {}): Promise<string> {
  const { id } = await ok(t.admin.post('/connections', { name: `Сервис ${randomBytes(3).toString('hex')}`, url: `${s.url}/mcp`, auth: 'none', ...extra }));
  const view = await ok(t.admin.post(`/connections/${id}/check`));
  assert.equal(view.status, 'ok', view.error);
  await ok(t.admin.put(`/connections/${id}/tools`, { allowed }));
  return id;
}

/** Вход OAuth: сам и защищает сервис, и выдаёт токены. */
export function withLogin(s: FakeService) {
  const state = { access: '', refresh: '', codes: new Map<string, { challenge: string }>(), refreshed: 0, registered: 0 };
  const issue = () => {
    state.access = `access-${randomBytes(12).toString('hex')}`;
    state.refresh = `refresh-${randomBytes(12).toString('hex')}`;
    return { access_token: state.access, refresh_token: state.refresh, token_type: 'Bearer', expires_in: 3600 };
  };
  s.gate = (req, res) => {
    const path = req.path.split('?')[0];
    if (path.startsWith('/.well-known/oauth-protected-resource')) return json(res, 200, { resource: `${s.url}/mcp`, authorization_servers: [s.url] }), true;
    if (path === '/.well-known/oauth-authorization-server') {
      return json(res, 200, { issuer: s.url, authorization_endpoint: `${s.url}/authorize`, token_endpoint: `${s.url}/token`, registration_endpoint: `${s.url}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true }), true;
    }
    if (path === '/register') {
      state.registered++;
      return json(res, 201, { ...JSON.parse(req.body), client_id: 'crm-client' }), true;
    }
    if (path === '/token') {
      const q = new URLSearchParams(req.body);
      if (q.get('grant_type') === 'refresh_token') {
        if (q.get('refresh_token') !== state.refresh) return json(res, 400, { error: 'invalid_grant' }), true;
        state.refreshed++;
        return json(res, 200, issue()), true;
      }
      const code = state.codes.get(q.get('code') ?? '');
      if (!code || createHash('sha256').update(q.get('code_verifier') ?? '').digest('base64url') !== code.challenge) return json(res, 400, { error: 'invalid_grant' }), true;
      state.codes.delete(q.get('code')!);
      return json(res, 200, issue()), true;
    }
    if (path.startsWith('/mcp') && req.headers.authorization !== `Bearer ${state.access}`) {
      return json(res, 401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${s.url}/.well-known/oauth-protected-resource/mcp"` }), true;
    }
    return false;
  };
  /** Человек на странице сервиса нажал «Разрешить». */
  const agree = (url: string): { state: string; code: string; iss: string } => {
    const q = new URL(url).searchParams;
    const code = `code-${randomBytes(6).toString('hex')}`;
    state.codes.set(code, { challenge: q.get('code_challenge')! });
    return { state: q.get('state')!, code, iss: s.url };
  };
  return { state, agree };
}

// ——— Поставщики ИИ ———

export interface FakeAi extends Stub {
  /** Что ответит модель: значения полей по порядку, уверенность и причина. Функция получает текст запроса. */
  answer: (prompt: string) => { values?: Record<string, unknown>; why?: string; sure?: boolean; [k: string]: unknown };
  stop: string;
  status: number;
  usage: { input: number; output: number };
  /** Тела запросов к модели. */
  asked: () => any[];
}
const KEY = 'sk-test-0123456789abcdef';
export const AI_KEY = KEY;
export async function fakeAi(): Promise<FakeAi> {
  const stub = await serve((req, res) => {
    const other = req.path.startsWith('/v1/chat');
    const key = req.headers.authorization?.replace('Bearer ', '');
    if (key && key !== KEY) return json(res, 401, { type: 'error', error: { type: 'authentication_error', message: `invalid key ${key}` } });
    if (req.path === '/v1/models') return json(res, 200, { data: [{ id: 'own-model' }] });
    if (req.path.startsWith('/v1/models/')) return json(res, 200, { type: 'model', id: decodeURIComponent(req.path.slice(11).split('?')[0]) });
    if (out.status !== 200) return json(res, out.status, { type: 'error', error: { type: 'api_error', message: 'нет' } });
    const body = JSON.parse(req.body);
    const text = other ? JSON.stringify(body.messages) : body.messages[0].content.map((b: any) => b.text ?? '').join('\n');
    const reply = JSON.stringify(out.answer(text));
    if (other) return json(res, 200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: reply } }], usage: { prompt_tokens: out.usage.input, completion_tokens: out.usage.output } });
    json(res, 200, {
      id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: out.stop, stop_sequence: null, content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: reply }],
      usage: { input_tokens: out.usage.input, output_tokens: out.usage.output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    });
  });
  const out: FakeAi = Object.assign(stub, {
    answer: () => ({ values: {}, why: 'нечего', sure: true }) as ReturnType<FakeAi['answer']>, stop: 'end_turn', status: 200, usage: { input: 1000, output: 200 },
    asked: () => stub.seen.filter((x) => x.method === 'POST').map((x) => JSON.parse(x.body)),
  });
  endpoints.claude = stub.url;
  return out;
}
export const claudeOn = (t: TestApp, extra: object = {}) => ok(t.admin.put('/ai', { enabled: true, provider: 'claude', model: 'claude-opus-5-6', key: KEY, limit: null, priceIn: null, priceOut: null, ...extra }));

// ——— Шаги и ожидание ———

export const tool = (o: Partial<ToolStep> & { id: string; connectionId: string; tool: string }): ToolStep => ({ kind: 'tool', inputs: [], save: [], seconds: 5, onError: 'stop', ...o });
export const ai = (o: Partial<AiStep> & { id: string }): AiStep => ({ kind: 'ai', task: 'Разбери обращение', give: ['data.letter'], talk: 0, fill: [], check: 'unsure', who: { kind: 'starter' }, due: null, late: 'remind', watchers: [], ...o });
export const letter = [{ id: 'letter', name: 'Письмо', type: 'long' as const }];

/** Крутит сервер, пока заявка не остановится: закончится, упадёт или станет ждать человека. С hurry повторы после временного сбоя идут сразу, без паузы. */
export async function rest(t: TestApp, requestId: string, { hurry = false } = {}): Promise<{ status: string; error: string | null; data: Record<string, any>; steps: Record<string, any>; wait: string[] }> {
  for (const until = Date.now() + 30_000; Date.now() < until; await sleep(5)) {
    if (hurry) await t.sql`update timers set fire_at = now() where request_id = ${requestId} and done_at is null`;
    await turn(t);
    await runTicks(t.sql);
    await Promise.all([toolQueue.idle(), aiQueue.idle()]);
    const [r] = await t.sql`select status, error, data, steps, state from requests where id = ${requestId}`;
    const wait = r.state.tokens.map((x: any) => x.wait);
    if (r.status !== 'active' || wait.every((w: string) => w === 'task')) return { status: r.status, error: r.error, data: r.data, steps: r.steps, wait };
  }
  return assert.fail('Заявка так и не остановилась');
}
export const taskOf = async (t: TestApp, requestId: string): Promise<string> => (await t.sql`select id from tasks where request_id = ${requestId} and status = 'open' order by created_at desc limit 1`)[0].id;
