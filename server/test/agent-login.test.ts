// Вход программы через CRM: OAuth 2.1 с PKCE настоящим клиентом SDK и всё, чем его пробуют обмануть.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { StreamableHTTPClientTransport, UnauthorizedError, Client } from '@modelcontextprotocol/client';
import { agent, agentKey, BACK, connect, fetchInto, HOME, MCP, Program, SETUP, testApp, type TestApp } from './agent-kit.ts';
import { makeKey } from './api-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());

const RIGHTS = { scopes: SETUP, extras: [] };
const inject = async (url: string, o: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: unknown } = {}) => {
  const r = await t.app.inject({ method: o.method ?? 'GET', url, headers: { host: 'localhost:5180', ...o.headers }, ...(o.body === undefined ? {} : { payload: o.body as object }) });
  return { status: r.statusCode, headers: r.headers, body: r.body && String(r.headers['content-type']).includes('json') ? r.json() : r.body };
};
const token = (o: Record<string, string>) => inject('/api/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });
const ping = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const knock = (headers: Record<string, string>) => inject('/mcp', { method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers }, body: ping });

/** Просьба, собранная руками: в ней можно подменить что угодно. */
async function asking(change: Record<string, string | undefined> = {}) {
  const verifier = randomBytes(32).toString('base64url');
  const { body } = await inject('/api/oauth/register', { method: 'POST', body: { client_name: 'Ручная', redirect_uris: [BACK] } });
  const query = Object.fromEntries(Object.entries({ response_type: 'code', client_id: body.client_id, redirect_uri: BACK, state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: MCP.href, ...change }).filter(([, v]) => v !== undefined));
  return { id: body.client_id as string, verifier, query };
}
async function codeFor(a: Awaited<ReturnType<typeof asking>>, rights: object = RIGHTS): Promise<string> {
  const r = await t.admin.post('/oauth/allow', { query: a.query, name: 'Ручная', rights });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return new URL(r.body.to).searchParams.get('code')!;
}
const swap = (a: { id: string; verifier: string }, code: string, change: Record<string, string> = {}) => token({ grant_type: 'authorization_code', code, client_id: a.id, redirect_uri: BACK, code_verifier: a.verifier, resource: MCP.href, ...change });

test('вход целиком: программа находит сервер, человек разрешает, токен работает и обновляется', async () => {
  const program = new Program();
  const first = new StreamableHTTPClientTransport(MCP, { fetch: fetchInto(t) as typeof fetch, authProvider: program });
  await assert.rejects(new Client({ name: 'Проверка', version: '1' }).connect(first), UnauthorizedError);
  assert.equal(program.sent!.origin + program.sent!.pathname, `${HOME}/authorize`);
  assert.equal(program.sent!.searchParams.get('resource'), MCP.href);

  const query = Object.fromEntries(program.sent!.searchParams);
  const page = await t.admin.get(`/oauth/ask?${program.sent!.searchParams}`);
  assert.deepEqual([page.body.ok, page.body.may, page.body.known, page.body.program], [true, true, null, { name: 'Чужая программа', returns: 'localhost:8090', local: true, site: null }]);
  const said = await t.admin.post('/oauth/allow', { query, name: 'Моя программа', rights: RIGHTS });
  const back = new URL(said.body.to);
  assert.deepEqual([back.origin + back.pathname, back.searchParams.get('state'), back.searchParams.get('iss')], [BACK, 'метка-1', HOME]);
  await first.finishAuth(back.searchParams);
  assert.ok(program.held!.access_token.startsWith('mcp_') && program.held!.expires_in === 3600);

  const a = await connect(t, { provider: program });
  assert.ok((await a.tools()).includes('create_process'));
  // В базе только хеши, а в списке подключений видно программу.
  const raw = JSON.stringify([await t.sql`select * from agent_tokens`, await t.sql`select * from agent_codes`]);
  assert.ok(!raw.includes(program.held!.access_token) && !raw.includes(back.searchParams.get('code')!));
  const { body: list } = await t.admin.get('/agents');
  const [id, info] = Object.entries<any>(list.programs)[0];
  assert.deepEqual([info, list.url, list.reachable], [{ name: 'Чужая программа', site: null, asleep: false }, MCP.href, false]);

  // Срок вышел: клиент сам берёт новый токен, а старый токен обновления остаётся одноразовым.
  const old = program.held!;
  await t.sql`update agent_tokens set until = now() - interval '1 second' where kind = 'access'`;
  await a.ok('get_structure');
  assert.notEqual(program.held!.access_token, old.access_token);
  await t.sql`update agent_tokens set used_at = now() - interval '5 minutes' where used_at is not null`;
  const { client_id } = (await program.clientInformation()) as { client_id: string };
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: old.refresh_token!, client_id })).body.error, 'invalid_grant');
  assert.equal((await knock({ authorization: `Bearer ${program.held!.access_token}` })).status, 401, 'украденный токен обновления закрывает весь вход');

  // Повторный вход той же программы не плодит подключения.
  const again = await t.admin.post('/oauth/allow', { query, name: 'Моя программа', rights: RIGHTS });
  assert.equal(again.status, 200);
  assert.equal((await t.admin.get(`/oauth/ask?${program.sent!.searchParams}`)).body.known.name, 'Моя программа');
  assert.equal((await t.admin.post(`/keys/${id}/revoke`)).status, 200);
});

test('описания для программ и ответ без входа', async () => {
  const no = await knock({});
  assert.equal(no.status, 401);
  assert.match(String(no.headers['www-authenticate']), /^Bearer resource_metadata="http:\/\/localhost:5180\/\.well-known\/oauth-protected-resource\/mcp", scope="crm"$/);
  assert.match(String((await knock({ authorization: 'Bearer chuzhoy' })).headers['www-authenticate']), /error="invalid_token"/);
  const r = await inject('/.well-known/oauth-protected-resource/mcp');
  assert.deepEqual([r.body.resource, r.body.authorization_servers], [MCP.href, [HOME]]);
  const s = await inject('/.well-known/oauth-authorization-server');
  assert.deepEqual([s.body.issuer, s.body.code_challenge_methods_supported, s.body.client_id_metadata_document_supported, s.body.authorization_response_iss_parameter_supported], [HOME, ['S256'], true, true]);
  for (const bad of ['http://evil.example/cb', 'javascript:alert(1)', 'https://ok.example/#x', 'cursor://x']) assert.equal((await inject('/api/oauth/register', { method: 'POST', body: { redirect_uris: [bad] } })).status, 400, bad);
});

test('подмена адреса возврата, нет PKCE, чужой адрес ресурса: доступ не выдан', async () => {
  for (const [change, back] of [
    [{ redirect_uri: 'http://localhost:8090/other' }, false], [{ redirect_uri: 'https://evil.example/callback' }, false], [{ redirect_uri: `${BACK}?x=1` }, false], [{ client_id: 'prog_net' }, false],
    [{ code_challenge: undefined, code_challenge_method: undefined }, true], [{ code_challenge_method: 'plain' }, true], [{ resource: 'https://other.example/mcp' }, true], [{ response_type: 'token' }, true],
  ] as const) {
    const a = await asking(change as Record<string, string>);
    const page = await t.admin.get(`/oauth/ask?${new URLSearchParams(a.query as Record<string, string>)}`);
    assert.deepEqual([page.body.ok, !!page.body.back], [false, back], JSON.stringify(change));
    assert.equal((await t.admin.post('/oauth/allow', { query: a.query, name: 'x', rights: RIGHTS })).status, 400);
  }
  // На своём компьютере порт у программы каждый раз новый.
  const port = await asking({ redirect_uri: 'http://localhost:51234/callback' });
  assert.equal((await t.admin.get(`/oauth/ask?${new URLSearchParams(port.query as Record<string, string>)}`)).body.ok, true);
  // Подключать агентов может не каждый, и дать больше своего нельзя.
  const junior = await t.user({ roles: ['junior'] });
  const a = await asking();
  assert.equal((await junior.get(`/oauth/ask?${new URLSearchParams(a.query as Record<string, string>)}`)).body.may, false);
  assert.equal((await junior.post('/oauth/allow', { query: a.query, name: 'x', rights: RIGHTS })).status, 403);
});

test('чужой код, неверный проверочный ключ, повтор кода и просрочка', async () => {
  const [a, b] = [await asking(), await asking()];
  assert.equal((await swap(b, await codeFor(a))).body.error, 'invalid_grant', 'код выдан другой программе');
  assert.equal((await swap({ ...a, verifier: b.verifier }, await codeFor(a))).body.error, 'invalid_grant', 'без своего code_verifier');
  assert.equal((await swap(a, await codeFor(a), { redirect_uri: 'http://localhost:8090/other' })).body.error, 'invalid_grant');
  assert.equal((await swap(a, await codeFor(a), { resource: 'https://other.example/mcp' })).body.error, 'invalid_target');
  const late = await codeFor(a);
  await t.sql`update agent_codes set until = now() - interval '1 second' where used_at is null`;
  assert.equal((await swap(a, late)).body.error, 'invalid_grant');

  const code = await codeFor(a);
  const both = await Promise.all([swap(a, code), swap(a, code)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  const held = both.find((r) => r.status === 200)!.body.access_token;
  assert.equal((await knock({ authorization: `Bearer ${held}` })).status, 401, 'повтор кода закрывает то, что по нему выдано');
});

test('токен другого адреса, отзыв и блокировка владельца действуют со следующего запроса', async () => {
  const boss = await t.user({ roles: ['admin'] });
  const program = await asking();
  const r = await boss.post('/oauth/allow', { query: program.query, name: 'Ручная', rights: RIGHTS });
  const { body: tokens } = await swap(program, new URL(r.body.to).searchParams.get('code')!);
  const head = { authorization: `Bearer ${tokens.access_token}` };
  assert.equal((await knock(head)).status, 200);
  await t.sql`update agent_tokens set resource = 'https://other.example/mcp' where kind = 'access'`;
  assert.equal((await knock(head)).status, 401);
  await t.sql`update agent_tokens set resource = ${MCP.href} where kind = 'access'`;
  // Права забрали и вернули.
  const key = await agentKey(boss, {});
  assert.equal((await knock({ authorization: `Bearer ${key.token}` })).status, 200);
  await t.sql`update users set status = 'blocked' where id = ${boss.id}`;
  for (const h of [head, { authorization: `Bearer ${key.token}` }]) assert.equal((await knock(h)).status, 401);
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: program.id })).status, 400);
  await t.sql`update users set status = 'active' where id = ${boss.id}`;
  assert.equal((await knock(head)).status, 200);
  assert.equal((await inject('/api/oauth/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.refresh_token, client_id: program.id }).toString() })).status, 200);
  assert.equal((await knock(head)).status, 401);
});

test('чужая страница, чужое имя сервера и чужие ключи', async () => {
  const { token: secret } = await agentKey(t.admin, {});
  const head = { authorization: `Bearer ${secret}` };
  assert.equal((await knock({ ...head, origin: HOME })).status, 200);
  assert.equal((await knock({ ...head, origin: 'https://evil.example' })).status, 403);
  assert.equal((await knock({ ...head, origin: 'http://localhost.evil.example' })).status, 403);
  assert.equal((await knock({ ...head, host: 'evil.example' })).status, 403);
  // Ключ агента не открывает API, ключ API не открывает агенту.
  assert.equal((await t.app.inject({ method: 'POST', url: '/api/v1/me.get', headers: head, payload: {} })).statusCode, 401);
  const api = await makeKey(t, t.admin, { scopes: SETUP });
  assert.equal((await knock({ authorization: `Bearer ${api.token}` })).status, 403);
  // Программа, описание которой лежит на её сайте: человек видит сам сайт, а не имя, которое она выбрала.
  const site = 'https://claude.example/client.json';
  await t.sql`insert into agent_programs (id, name, redirects) values (${site}, 'Claude', ${['https://claude.example/back']})`;
  const page = await t.admin.get(`/oauth/ask?${new URLSearchParams({ response_type: 'code', client_id: site, redirect_uri: 'https://claude.example/back', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })}`);
  assert.deepEqual(page.body.program, { name: 'Claude', returns: 'claude.example', local: false, site: 'claude.example' });
  // Предел запросов.
  const slow = await agent(t, t.admin, {}, { rate: 6 });
  const all = await Promise.allSettled(Array.from({ length: 8 }, () => knock({ authorization: `Bearer ${slow.token}` })));
  assert.ok(all.some((r) => r.status === 'fulfilled' && r.value.status === 429));
});
