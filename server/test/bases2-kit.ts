// Общее для проверок сводных полей, дублей и календаря: базы, строки и права коротко.
import assert from 'node:assert/strict';
import { ratesChanged } from '../src/core/rates.ts';
import type { Client, Reply, TestApp } from './helpers.ts';

export const ok = <T extends Reply>(r: T): T['body'] => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
export const where = (field: string, op: string, value?: unknown) => ({ match: 'all', items: [{ id: '1', field, op, ...(value === undefined ? {} : { value }) }] });

export interface Made {
  id: string;
  /** id полей по названиям. */
  f: Record<string, string>;
}
export function kit(t: TestApp) {
  const addField = async (base: Made, body: { name: string; type: string; [k: string]: unknown }): Promise<string> => (base.f[body.name] = ok(await t.admin.post(`/bases/${base.id}/fields`, body)).id);
  return {
    addField,
    base: async (name: string, fields: { name: string; type: string; [k: string]: unknown }[]): Promise<Made> => {
      const { id } = ok(await t.admin.post('/bases', { name }));
      const made: Made = { id, f: { Название: ok(await t.admin.get(`/bases/${id}`)).titleField } };
      for (const x of fields) await addField(made, x);
      return made;
    },
    /** Значения по названиям полей. */
    add: async (c: Client, base: Made, data: Record<string, unknown>) => ok(await c.post(`/bases/${base.id}/rows`, { data: named(base, { Название: 'Строка', ...data }) })).row as { id: string; no: number; version: number; data: Record<string, any> },
    edit: async (c: Client, base: Made, id: string, data: Record<string, unknown>) => {
      const { row } = ok(await c.get(`/rows/${id}`));
      return ok(await c.patch(`/rows/${id}`, { version: row.version, data: named(base, data) })).row;
    },
    value: async (c: Client, base: Made, id: string, field: string) => ok(await c.get(`/rows/${id}`)).row.data[base.f[field]],
    grant: async (role: string, base: string, rights: object) =>
      ok(await t.admin.put('/grants', { roleId: await t.id('roles', role), object: 'base', objectId: base, rights: { view: 'none', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [], ...rights } })),
    currency: async (main: string, rates: Record<string, number> = {}) => {
      await t.sql`insert into settings (key, value) values ('currency', ${t.sql.json(main)}) on conflict (key) do update set value = excluded.value`;
      for (const [code, rate] of Object.entries(rates)) await t.sql`insert into rates (set_id, code, rate) select id, ${code}, ${rate} from rate_sets where key = 'main'`;
      await t.sql.begin((tx) => ratesChanged(tx));
      await t.settle();
    },
  };
}
const named = (base: Made, data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).map(([k, v]) => [base.f[k] ?? assert.fail(`Нет поля «${k}»`), v]));
