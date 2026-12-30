// Скорость сводных полей и поиска похожих на 100 000 строк. Числа печатаются для отчёта.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { kit, ok, where, type Made } from './bases2-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

const ROWS = 100_000;
let t: TestApp;
let k: ReturnType<typeof kit>;
let people: Made;
let orders: Made;
const said: string[] = [];
const say = (name: string, ms: number[]) => void (said.push(`${name}: ${ms.map((x) => Math.round(x)).join(', ')} мс`), console.log(said.at(-1)));
const took = async <T>(run: () => Promise<T>): Promise<[number, T]> => {
  const from = performance.now();
  const r = await run();
  return [performance.now() - from, r];
};
before(async () => {
  t = await testApp();
  k = kit(t);
  await k.currency('USD');
  ok(await t.admin.put('/choices/phoneCountry', { value: 'GB' }));
  people = await k.base('Клиенты', [{ name: 'Телефон', type: 'phone' }, { name: 'Город', type: 'text' }]);
  orders = await k.base('Заказы', [{ name: 'Клиент', type: 'link', linkBaseId: people.id }, { name: 'Сумма', type: 'money', currency: 'USD' }, { name: 'Оплачен', type: 'bool' }]);
  // У каждого сотого клиента есть близнец с тем же телефоном в другой записи.
  await t.sql`insert into rows (base_id, no, owner_id, data) select ${people.id}, n, ${t.admin.id}, jsonb_build_object(${people.f['Название']}::text, 'Клиент ' || n, ${people.f['Город']}::text, 'Город ' || n % 50,
    ${people.f['Телефон']}::text, case when n % 100 = 0 then '0 (207) ' || lpad((n - 1)::text, 7, '0') else '+44207' || lpad(n::text, 7, '0') end) from generate_series(1, ${ROWS}::int) n`;
  await t.sql`insert into rows (base_id, no, owner_id, data) select ${orders.id}, n, ${t.admin.id}, jsonb_build_object(${orders.f['Название']}::text, 'Заказ ' || n, ${orders.f['Клиент']}::text, jsonb_build_array(c.id),
    ${orders.f['Сумма']}::text, n % 9000, ${orders.f['Оплачен']}::text, n % 3 > 0) from generate_series(1, ${ROWS}::int) n join rows c on c.base_id = ${people.id} and c.no = 1 + n * 7919 % ${ROWS / 2}`;
  await t.sql`update bases set next_no = ${ROWS + 1} where id = any(${[people.id, orders.id]})`;
  await t.sql`analyze rows`;
});
after(() => t.close());

test('таблица на 100 000 строк с двумя сводными полями открывается быстрее секунды', async () => {
  const paid = where(orders.f['Оплачен'], 'eq', true);
  say('новое сводное поле, все строки посчитаны', [(await took(async () => {
    await k.addField(people, { name: 'Куплено', type: 'rollup', via: orders.f['Клиент'], back: true, op: 'sum', of: orders.f['Сумма'], where: paid });
    await t.settle();
  }))[0]]);
  await k.addField(people, { name: 'Заказов', type: 'rollup', via: orders.f['Клиент'], back: true, op: 'count' });
  say('новое поле из связанной строки', [(await took(async () => {
    await k.addField(orders, { name: 'Телефон клиента', type: 'lookup', via: orders.f['Клиент'], of: people.f['Телефон'] });
    await t.settle();
  }))[0]]);
  await t.sql`vacuum analyze rows`;

  const [sum, count, phone] = [people.f['Куплено'], people.f['Заказов'], orders.f['Телефон клиента']];
  const cases: [string, Made, object][] = [
    ['клиенты: открытие', people, {}],
    ['клиенты: порядок по сумме', people, { sort: [{ field: sum, desc: true }] }],
    ['клиенты: условие по количеству', people, { filter: where(count, 'gte', 2), sort: [{ field: sum }] }],
    ['заказы: открытие', orders, {}],
    ['заказы: порядок по телефону клиента', orders, { sort: [{ field: phone }] }],
    ['заказы: поиск по телефону клиента', orders, { search: '0000124' }],
  ];
  for (const [name, base, body] of cases) {
    const times: number[] = [];
    for (let i = 0; i < 3; i++) times.push((await took(async () => ok(await t.admin.post(`/bases/${base.id}/query`, body))))[0]);
    say(name, times);
    assert.ok(Math.max(...times) < 1000, name);
  }
  // Второй способ, от которого отказались: считать при чтении. Порядок по сумме требует посчитать её у всех строк.
  const live = () => t.sql`select r.id from rows r left join (select x.id, sum((o.data ->> ${orders.f['Сумма']})::numeric) as total from rows o, jsonb_array_elements_text(o.data -> ${orders.f['Клиент']}) x(id)
    where o.base_id = ${orders.id} and o.deleted_at is null and (o.data ->> ${orders.f['Оплачен']})::boolean group by 1) s on s.id = r.id::text
    where r.base_id = ${people.id} and r.deleted_at is null order by s.total desc nulls last, r.no limit 100`;
  say('для сравнения, порядок по одной сумме со счётом при чтении', [(await took(live))[0], (await took(live))[0]]);
  // Правка одной связанной строки доходит до сводного поля.
  const [o] = await t.sql<{ id: string; client: string }[]>`select id, data -> ${orders.f['Клиент']} ->> 0 as client from rows where base_id = ${orders.id} and no = 3001`;
  const before = await k.value(t.admin, people, o.client, 'Куплено');
  const [ms] = await took(async () => {
    await k.edit(t.admin, orders, o.id, { Сумма: 8_000_000, Оплачен: true });
    await t.settle();
  });
  say('правка заказа и пересчёт клиента', [ms]);
  assert.ok((await k.value(t.admin, people, o.client, 'Куплено')) > before);
});

test('похожие на 100 000 строк', async () => {
  const [ms, r] = await took(async () => ok(await t.admin.post(`/data/bases/${people.id}/doubles`, { fields: [people.f['Телефон']] })));
  say('поиск дублей по телефону', [ms]);
  assert.equal(r.total, ROWS / 100);
  const [both] = await took(async () => ok(await t.admin.post(`/data/bases/${people.id}/doubles`, { fields: [people.f['Телефон'], people.f['Название']] })));
  say('поиск дублей по телефону или названию', [both]);
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const [one, x] = await took(async () => ok(await t.admin.post(`/data/bases/${people.id}/similar`, { data: { [people.f['Телефон']]: '+44 207 000 00 99' } })));
    times.push(one);
    assert.equal(x.rows.length, 2);
  }
  say('подсказка при добавлении строки', times);
  assert.ok(Math.max(...times) < 1000 && ms < 10_000);
});
