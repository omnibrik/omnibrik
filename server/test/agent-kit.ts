// Общее для тестов ИИ-агентов: настоящий клиент MCP, который ходит в приложение мимо сети.
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport, UnauthorizedError, type CallToolResult, type OAuthClientInformationMixed, type OAuthClientProvider, type OAuthTokens } from '@modelcontextprotocol/client';
import { noRights, type KeyRights } from '@crm/shared/operations';
import type { Client as Person, TestApp } from './helpers.ts';

export { testApp, type TestApp } from './helpers.ts';
export { all } from './api-kit.ts';

export const HOME = 'http://localhost:5180';
export const MCP = new URL(`${HOME}/mcp`);

/** Сеть заменена на сам сервер. Куки у программ нет, поэтому и здесь её нет. */
export const fetchInto = (t: TestApp, seen?: string[]) => async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const req = new Request(url, init);
  const u = new URL(req.url);
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
  const r = await t.app.inject({ method: req.method as 'GET', url: u.pathname + u.search, headers: { ...Object.fromEntries(req.headers), host: u.host }, ...(body === undefined ? {} : { payload: body }) });
  seen?.push(r.body);
  const headers = new Headers();
  for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && k !== 'content-length') headers.set(k, String(v));
  return new Response([204, 304].includes(r.statusCode) ? null : r.body, { status: r.statusCode, headers });
};

export interface Answer {
  /** Ответ целиком, как его видит модель. */
  text: string;
  failed: boolean;
  /** Содержимое CRM из помеченного куска. */
  data: any;
}
export interface AgentClient {
  client: Client;
  /** Всё, что сервер ответил этому подключению. */
  seen: string[];
  tools: () => Promise<string[]>;
  call: (name: string, args?: Record<string, unknown>) => Promise<Answer>;
  /** То же, но ответ обязан быть успешным. */
  ok: (name: string, args?: Record<string, unknown>) => Promise<any>;
  /** Ответ обязан быть ошибкой. */
  fails: (name: string, args: Record<string, unknown>, like: RegExp) => Promise<string>;
}
export async function connect(t: TestApp, way: { token: string } | { provider: OAuthClientProvider }, modern = true): Promise<AgentClient> {
  const seen: string[] = [];
  const client = new Client({ name: 'Проверка', version: '1.0.0' }, modern ? { versionNegotiation: { mode: 'auto' } } : {});
  await client.connect(new StreamableHTTPClientTransport(MCP, { fetch: fetchInto(t, seen) as typeof fetch, ...('token' in way ? { requestInit: { headers: { authorization: `Bearer ${way.token}` } } } : { authProvider: way.provider }) }));
  const call: AgentClient['call'] = async (name, args = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const text = r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
    const inside = /<(crm-[0-9a-f]+)>\n([\s\S]*)\n<\/\1>/.exec(text);
    return { text, failed: !!r.isError, data: inside ? JSON.parse(inside[2]) : null };
  };
  return {
    client, seen, call,
    tools: async () => (await client.listTools()).tools.map((x) => x.name),
    async ok(name, args) {
      const r = await call(name, args);
      assert.ok(!r.failed, `${name}: ${r.text}`);
      return r.data ?? r.text;
    },
    async fails(name, args, like) {
      const r = await call(name, args);
      assert.ok(r.failed, `${name} должен был отказать: ${r.text.slice(0, 500)}`);
      assert.match(r.text, like);
      return r.text;
    },
  };
}

export const SETUP: KeyRights['scopes'] = { config: { '*': 'write' } };
export async function agentKey(who: Person, rights: Partial<KeyRights>, extra: object = {}): Promise<{ id: string; token: string }> {
  const r = await who.post('/keys', { name: 'Агент', source: 'agent', rate: 10_000, rights: { ...noRights(), scopes: SETUP, ...rights }, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
export const agent = async (t: TestApp, who: Person, rights: Partial<KeyRights>, extra: object = {}): Promise<AgentClient & { id: string; token: string }> => {
  const key = await agentKey(who, rights, extra);
  return { ...key, ...(await connect(t, key)) };
};

export const BACK = 'http://localhost:8090/callback';
/** Чужая программа, которая входит через страницу CRM, а не по готовому ключу. */
export class Program implements OAuthClientProvider {
  readonly redirectUrl = BACK;
  readonly clientMetadata = { client_name: 'Чужая программа', redirect_uris: [BACK] };
  sdkLogger = { debug() {}, info() {}, warn() {}, error() {} };
  sent?: URL;
  held?: OAuthTokens;
  private info?: OAuthClientInformationMixed;
  private verifier = '';
  private found?: any;
  state = () => 'метка-1';
  clientInformation = () => this.info;
  saveClientInformation = (i: OAuthClientInformationMixed) => void (this.info = i);
  tokens = () => this.held;
  saveTokens = (x: OAuthTokens) => void (this.held = x);
  redirectToAuthorization = (u: URL) => void (this.sent = u);
  saveCodeVerifier = (v: string) => void (this.verifier = v);
  codeVerifier = () => this.verifier;
  saveDiscoveryState = (s: any) => void (this.found = s);
  discoveryState = () => this.found;
}
/** Весь вход: программа просит доступ, человек разрешает его на странице, программа получает свой токен. */
export async function letIn(t: TestApp, who: Person, rights: KeyRights, agentId: string | null = null): Promise<AgentClient> {
  const program = new Program();
  const first = new StreamableHTTPClientTransport(MCP, { fetch: fetchInto(t) as typeof fetch, authProvider: program });
  await assert.rejects(new Client({ name: 'Проверка', version: '1' }).connect(first), UnauthorizedError);
  const page = await who.get(`/oauth/ask?${program.sent!.searchParams}`);
  assert.deepEqual([page.body.ok, page.body.may], [true, true], JSON.stringify(page.body));
  const said = await who.post('/oauth/allow', { query: Object.fromEntries(program.sent!.searchParams), name: 'Программа', rights, agentId });
  assert.equal(said.status, 200, JSON.stringify(said.body));
  await first.finishAuth(new URL(said.body.to).searchParams);
  return connect(t, { provider: program });
}
