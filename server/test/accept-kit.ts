// Приёмка: каждый человек заведён администратором, вошёл по временному паролю и работает теми же запросами, что шлёт браузер.
// В базу мимо сервера здесь не пишется ничего: иначе проверка доказала бы только то, что работает стенд.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FieldDef, Filter } from '@crm/shared/fields';
import { emptyDef, type ApprovalStep, type ConditionStep, type Executor, type ProcessDef, type Step, type TaskStep } from '@crm/shared/process';
import { NO_BASE, NO_PROCESS, type BaseGrant, type ProcessGrant } from '@crm/shared/rights';
import type { RequestDetail, TaskCard, TaskDetail } from '@crm/shared/runtime';
import { routesOf } from './audit-kit.ts';
import type { Client, Reply, TestApp } from './helpers.ts';

export { testApp, type Client, type Reply, type TestApp } from './helpers.ts';
export { FULL_BASE, NO_BASE, NO_PROCESS } from '@crm/shared/rights';

export const ok = async <T = any>(r: Reply<T> | Promise<Reply<T>>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body).slice(0, 1500));
  return x.body;
};
/** Ответ «нельзя» или «такого нет»: оба ничего не открывают. */
export const shut = async (r: Reply | Promise<Reply>, what = ''): Promise<void> => {
  const x = await r;
  assert.ok([403, 404].includes(x.status), `${what} ${x.status}: ${JSON.stringify(x.body).slice(0, 300)}`);
};

export interface Person extends Client {
  login: string;
  /** Временный пароль, который выдала система. После первого входа не действует. */
  given: string;
  password: string;
}
export async function enter(t: TestApp, login: string, password: string) {
  return t.app.inject({ method: 'POST', url: '/api/login', payload: { login, password } });
}
/** Запросы одного браузера: кука своя, новую запоминает сам. */
export function browser(t: TestApp, id: string, cookie: string): Client {
  const self: Client = {} as Client;
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE') => async (url: string, body?: unknown): Promise<Reply> => {
    const x = await t.app.inject({ method, url: `/api${url}`, headers: { cookie: self.cookie, 'x-crm': '1' }, ...(body === undefined ? {} : { payload: body as object }) });
    const next = x.cookies.find((c) => c.name === 'crm_session' && c.value);
    if (next) self.cookie = `crm_session=${next.value}`;
    return { status: x.statusCode, body: String(x.headers['content-type']).includes('json') ? x.json() : x.body };
  };
  return Object.assign(self, { id, cookie, get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), del: call('DELETE') });
}
/** Ещё один браузер того же человека: телефон, другой компьютер. */
export async function device(t: TestApp, p: Person): Promise<Client> {
  const r = await enter(t, p.login, p.password);
  assert.equal(r.statusCode, 200, r.body);
  return browser(t, p.id, String(r.headers['set-cookie']).split(';')[0]);
}
let people = 0;
/** Администратор (или тот, кто нанимает) заводит сотрудника, сотрудник входит и меняет временный пароль. */
export async function hire(t: TestApp, name: string, roles: string[], team: string | null = null, by: Client = t.admin): Promise<Person> {
  const login = `person${++people}`;
  const roleIds = await Promise.all(roles.map((r) => t.id('roles', r)));
  const made = await ok(by.post('/users', { name, login, roleIds, teamId: team && (await t.id('teams', team)) }));
  const first = await enter(t, login, made.password);
  assert.equal(first.statusCode, 200, first.body);
  const c = browser(t, made.id, String(first.headers['set-cookie']).split(';')[0]);
  const password = 'свой-надёжный-ключ-47';
  await ok(c.post('/me/password', { current: made.password, next: password }));
  return Object.assign(c, { login, given: made.password as string, password });
}
export const lead = async (t: TestApp, team: string, who: Client) => ok(t.admin.patch(`/teams/${await t.id('teams', team)}`, { leadId: who.id }));

// ——— Базы и права ———

/** База через экран: названия полей в ключах, в ответе по ним id. */
export async function base(t: TestApp, name: string, fields: Record<string, Omit<FieldDef, 'id' | 'name'>>, by: Client = t.admin): Promise<{ id: string; f: Record<string, string> }> {
  const { id } = await ok(by.post('/bases', { name }));
  const f: Record<string, string> = { Название: (await ok(by.get(`/bases/${id}`))).titleField };
  for (const [title, x] of Object.entries(fields)) f[title] = (await ok(by.post(`/bases/${id}/fields`, { name: title, ...x, ...(x.currencyField ? { currencyField: f[x.currencyField] } : {}) }))).id;
  return { id, f };
}
export const add = async (who: Client, baseId: string, data: object): Promise<string> => (await ok(who.post(`/bases/${baseId}/rows`, { data }))).row.id;
export const role = async (t: TestApp, name: string, by: Client = t.admin): Promise<string> => (await ok(by.post('/roles', { name }))).id;
export const openBase = (t: TestApp, roleId: string, objectId: string, rights: Partial<BaseGrant>, by: Client = t.admin) => ok(by.put('/grants', { roleId, object: 'base', objectId, rights: { ...NO_BASE, ...rights } }));
export const openProcess = (t: TestApp, roleId: string, objectId: string, rights: Partial<ProcessGrant>, object: 'process' | 'kind' = 'process', by: Client = t.admin) => ok(by.put('/grants', { roleId, object, objectId, rights: { ...NO_PROCESS, ...rights } }));
export const cap = (t: TestApp, roleId: string, objectId: string, by: Client = t.admin) => ok(by.put('/grants', { roleId, object: 'cap', objectId, rights: true }));

// ——— Процессы ———

export const starter: Executor = { kind: 'starter' };
export const task = (id: string, who: Executor, action: string, more: Partial<TaskStep> = {}): TaskStep => ({ id, kind: 'task', who, action, form: [], due: null, late: 'remind', watchers: [], ...more });
export const approval = (id: string, who: Executor, action: string, reject: string | null, more: Partial<ApprovalStep> = {}): ApprovalStep => ({ id, kind: 'approval', who, action, form: [], mode: 'one', due: null, reject, watchers: [], ...more });
export const when = (field: string, op: string, value?: unknown): Filter => ({ match: 'all', items: [{ id: 'c', field, op, ...(value === undefined ? {} : { value }) } as never] });
export const fork = (id: string, question: string, ...branches: [label: string, rule: Filter | null, steps: Step[]][]): ConditionStep => ({ id, kind: 'condition', question, branches: branches.map(([label, rule, steps], i) => ({ id: `${id}_${i}`, label, rule, steps })) });
export const end = (id: string, label: string, outcome: 'ok' | 'fail' = 'ok'): Step => ({ id, kind: 'end', label, outcome });

/** Создать, сохранить черновик и опубликовать, как это делает конструктор. */
export async function publish(t: TestApp, name: string, kindId: string, def: Partial<ProcessDef>, by: Client = t.admin): Promise<string> {
  const { id } = await ok(by.post('/processes', { kindId, name }));
  await republish(t, id, () => def, by);
  return id;
}
export async function republish(t: TestApp, id: string, change: (def: ProcessDef) => Partial<ProcessDef>, by: Client = t.admin): Promise<number> {
  const now = await ok(by.get(`/processes/${id}`));
  const { rev } = await ok(by.put(`/processes/${id}/draft`, { rev: now.rev, def: { ...emptyDef(), ...now.def, ...change(now.def) } }));
  const { version } = await ok(by.post(`/processes/${id}/publish`, { rev }));
  await t.settle();
  return version;
}
export async function start(who: Client, processId: string, data: object = {}, more: object = {}): Promise<string> {
  return (await ok(who.post(`/processes/${processId}/start`, { data, ...more }))).requestId;
}
export const request = async (who: Client, id: string): Promise<RequestDetail> => ok(who.get(`/requests/${id}`));
/** Задачи человека по этой заявке: его и свободные, которые он может взять. */
export const mine = async (who: Client, requestId: string): Promise<TaskCard[]> => (await ok<TaskCard[]>(who.get('/tasks'))).filter((x) => x.requestId === requestId);
export const card = async (who: Client, taskId: string): Promise<TaskDetail> => ok(who.get(`/tasks/${taskId}`));
/** Единственная задача человека по заявке. Их нет или больше одной: проверка падает и называет, где заявка стоит. */
export async function only(t: TestApp, who: Client, requestId: string): Promise<TaskCard> {
  const list = await mine(who, requestId);
  if (list.length !== 1) {
    const r = await request(t.admin, requestId);
    assert.fail(`Ждали одну задачу, их ${list.length}. Заявка: ${r.status}, ${r.error ?? ''}, стоит: ${r.now.map((x) => x.text).join('; ')}`);
  }
  return list[0];
}
/** Взять задачу, если она общая, и выполнить. */
export async function work(t: TestApp, who: Client, requestId: string, data: object = {}): Promise<void> {
  const x = await only(t, who, requestId);
  assert.equal(x.kind, 'task', x.title);
  await who.post(`/tasks/${x.id}/take`);
  await ok(who.post(`/tasks/${x.id}/complete`, { data }));
  await t.settle();
}
export async function decide(t: TestApp, who: Client, requestId: string, yes: boolean, comment = '', data: object = {}): Promise<void> {
  const x = await only(t, who, requestId);
  assert.equal(x.kind, 'approval', x.title);
  await who.post(`/tasks/${x.id}/take`);
  await ok(who.post(`/tasks/${x.id}/decide`, { ok: yes, comment, data }));
  await t.settle();
}

/** Отправить файл, как это делает форма в браузере. */
export async function send(t: TestApp, who: Client, url: string, name: string, content: string | Uint8Array): Promise<Reply> {
  const form = new FormData();
  form.append('file', new Blob([content as never]), name);
  const r = new Response(form);
  const x = await t.app.inject({ method: 'POST', url: `/api${url}`, headers: { cookie: who.cookie, 'x-crm': '1', 'content-type': r.headers.get('content-type')! }, payload: Buffer.from(await r.arrayBuffer()) });
  return { status: x.statusCode, body: x.json() };
}
export async function until<T>(what: string, seconds: number, look: () => Promise<T | null | undefined | false>): Promise<T> {
  for (const stop = Date.now() + seconds * 1000; Date.now() < stop; await sleep(50)) {
    const x = await look();
    if (x) return x;
  }
  assert.fail(`Не дождались: ${what}`);
}

/** Номера чужого по видам: base, row, request… Вид all подставляется везде. */
export type Known = Record<string, string[]>;
/** Какой вид записи ждёт адрес. Чего здесь нет, туда идут все номера. */
const KINDS: [RegExp, string[]][] = [
  [/\/users\/:|\/people\/:|\/seen\/|\/portal-clients/, ['user', 'row']], [/\/roles\/:/, ['role']], [/\/teams\/:/, ['team']], [/\/bases\/:|\/fields\/:|\/views\/:|\/doubles/, ['base', 'field']], [/\/rows\/:/, ['row']],
  [/\/requests?\/:|\/watch\/drafts/, ['request', 'task']], [/\/tasks\/:/, ['task']], [/\/processes\/:|\/watch\/rules/, ['process']], [/\/kinds\/:/, ['kind']], [/\/chats\/:|\/messages\/:/, ['chat']], [/\/news\/:/, ['news']],
  [/\/reports\/:/, ['report']], [/\/sections\/:/, ['section']], [/\/finance\/payrolls|\/finance\/months/, ['month', 'user']], [/\/finance\//, ['money', 'user']],
  [/\/(papers|documents|calculators|webhooks|connections|modules|mail|telegram|inbox|keys|agents|motivation|shifts|time|copy|imports|issued|knowledge|guard|config|system|wishes|learning|consents|password-slips|answer|hook|drafts|comments|files|secrets)\b/, ['user', 'request']],
];
export const idsFor = (url: string, known: Known): string[] => {
  const kinds = KINDS.find(([like]) => like.test(url))?.[1];
  return [...new Set([...(known.all ?? []), ...(kinds && !known.all ? kinds.flatMap((k) => known[k] ?? []) : known.all ? [] : Object.values(known).flat())])];
};
/** Все адреса чтения, какие есть у сервера, с подставленными номерами: так смотрит тот, кто подсмотрел чужую ссылку. */
export async function everyPage(t: TestApp, who: Client, known: Known | string[], look: (url: string, status: number, body: string) => void): Promise<{ asked: number; answered: number }> {
  const urls = new Set<string>();
  for (const r of routesOf(t)) {
    // Поток обновлений не кончается, а страницы для людей снаружи открываются своим ключом, а не входом.
    if (r.method !== 'GET' || !r.url.startsWith('/api/') || /\/stream|\*|\/x\/|\/start\/|\/portal|\/site|oauth/.test(r.url)) continue;
    const params = r.url.match(/:[A-Za-z]+/g) ?? [];
    if (!params.length) urls.add(r.url);
    else for (const id of Array.isArray(known) ? known : idsFor(r.url, known)) urls.add(params.reduce((url, p) => url.replace(p, id), r.url));
  }
  let answered = 0;
  for (const url of urls) {
    const x = await t.app.inject({ url, headers: { cookie: who.cookie } });
    if (x.statusCode === 200) answered++;
    look(url, x.statusCode, x.body);
  }
  return { asked: urls.size, answered };
}
