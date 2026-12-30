// Операция ключа или агента открывает только тот адрес, который в ней написан, что бы ни прислали в её полях.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { z } from 'zod';
import type { KeyRights } from '@crm/shared/operations';
import { loadUser } from '../src/core/access.ts';
import { registerOperation, runOperation, type Caller } from '../src/core/operations.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let caller: Caller;
registerOperation({
  id: 'audit.open', title: 'Проверка', about: 'Подставляет присланное в адрес', scope: 'bases', kind: 'read',
  input: z.object({ id: z.string() }), example: { id: 'x' }, output: z.object({ answer: z.unknown() }),
  run: async (q, ctx) => ({ answer: await ctx.call('GET', `/bases/${q.id}`) }),
});
before(async () => {
  t = await testApp();
  const user = await loadUser(t.sql, t.admin.id);
  const rights: KeyRights = { scopes: { bases: { '*': 'read' } }, extras: [] };
  caller = { user: user!, rights, via: { kind: 'key', id: t.admin.id, name: 'Проверка' } };
});
after(() => t.close());

test('из поля операции не выйти на соседний адрес', async () => {
  const base = await t.id('bases', 'services');
  const { output } = await runOperation(t.app, caller, 'audit.open', { id: base });
  assert.ok(output.answer, 'свой адрес работает');
  for (const id of ['../keys', '%2e%2e/keys', '..%2fkeys', './../keys', `${base}/../../keys`, '.%2E/keys', '..\\keys', '../keys?x=1', '../me#']) {
    const r = await runOperation(t.app, caller, 'audit.open', { id }).then((x) => JSON.stringify(x.output), (e: { status?: number; message: string }) => e);
    assert.ok(typeof r === 'object' && (r.status === 404 || r.status === 400), `${id}: ${typeof r === 'string' ? r.slice(0, 120) : `${r.status} ${r.message}`}`);
  }
});
