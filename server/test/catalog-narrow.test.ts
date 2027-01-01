// Каталог у компании, чьи базы названы так же, но в каждой по одному полю: любой процесс создаётся и проходит проверку, а недостающее добавляется.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { ConfigDoc } from '@crm/shared/config/doc';
import { listOf, plan, stand, awake } from './catalog-kit.ts';
import { install } from './config-kit.ts';
import type { TestApp } from './helpers.ts';

const one = (name: string, field: string) => ({ name, fields: { [field]: { name: 'Название', type: 'text' } } });
const OWN: ConfigDoc = { version: 1, name: 'Своя', parts: { bases: { u1: one('Услуги', 'u_name'), g1: one('Товары', 'g_name'), c1: one('Клиенты', 'c_name'), p1: one('Оплаты', 'p_name'), r1: one('Что сдаём', 'r_name') } } };
let t: TestApp;
before(async () => { t = await stand(); await install(t, { doc: OWN }); });

test('каждый процесс создаётся рядом со своими базами из одного поля', { timeout: 900_000 }, async (c) => {
  for (const { id } of await listOf(t)) {
    await awake(t);
    await c.test(id, async () => {
      const p = await plan(t.admin, id);
      assert.deepEqual(p.plan.problems.map((x) => x.text), []);
    });
  }
});
