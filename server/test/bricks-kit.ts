// Общее для тестов новых шагов: своя база, процесс через обычную публикацию и ожидание фоновой работы.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { everything, type FieldDef, type Filter, type RowData } from '@crm/shared/fields';
import { emptyDef, type EachStep, type ProcessDef, type Step } from '@crm/shared/process';
import type { RequestDetail } from '@crm/shared/runtime';
// Стенд подключается первым: он загружает модули сервера в том же порядке, что и сам сервер.
import type { Client, TestApp } from './helpers.ts';
import './helpers.ts';
import { channelsIdle } from '../src/core/channels.ts';
import { drain, runTicks } from '../src/core/events.ts';
import { eachIdle } from '../src/modules/engine/each.ts';
import { httpIdle } from '../src/modules/engine/http.ts';

export { testApp, type Client, type TestApp } from './helpers.ts';

export const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
export const when = (field: string, op: string, value?: unknown): Filter => ({ match: 'all', items: [{ id: 'c', field, op, value } as never] });

let n = 0;
/** База с полями. Ключи в fields это названия, в ответе по ним лежат id. */
export async function makeBase<K extends string>(t: TestApp, fields: Record<K, Omit<FieldDef, 'id' | 'name'>>): Promise<{ id: string; f: Record<K, string>; add: (data: Partial<Record<K, unknown>>, extra?: object) => Promise<string>; row: (id: string) => Promise<Record<K, unknown>> }> {
  const { id } = await ok(t.admin.post('/bases', { name: `База ${++n}` }));
  const f = {} as Record<K, string>;
  for (const [name, x] of Object.entries(fields) as [K, Omit<FieldDef, 'id' | 'name'>][]) f[name] = (await ok(t.admin.post(`/bases/${id}/fields`, { name, ...x, ...(x.currencyField ? { currencyField: f[x.currencyField as K] } : {}) }))).id;
  const [title] = await t.sql<{ id: string }[]>`select id from fields where base_id = ${id} and name = 'Название'`;
  await ok(t.admin.del(`/fields/${title.id}`));
  return {
    id, f,
    add: async (data, extra = {}) => (await ok(t.admin.post(`/bases/${id}/rows`, { data: Object.fromEntries(Object.entries(data).map(([k, v]) => [f[k as K], v])), ...extra }))).row.id,
    row: async (rowId) => {
      const [r] = await t.sql<{ data: RowData }[]>`select data from rows where id = ${rowId}`;
      return Object.fromEntries(Object.entries(f).map(([k, x]) => [k, r.data[x as string]])) as Record<K, unknown>;
    },
  };
}

/** Правка строки обычным запросом, как с экрана. */
export async function edit(t: TestApp, rowId: string, data: object): Promise<{ status: number; body: any }> {
  const [{ version }] = await t.sql<{ version: number }[]>`select version from rows where id = ${rowId}`;
  return t.admin.patch(`/rows/${rowId}`, { data, version });
}

/** issues: замечания, с которыми процесс не публикуется, строками «шаг: текст». */
export async function draft(t: TestApp, def: Partial<ProcessDef>): Promise<{ id: string; issues: () => Promise<string> }> {
  const kindId = (await t.sql<{ id: string }[]>`select id from process_kinds order by position limit 1`)[0].id;
  const { id } = await ok(t.admin.post('/processes', { kindId, name: `Проверка ${++n}`, def: { ...emptyDef(), ...def } }));
  return { id, issues: async () => Object.entries((await t.admin.post(`/processes/${id}/publish`, { rev: 1 })).body.error?.fields ?? {}).map(([step, text]) => `${step}: ${text}`).join('\n') };
}
export async function publish(t: TestApp, def: Partial<ProcessDef>): Promise<string> {
  const { id } = await draft(t, def);
  const done = await t.admin.post(`/processes/${id}/publish`, { rev: 1 });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  await drain(t.sql);
  return id;
}
export const start = async (u: Client, processId: string, body: object = {}): Promise<string> => (await ok(u.post(`/processes/${processId}/start`, { data: {}, ...body }))).requestId;
export const view = async (t: TestApp, requestId: string): Promise<RequestDetail> => ok(t.admin.get(`/requests/${requestId}`));

/** Один оборот сервера: события, таймеры и начатая в фоне работа. */
export async function turn(t: TestApp): Promise<void> {
  await drain(t.sql);
  await runTicks(t.sql);
  await eachIdle();
  await httpIdle();
  await channelsIdle();
}
/** Крутит сервер, пока не выполнится условие. */
export async function until(t: TestApp, what: string, done: () => Promise<boolean>, turns = 200): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await turn(t);
    if (await done()) return;
    await sleep(5);
  }
  assert.fail(`Не дождались: ${what}`);
}
export const finished = (t: TestApp, requestId: string): Promise<void> => until(t, 'заявка закончилась', async () => !['active'].includes((await t.sql`select status from requests where id = ${requestId}`)[0].status));

export const each = (o: Partial<EachStep> & { id: string; baseId: string; steps: Step[] }): EachStep => {
  const { steps, ...rest } = o;
  return { kind: 'each', filter: everything, order: 'old', limit: 10_000, sum: null, branches: [{ id: `${o.id}_b`, label: 'С каждой строкой', rule: null, steps }], ...rest };
};
