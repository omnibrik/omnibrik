// Скорость на 100 000 строк: учёт просмотров, скрытая часть и секрет не должны замедлить таблицу. Числа печатаются для отчёта.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NOBODY } from './guard-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

const ROWS = 100_000;
let t: TestApp;
let plain: string;
let covered: string;
before(async () => {
  t = await testApp();
  const make = async (name: string, k: string, phone: object, last: string) => {
    const id = (await t.admin.post('/bases', { name })).body.id as string;
    await t.sql`delete from fields where base_id = ${id}`;
    const field = (key: string, title: string, type: string, config: object, position: number) => t.sql`insert into fields (id, base_id, name, type, config, position) values (${k + key}, ${id}, ${title}, ${type}, ${t.sql.json(config as never)}, ${position})`;
    await field('name', 'Имя', 'text', {}, 1);
    await field('phone', 'Телефон', 'phone', phone, 2);
    await field('sum', 'Сумма', 'number', {}, 3);
    await field('last', 'Доступ', last, {}, 4);
    await t.sql`update bases set title_field = ${`${k}name`}, next_no = ${ROWS + 1} where id = ${id}`;
    await t.sql`insert into rows (base_id, no, owner_id, created_at, data)
      select ${id}, n, ${t.admin.id}, now() - make_interval(secs => n), jsonb_build_object(${`${k}name`}::text, 'Клиент ' || (n * 7919 % 100000), ${`${k}phone`}::text, '+1201' || lpad(n::text, 7, '0'), ${`${k}sum`}::text, n * 31 % 5000,
        ${`${k}last`}::text, case when ${last === 'secret'} then jsonb_build_object('secret', gen_random_uuid()) else to_jsonb('доступ ' || n) end) from generate_series(1, ${ROWS}::int) n`;
    return id;
  };
  plain = await make('Без защиты', 'p_', {}, 'text');
  covered = await make('С защитой', 'c_', { mask: 4 }, 'secret');
  await t.sql`insert into sealed_values (id, field_id, row_id, value, print) select (data -> 'c_last' ->> 'secret')::uuid, 'c_last', id, '\\x00'::bytea, sha256(id::text::bytea) from rows where base_id = ${covered}`;
  await t.sql`analyze rows`;
  await t.sql`analyze sealed_values`;
});
after(() => t.close());

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
/** Запросы к двум базам чередуются: посторонняя нагрузка ложится на обе одинаково. */
async function compare(a: () => Promise<unknown>, b: () => Promise<unknown>, times = 15): Promise<[number, number]> {
  const spent: [number[], number[]] = [[], []];
  for (let i = 0; i < times; i++) {
    for (const [k, run] of [a, b].entries()) {
      const from = performance.now();
      await run();
      spent[k].push(performance.now() - from);
    }
  }
  return [median(spent[0]), median(spent[1])];
}

test('100 000 строк: таблица с пределом, скрытой частью и секретом не медленнее обычной', async () => {
  const [a] = await t.sql<{ id: string }[]>`insert into roles (key, name) values ('free', 'Без предела') returning id`;
  const [b] = await t.sql<{ id: string }[]>`insert into roles (key, name) values ('bound', 'С пределом') returning id`;
  const limits = { list: { hour: 1_000_000, day: 1_000_000 }, card: { day: 1_000_000 }, reveal: { day: 1_000_000 } };
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${a.id}, 'base', ${plain}, ${t.sql.json(NOBODY as never)}), (${b.id}, 'base', ${covered}, ${t.sql.json({ ...NOBODY, limits } as never)})`;
  const free = await t.user({ roles: ['free'] });
  const bound = await t.user({ roles: ['bound'] });
  const ask = (who: Client, base: string, body: (i: number) => object) => {
    let i = 0;
    return async () => {
      const r = await who.post(`/bases/${base}/query`, { limit: 100, ...body(i++) });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    };
  };
  const cases: [string, (k: string) => (i: number) => object, number?][] = [
    ['первая страница', () => () => ({})],
    ['прокрутка, каждый раз новые строки', () => (i) => ({ offset: 1000 + i * 100 })],
    ['порядок по имени', (k) => () => ({ sort: [{ field: `${k}name` }] })],
    ['поиск', () => () => ({ search: 'клиент 999' }), 5],
    ['точный телефон', (k) => (i) => ({ filter: { match: 'all', items: [{ id: 'c', field: `${k}phone`, op: 'eq', value: `+1201${String(i + 1).padStart(7, '0')}` }] } })],
  ];
  for (const [name, body, times] of cases) {
    const [x, y] = await compare(ask(free, plain, body('p_')), ask(bound, covered, body('c_')), times);
    console.log(`${name}: обычная ${x.toFixed(1)} мс, с защитой ${y.toFixed(1)} мс`);
    assert.ok(y < x * 1.3 + 15, `${name}: ${x} и ${y}`);
  }
  const [exact] = await compare(ask(t.admin, covered, () => ({ filter: { match: 'all', items: [{ id: 'c', field: 'c_last', op: 'eq', value: 'нет такого' }] } })), async () => {});
  console.log(`точный секрет: ${exact.toFixed(1)} мс`);
  assert.ok(exact < 300);
  assert.equal((await t.sql`select sum(n)::int as n from view_counts where user_id = ${bound.id} and kind = 'list'`)[0].n, (await t.sql`select count(*)::int as n from view_seen where user_id = ${bound.id}`)[0].n);
});
