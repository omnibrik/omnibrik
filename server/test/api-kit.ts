// Общее для тестов API: ключ, вызов операции и сверка каждого ответа с документом OpenAPI.
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { FieldDef } from '@crm/shared/fields';
import { noRights, type KeyRights, type Level } from '@crm/shared/operations';
import type { Client, TestApp } from './helpers.ts';

export { testApp, type Client, type TestApp } from './helpers.ts';

export interface Answer {
  status: number;
  body: any;
  headers: Record<string, string | undefined>;
}
export interface Key {
  id: string;
  token: string;
  /** Любой ответ сверяется с тем, что обещает /api/v1/openapi.json. */
  call: (operation: string, input?: unknown, headers?: Record<string, string>) => Promise<Answer>;
  /** То же, но ответ обязан быть успешным. */
  ok: (operation: string, input?: unknown, headers?: Record<string, string>) => Promise<any>;
}
export const all = (level: Level, ...scopes: string[]): KeyRights['scopes'] => Object.fromEntries(scopes.map((s) => [s, { '*': level }]));
export const everythingAllowed: KeyRights = { scopes: all('remove', 'bases', 'processes', 'inbox', 'files', 'people', 'reports', 'config'), extras: ['personal', 'secrets', 'publish', 'roles', 'code'] };

const documents = new WeakMap<TestApp, Promise<any>>();
export const openapiOf = (t: TestApp): Promise<any> => {
  let d = documents.get(t);
  if (!d) documents.set(t, (d = (async () => (await t.app.inject({ url: '/api/v1/openapi.json' })).json())()));
  return d;
};
const ajv = new Ajv2020({ strict: false, validateFormats: false });
const checks = new Map<string, ReturnType<typeof ajv.compile>>();
export async function matches(t: TestApp, operation: string, status: number, body: unknown): Promise<void> {
  const doc = await openapiOf(t);
  const reply = doc.paths[`/${operation}`]?.post.responses[String(status)];
  assert.ok(reply, `${operation}: ответа ${status} нет в документе: ${JSON.stringify(body)}`);
  const name = `${operation}:${status}`;
  const check = checks.get(name) ?? ajv.compile({ ...reply.content['application/json'].schema, components: doc.components });
  checks.set(name, check);
  assert.ok(check(body), `${name}: ${ajv.errorsText(check.errors)}\n${JSON.stringify(body).slice(0, 1500)}`);
}

export function useToken(t: TestApp, token: string, id = ''): Key {
  const call: Key['call'] = async (operation, input = {}, headers = {}) => {
    const r = await t.app.inject({ method: 'POST', url: `/api/v1/${operation}`, headers: { authorization: `Bearer ${token}`, ...headers }, payload: input as object });
    const answer = { status: r.statusCode, body: r.json(), headers: r.headers as Answer['headers'] };
    await matches(t, operation, answer.status, answer.body);
    return answer;
  };
  return {
    id, token, call,
    async ok(operation, input, headers) {
      const r = await call(operation, input, headers);
      assert.equal(r.status, 200, `${operation}: ${JSON.stringify(r.body)}`);
      return r.body;
    },
  };
}
export async function makeKey(t: TestApp, who: Client, rights: Partial<KeyRights>, extra: object = {}): Promise<Key> {
  const r = await who.post('/keys', { name: 'Проверка', rights: { ...noRights(), ...rights }, rate: 10_000, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return useToken(t, r.body.token, r.body.id);
}

/** Роль с правом создавать ключи и нужными правами на объекты. */
export async function makeRole(t: TestApp, name: string, grants: { object: string; id: string; rights: unknown }[]): Promise<string> {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values (${name}, ${name}) returning id`;
  for (const g of [{ object: 'cap', id: 'agents', rights: true }, ...grants]) await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, ${g.object}, ${g.id}, ${t.sql.json(g.rights as never)})`;
  return r.id;
}

export async function makeBase(t: TestApp, name: string, fields: Partial<FieldDef>[]): Promise<{ id: string; f: Record<string, string> }> {
  const made = await t.admin.post('/bases', { name });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const f: Record<string, string> = {};
  // «Название» есть у каждой новой базы.
  for (const x of fields.filter((f) => f.name !== 'Название')) {
    const r = await t.admin.post(`/bases/${made.body.id}/fields`, { ...x, ...(x.currencyField ? { currencyField: f[x.currencyField] } : {}) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    f[x.name!] = r.body.id ?? r.body.field?.id;
  }
  for (const x of (await t.admin.get(`/bases/${made.body.id}`)).body.fields) f[x.name] = x.id;
  return { id: made.body.id, f };
}
