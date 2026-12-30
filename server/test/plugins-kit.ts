// Общее для тестов модулей: короткий файл модуля, установка, ожидание работы и местные серверы вместо чужих.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { root } from '../src/config.ts';
import { drain, runTicks } from '../src/core/events.ts';
import { buildModule } from '../src/modules/plugins/cli.ts';
import { runsIdle } from '../src/modules/plugins/runner.ts';
import { stepQueue } from '../src/modules/plugins/steps.ts';
import { closeSandbox } from '../src/modules/engine/code/sandbox.ts';
import type { Client, TestApp } from './helpers.ts';

export { testApp, type Client, type TestApp } from './helpers.ts';
export { json, serve, type Stub } from './connections-kit.ts';

export const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.equal(status, 200, JSON.stringify(body));
  return body;
};
export const fails = async (r: Promise<{ status: number; body: any }>, status: number, text?: RegExp): Promise<any> => {
  const x = await r;
  assert.equal(x.status, status, JSON.stringify(x.body));
  if (text) assert.match(x.body.error.message, text);
  return x.body.error;
};

/** Наименьший модуль, который проходит проверку. */
export const file = (more: Record<string, unknown> = {}): Record<string, unknown> => ({ format: 1, id: 'test.one', name: 'Проба', about: 'Модуль для проверки', version: '1.0.0', author: { name: 'Автор' }, crm: '0.1.0', ...more });
export const right = (scope: string, level: string, of = 'all') => ({ scope, level, of, why: 'Для проверки' });
export const example = (name: string): Promise<Record<string, unknown>> => buildModule(resolve(root, 'examples/modules', name));

export async function put(t: TestApp, f: Record<string, unknown>, more: object = {}, who: Client = t.admin): Promise<any> {
  const p = await ok(who.post('/modules/preview', { file: f, ...more }));
  assert.deepEqual(p.problems, [], JSON.stringify(p.problems));
  await ok(who.post('/modules', { file: f, stamp: p.stamp, consent: true, ...more }));
  return p;
}
/** Дождаться событий, очереди модулей и их шагов. */
export async function work(t: TestApp): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await drain(t.sql);
    await runTicks(t.sql);
    await Promise.all([runsIdle(), stepQueue.idle()]);
  }
  await drain(t.sql);
}
export const runs = async (t: TestApp, id: string): Promise<any[]> => (await ok(t.admin.get(`/modules/${id}/runs`))).items;
export async function done(t: TestApp): Promise<void> {
  await t.close();
  await closeSandbox();
}
