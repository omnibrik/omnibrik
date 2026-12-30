// Кто строит базы, но не видит личное и скрытое, не открывает их себе сам: ни отметкой поля, ни сменой типа, ни формулой.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NOBODY } from './guard-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let base: string;
let row: string;
let u: Client;
const f: Record<string, string> = {};
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const first = async (id: string) => (await t.sql`select id from fields where base_id = ${id} order by position limit 1`)[0].id as string;
before(async () => {
  t = await testApp();
  base = ok(await t.admin.post('/bases', { name: 'Клиенты проверки' })).id;
  for (const [key, body] of Object.entries({
    personal: { name: 'Адрес', type: 'text', personal: true }, phone: { name: 'Телефон', type: 'phone', mask: 4 }, hidden: { name: 'Оценка', type: 'text' },
  })) f[key] = ok(await t.admin.post(`/bases/${base}/fields`, body)).id;
  f.name = await first(base);
  row = ok(await t.admin.post(`/bases/${base}/rows`, { data: { [f.name]: 'Анна', [f.personal]: 'слово-личное', [f.phone]: '+12025550147', [f.hidden]: 'слово-закрытое' } })).row.id;
  const [r] = await t.sql<{ id: string }[]>`insert into roles (name) values ('Строитель баз') returning id`;
  for (const g of [{ object: 'cap', id: 'bases', rights: true }, { object: 'cap', id: 'settings', rights: true }, { object: 'base', id: '*', rights: NOBODY }, { object: 'base', id: base, rights: { ...NOBODY, hidden: [f.hidden] } }]) {
    await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, ${g.object}, ${g.id}, ${t.sql.json(g.rights as never)})`;
  }
  u = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${u.id}, ${r.id})`;
});
after(() => t.close());

const seen = async () => JSON.stringify([ok(await u.get(`/rows/${row}`)), ok(await u.post(`/bases/${base}/query`, {}))]);
test('личное и закрытое поле не открыть себе отметкой и сменой типа', async () => {
  assert.doesNotMatch(await seen(), /слово-|5550147/);
  for (const [name, r] of [
    ['снять отметку', await u.patch(`/fields/${f.personal}`, { personal: false })],
    ['сменить тип', await u.post(`/fields/${f.personal}/convert`, { type: 'long', personal: false, apply: true })],
    ['посмотреть, что потеряется', await u.post(`/fields/${f.personal}/convert`, { type: 'number' })],
    ['то же у закрытого роли', await u.post(`/fields/${f.hidden}/convert`, { type: 'number' })],
    ['ошибки разбора', await Promise.all(['list', 'user', 'link', 'date'].flatMap((type) => [f.personal, f.phone, f.hidden].map((x) => u.post(`/fields/${x}/convert`, { type, options: [{ label: 'А' }], linkBaseId: base }))))],
    ['варианты из значений', await u.post(`/fields/${f.hidden}/convert`, { type: 'list', options: [], autoOptions: true })],
    ['название строки', await u.patch(`/bases/${base}`, { titleField: f.personal })],
    ['документ настройки', await (async () => {
      const doc = ok(await t.admin.post('/config/export', { pick: ['bases'] }));
      const [key, own] = Object.entries(doc.parts.bases as Record<string, any>).find(([, x]) => x.name === 'Клиенты проверки')!;
      const [id] = Object.entries(own.fields as Record<string, any>).find(([, x]) => x.name === 'Адрес')!;
      const edit = { version: doc.version, parts: { bases: { [key]: { fields: { [id]: { personal: false } } } } } };
      const plan = ok(await u.post('/config/plan', { doc: edit }));
      return u.post('/config/apply', { doc: edit, stamp: plan.stamp });
    })()],
  ] as const) {
    assert.doesNotMatch(JSON.stringify(r), /слово-|5550147/, `${name}: ${JSON.stringify(r)}`);
    assert.doesNotMatch(await seen(), /слово-|5550147/, name);
  }
});
test('новые поля поверх скрытого и личного тоже скрыты', async () => {
  for (const id of [f.personal, f.phone, f.hidden]) await u.post(`/bases/${base}/fields`, { name: `Копия ${id}`, type: 'formula', expr: `{${id}}`, resultType: 'text' });
  const other = ok(await u.post('/bases', { name: 'Рядом' })).id;
  const link = ok(await u.post(`/bases/${other}/fields`, { name: 'Клиент', type: 'link', linkBaseId: base })).id;
  const own = ok(await u.post(`/bases/${other}/rows`, { data: { [await first(other)]: 'Строка', [link]: [row] } })).row.id;
  for (const id of [f.personal, f.phone, f.hidden]) await u.post(`/bases/${other}/fields`, { name: `Оттуда ${id}`, type: 'lookup', via: link, of: id });
  const text = `${await seen()}${JSON.stringify(ok(await u.get(`/rows/${own}`)))}`;
  assert.doesNotMatch(text, /слово-|5550147/);
  // Личное поле может снять тот, кто его видит.
  ok(await t.admin.patch(`/fields/${f.personal}`, { personal: false }));
  // Примеры того, что не перенесётся, видит тот, кто видит само поле.
  assert.equal(ok(await u.post(`/fields/${f.personal}/convert`, { type: 'number' })).samples[0].from, 'слово-личное');
});
