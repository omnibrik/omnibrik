// Пределы просмотров и скрытые номера нельзя обойти: ни через историю и пустую правку, ни подбором целых значений.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NOBODY } from './guard-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import type { BaseGrant } from '@crm/shared/rights';

let t: TestApp;
let base: string;
const rows: string[] = [];
let n = 0;
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
async function person(rights: Partial<BaseGrant>): Promise<Client> {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (name) values (${`Проверка ${++n}`}) returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'base', ${base}, ${t.sql.json({ ...NOBODY, ...rights } as never)})`;
  const c = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${r.id})`;
  return c;
}
before(async () => {
  t = await testApp();
  [{ id: base }] = await t.sql<{ id: string }[]>`insert into bases (name) values ('Клиенты проверки') returning id`;
  for (const [id, name, type, config] of [['a_name', 'Имя', 'text', {}], ['a_phone', 'Телефон', 'phone', { mask: 4 }]] as const) await t.sql`insert into fields (id, base_id, name, type, config) values (${id}, ${base}, ${name}, ${type}, ${t.sql.json(config)})`;
  await t.sql`update bases set title_field = 'a_name' where id = ${base}`;
  for (let i = 1; i <= 4; i++) rows.push(ok(await t.admin.post(`/bases/${base}/rows`, { data: { a_name: `Клиент ${i}`, a_phone: `+1202555014${i}` } })).row.id);
});
after(() => t.close());

test('история строки и пустая правка считаются как карточка', async () => {
  const u = await person({ limits: { card: { hour: 1, day: 1 } } });
  ok(await u.get(`/rows/${rows[0]}`));
  assert.equal((await u.get(`/rows/${rows[1]}`)).status, 429);
  const history = await u.get(`/rows/${rows[1]}/history`);
  assert.equal(history.status, 429, `история показала: ${JSON.stringify(history.body).slice(0, 200)}`);
  const patch = await u.patch(`/rows/${rows[1]}`, { version: 1, data: {} });
  assert.equal(patch.status, 429, `пустая правка показала: ${JSON.stringify(patch.body).slice(0, 200)}`);
  // Открытую карточку по-прежнему можно и менять, и смотреть её историю.
  ok(await u.patch(`/rows/${rows[0]}`, { version: 1, data: { a_name: 'Клиент первый' } }));
  ok(await u.get(`/rows/${rows[0]}/history`));
});
test('строку, которая была в списке, можно править и после предела карточек', async () => {
  const u = await person({ limits: { card: { hour: 1, day: 1 } } });
  ok(await u.get(`/rows/${rows[0]}`));
  ok(await u.post(`/bases/${base}/query`, {}));
  const [{ version }] = await t.sql<{ version: number }[]>`select version from rows where id = ${rows[2]}`;
  ok(await u.patch(`/rows/${rows[2]}`, { version, data: { a_name: 'Клиент третий' } }));
});

const eq = (value: string) => ({ id: '', field: 'a_phone', op: 'eq', value });
/** Номера, в которых неизвестны только закрытые знаки. */
const guesses = (from: number, count: number) => Array.from({ length: count }, (_, i) => `+1${String(from + i).padStart(6, '0')}0142`);
const groups = (list: string[]) => ({ match: 'any', items: Array.from({ length: Math.ceil(list.length / 50) }, (_, i) => ({ match: 'any', items: list.slice(i * 50, i * 50 + 50).map(eq) })) });
test('закрытый номер не подобрать перебором целых значений', async () => {
  const u = await person({});
  const seen = ok(await u.post(`/bases/${base}/query`, {}));
  assert.ok(!JSON.stringify(seen).includes('2025550142'));
  // Найти клиента по полному номеру можно: его и так знают.
  assert.equal(ok(await u.post(`/bases/${base}/query`, { filter: { match: 'all', items: [eq('+12025550142')] } })).rows.length, 1);
  assert.equal(ok(await u.post(`/bases/${base}/query`, { search: '+12025550142' })).rows.length, 1);
  const many = groups(guesses(202555 - 1000, 2000));
  for (const url of [`/bases/${base}/query`, `/bases/${base}/ids`]) assert.equal((await u.post(url, { filter: many })).status, 400, url);
  assert.equal((await u.post(`/bases/${base}/query`, { filter: { match: 'all', items: [{ id: '', field: 'a_phone', op: 'in', value: guesses(202500, 100) }] } })).status, 400, 'список в одном условии');
  // Понемногу тоже: дальше предел за час.
  let asked = 0;
  for (; asked < 1000; asked += 20) if ((await u.post(`/bases/${base}/query`, { filter: groups(guesses(300000 + asked, 20)) })).status === 429) break;
  assert.ok(asked > 100 && asked < 400, `остановили после ${asked}`);
  assert.equal((await u.post(`/bases/${base}/query`, { search: '+12025550143' })).status, 429, 'поиск считается вместе с условиями');
  // Обычная работа с базой при этом продолжается.
  ok(await u.post(`/bases/${base}/query`, { search: 'Клиент' }));
});
test('кому открыто скрытое, того перебор не касается', async () => {
  const u = await person({ reveal: 'all' });
  ok(await u.post(`/bases/${base}/query`, { filter: groups(guesses(400000, 300)) }));
});
test('запрет повторов не подсказывает скрытый номер без конца', async () => {
  await t.sql`update fields set is_unique = true where id = 'a_phone' and base_id = ${base}`;
  const [u, open] = [await person({ create: true, edit: 'own' }), await person({ create: true, edit: 'own', reveal: 'all' })];
  const mine = async (c: Client, phone: string) => {
    const r = ok(await c.post(`/bases/${base}/rows`, { data: { a_name: 'Свой клиент', a_phone: phone } })).row;
    let [version, tries] = [r.version as number, 0];
    for (; tries < 260; tries++) {
      const x = await c.patch(`/rows/${r.id}`, { version, data: { a_phone: `+1202555${String(2000 + tries)}` } });
      if (x.status === 429) break;
      if (x.status === 200) version = x.body.row.version;
    }
    // Остальное в своей строке человек меняет и дальше.
    ok(await c.patch(`/rows/${r.id}`, { version, data: { a_name: 'Другое имя' } }));
    return tries;
  };
  const tries = await mine(u, '+12025559001');
  assert.ok(tries > 100 && tries < 260, `остановили после ${tries}`);
  assert.equal((await u.post(`/bases/${base}/rows`, { data: { a_name: 'Ещё', a_phone: '+12025550142' } })).status, 429, 'новая строка считается вместе с правками');
  assert.equal(await mine(open, '+12025559002'), 260, 'кому открыто скрытое, того это не касается');
});
