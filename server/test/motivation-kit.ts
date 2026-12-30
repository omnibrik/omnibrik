// Общее для тестов мотивации: короткий процесс «сделка», правило и закрытие заявки.
import assert from 'node:assert/strict';
import { emptyDef, type ProcessDef } from '@crm/shared/process';
import type { TaskCard } from '@crm/shared/runtime';
import type { Client, TestApp } from './helpers.ts';

export const ok = <T>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
/** Сделка: сумма в выбранной валюте, одна задача запустившему. */
export const DEAL: Partial<ProcessDef> = {
  title: 'Сделка {{data.sum}}',
  form: [
    { id: 'cur', name: 'Валюта', type: 'currency' }, { id: 'sum', name: 'Сумма сделки', type: 'money', currencyField: 'cur' },
    { id: 'size', name: 'Размер', type: 'list', options: [{ id: 'big', label: 'Крупная' }, { id: 'small', label: 'Мелкая' }] },
  ],
  steps: [{ id: 'do', kind: 'task', who: { kind: 'starter' }, action: 'проводит сделку', form: [], due: null, late: 'remind', watchers: [] }],
};
export async function publish(t: TestApp, name: string, def: Partial<ProcessDef>, kind = 'p2p'): Promise<string> {
  const full = { ...emptyDef(), ...def };
  const [p] = await t.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published) values (${await t.id('process_kinds', kind)}, ${name}, ${t.sql.json(full as never)}, 1) returning id`;
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, ${name}, ${t.sql.json(full as never)})`;
  return p.id;
}
export async function start(u: Client, processId: string, data: object = {}): Promise<string> {
  return ok(await u.post(`/processes/${processId}/start`, { data })).requestId;
}
export async function finish(u: Client, requestId: string): Promise<void> {
  const task = ok(await u.get<TaskCard[]>('/tasks')).find((x) => x.requestId === requestId)!;
  ok(await u.post(`/tasks/${task.id}/complete`, { data: {} }));
}
/** Запустить и сразу закрыть. */
export async function close(t: TestApp, u: Client, processId: string, data: object = {}): Promise<string> {
  const id = await start(u, processId, data);
  await finish(u, id);
  await t.settle();
  return id;
}
export const rowsOf = async (t: TestApp, requestId: string) => t.sql`select c.*, a.amount as accrued, a.currency as accrued_in, a.date as accrued_on, a.kind from commissions c left join accruals a on a.id = c.accrual_id where c.request_id = ${requestId} order by c.id`;
