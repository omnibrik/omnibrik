// Базы: одинаковые ли условия в таблице и в процессе, смена и удаление полей, корзина, одновременная правка, импорт.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { cleanFilter, everything, opsFor, needsValue, SYSTEM_FIELDS, type Condition, type FieldDef, type Filter, type Json } from '@crm/shared/fields';
import { testFilter } from '@crm/shared/cast';
import { whereSql } from '../src/core/filter-sql.ts';
import { loadFields, toRow } from '../src/core/rows.ts';
import { rowTyped } from '../src/modules/engine/values.ts';
import { convertMinor } from '@crm/shared/money';
import type { Step } from '@crm/shared/process';
import { rateNow, ratesChanged } from '../src/core/rates.ts';
import { testApp, type TestApp, makeBase, ok, publish, start, turn, view, when } from './bricks-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  await t.sql`insert into currencies (code, name, symbol, digits, position) values ('JPY', null, '¥', 0, 9) on conflict do nothing`;
  await t.sql`insert into rates (set_id, code, rate) select s.id, x.code, x.rate from rate_sets s, (values ('EUR', 1.25), ('USDT', 1), ('JPY', 0.01)) x(code, rate) where s.key = 'main'`;
  await t.sql.begin((tx) => ratesChanged(tx));
  await turn(t);
});
const env = { timezone: 'Europe/London', exchange: (v: number, from: string, to: string) => convertMinor(v, from, to, rateNow(from, to)!) };
after(() => t?.close());

test('условие отбирает одни и те же строки в таблице и в процессе', async () => {
  const other = await makeBase(t, { Имя: { type: 'text' } });
  const [l1, l2] = [await other.add({ Имя: 'один' }), await other.add({ Имя: 'два' })];
  const b = await makeBase(t, {
    Текст: { type: 'text' }, Число: { type: 'number' }, Сумма: { type: 'money', currency: 'EUR' }, Валюта: { type: 'currency' }, Своя: { type: 'money', currencyField: 'Валюта' } as never, Да: { type: 'bool' },
    Дата: { type: 'date' }, Время: { type: 'datetime' }, Список: { type: 'list', options: [{ id: 'a', label: 'Новый' }, { id: 'b', label: 'старый' }] }, Много: { type: 'multi', options: [{ id: 'x', label: 'Икс' }, { id: 'y', label: 'Игрек' }] },
    Связь: { type: 'link', linkBaseId: other.id }, Кто: { type: 'user' }, Почта: { type: 'email' },
  });
  await b.add({});
  const [{ id: me }] = await t.sql<{ id: string }[]>`select id from users where id = ${t.admin.id}`;
  const lists = Object.fromEntries((await loadFields(t.sql, b.id)).map((f) => [f.name, f.options?.map((o) => o.id) ?? []]));
  const pick = { Текст: ['Привет', ' привет мир', '10', '9', 'Ёлка', 'ab_c%'], Число: [0, 10, 9.5, -1], Сумма: ['0', '10,5', '100'], Да: [true, false], Дата: ['2026-06-15', '2026-02-28'], Время: ['2026-06-15T12:00:00.000Z', '2026-06-14T23:30:00.000Z'],
    Список: lists.Список, Много: [[lists.Много[0]], lists.Много], Связь: [[l1], [l1, l2]], Кто: [me], Почта: ['Ann@example.com', 'bob@example.com'] } as Record<string, Json[]>;
  for (const [name, values] of Object.entries(pick)) for (const v of values) await b.add({ [name]: v } as never);
  for (const [c, v] of [['USD', '10,5'], ['USDT', '10,5'], ['EUR', '9']]) await b.add({ Валюта: c, Своя: v } as never);
  const fields = await loadFields(t.sql, b.id);
  const rows = (await t.sql`select * from rows where base_id = ${b.id} order by no`).map(toRow);
  const stored = (f: FieldDef): Json[] => [...new Map(rows.map((r) => r.data[f.id]).filter((v) => v !== undefined).map((v) => [JSON.stringify(v), v as Json])).values()];
  const extra: Record<string, Json[]> = { text: ['привет', 'ПРИВЕТ', 'елка', '_', '%'], email: ['ann@example.com'], bool: [true, false], number: [10], list: [], user: [] };
  const wrong: string[] = [];
  let checked = 0;
  for (const f of [...fields, ...SYSTEM_FIELDS.filter((x) => ['@no', '@created', '@owner'].includes(x.id))]) {
    for (const op of opsFor(f)) {
      const list: Json[] = !needsValue(op) ? [null] : f.id === '@no' ? [1, 5] : f.id === '@created' ? [new Date(rows[0].createdAt.getTime() - 60_000).toISOString(), new Date(Date.now() + 60_000).toISOString()] : f.id === '@owner' ? [me] : [...stored(f), ...(extra[f.type] ?? [])];
      for (const v of op === 'in' && list.length > 1 ? [...list, list.slice(0, 2).flat() as Json] : list) {
        const c = { id: 'c', field: f.id, op, ...(needsValue(op) ? { value: v } : {}) } as Condition;
        const filter: Filter = cleanFilter({ match: 'all', items: [c] }, fields);
        if (!filter.items.length) continue;
        const sql = (await t.sql<{ no: number }[]>`select no from rows r where r.base_id = ${b.id} and ${whereSql(t.sql, fields, filter)} order by no`).map((r) => r.no);
        const memory = rows.filter((r) => testFilter(filter, (id) => rowTyped(fields, r, id), (id) => rowTyped(fields, r, id), env)).map((r) => r.no);
        checked++;
        if (sql.join() !== memory.join()) wrong.push(`${f.name} (${f.type}) ${op} ${JSON.stringify(v)}: таблица ${sql} / процесс ${memory}`);
      }
    }
  }
  assert.ok(checked > 100, String(checked));
  assert.deepEqual(wrong, []);
});

const row = async (id: string) => (await t.sql<{ data: Record<string, Json>; version: number; no: number }[]>`select data, version, no from rows where id = ${id}`)[0];
const settle = async () => { for (let i = 0; i < 4; i++) await turn(t); };

test('поле, которое стоит в процессе: удаление называет, где, заявка останавливается с причиной, после возврата идёт дальше', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Кол: { type: 'number' } });
  const p = await publish(t, { steps: [{ id: 'r', kind: 'record', op: 'create', baseId: b.id, target: 'source', filter: everything, set: [{ fieldId: b.f.Имя, value: { value: 'новая' } }, { fieldId: b.f.Кол, value: { value: '3' } }] }] });
  const [{ name }] = await t.sql`select name from processes where id = ${p}`;
  await ok(t.admin.del(`/fields/${b.f.Кол}`));
  assert.deepEqual(await ok(t.admin.get(`/fields/${b.f.Кол}/used`)), [`процесс «${name}»`]);
  assert.deepEqual(await ok(t.admin.get(`/fields/${b.f.Имя}/used`)), [`процесс «${name}»`]);
  const r = await start(t.admin, p);
  assert.match((await view(t, r)).error ?? '', /больше нет поля/);
  assert.equal((await t.sql`select 1 from rows where base_id = ${b.id}`).length, 0, 'половина значений не записалась');
  await ok(t.admin.post(`/fields/${b.f.Кол}/restore`));
  await ok(t.admin.post(`/requests/${r}/retry`, {}));
  assert.equal((await view(t, r)).status, 'done');
  assert.equal((await t.sql`select 1 from rows where base_id = ${b.id}`).length, 1);
});

test('сводные поля и связи по кругу: круг не сохраняется, корзина и возврат строки пересчитывают итог', async () => {
  const clients = await makeBase(t, { Имя: { type: 'text' } });
  const orders = await makeBase(t, { Сумма: { type: 'number' }, Клиент: { type: 'link', linkBaseId: clients.id } });
  const sum = await ok(t.admin.post(`/bases/${clients.id}/fields`, { name: 'Всего', type: 'rollup', via: orders.f.Клиент, back: true, op: 'sum', of: orders.f.Сумма }));
  const looked = await ok(t.admin.post(`/bases/${orders.id}/fields`, { name: 'Итог клиента', type: 'lookup', via: orders.f.Клиент, of: sum.id }));
  // Сумма по заказам, которая зависит от самой себя через «Итог клиента».
  const loop = await t.admin.patch(`/fields/${sum.id}`, { name: 'Всего', of: looked.id });
  assert.equal(loop.status, 400, JSON.stringify(loop.body));
  const c = await clients.add({ Имя: 'Клиент' });
  const [a, b] = [await orders.add({ Сумма: 10, Клиент: [c] }), await orders.add({ Сумма: 5, Клиент: [c] })];
  await settle();
  assert.equal((await row(c)).data[sum.id], 15);
  assert.equal((await row(a)).data[looked.id], 15);
  await ok(t.admin.del(`/rows/${a}`, {}));
  await settle();
  assert.equal((await row(c)).data[sum.id], 5);
  assert.equal((await row(b)).data[looked.id], 5);
  await ok(t.admin.post(`/rows/${a}/restore`, {}));
  await settle();
  assert.equal((await row(c)).data[sum.id], 15);
  // Удалили и вернули саму строку, на которую ссылаются.
  await ok(t.admin.del(`/rows/${c}`, {}));
  await settle();
  assert.equal((await row(b)).data[looked.id], undefined, 'значение из удалённой строки не показывается');
  await ok(t.admin.post(`/rows/${c}/restore`, {}));
  await settle();
  assert.equal((await row(c)).data[sum.id], 15);
  assert.equal((await row(b)).data[looked.id], 15);
});

test('одну строку правят сразу: по версии побеждает один, без версии и пачкой не теряется ничего', async () => {
  const b = await makeBase(t, { А: { type: 'number' }, Б: { type: 'number' }, В: { type: 'text', unique: true } });
  const ids = await Promise.all(Array.from({ length: 30 }, (_, i) => b.add({ А: i, В: `код ${i}` })));
  const { version } = await row(ids[0]);
  const same = await Promise.all(Array.from({ length: 6 }, (_, i) => t.admin.patch(`/rows/${ids[0]}`, { data: { [b.f.А]: 100 + i }, version })));
  assert.deepEqual(same.map((x) => x.status).sort(), [200, 409, 409, 409, 409, 409]);
  const code = await Promise.all(ids.slice(0, 6).map(async (id) => t.admin.patch(`/rows/${id}`, { data: { [b.f.В]: 'один' }, version: (await row(id)).version })));
  assert.equal(code.filter((x) => x.status === 200).length, 1, 'уникальное значение достаётся одной строке');
  // Две пачки идут по одним и тем же строкам в разном порядке.
  const bulk = await Promise.all([ids, ids.toReversed(), ids].map((list, i) => t.admin.post(`/bases/${b.id}/bulk`, { ids: list, action: 'edit', data: { [i % 2 ? b.f.А : b.f.Б]: 7 + i } })));
  assert.deepEqual(bulk.map((x) => x.status), [200, 200, 200], JSON.stringify(bulk.map((x) => x.body)));
  for (const id of ids) { const { data } = await row(id); assert.equal(data[b.f.А], 8); assert.ok([7, 9].includes(data[b.f.Б] as number)); }
});

test('формулы: пустые значения, даты, деньги в разных валютах', async () => {
  const b = await makeBase(t, { Число: { type: 'number' }, Дата: { type: 'date' }, Валюта: { type: 'currency' }, Сумма: { type: 'money', currencyField: 'Валюта' } as never });
  const add = async (name: string, expr: string, extra: object = {}) => (await ok(t.admin.post(`/bases/${b.id}/fields`, { name, type: 'formula', expr, resultType: 'number', ...extra }))).id as string;
  const twice = await add('Вдвое', `{${b.f.Число}} * 2 + 1`);
  const share = await add('Доля', `10 / {${b.f.Число}}`);
  const until_ = await add('Дней', `дней({${b.f.Дата}}; "2026-03-01")`);
  const usd = await add('В долларах', `конвертация({${b.f.Сумма}}; {${b.f.Валюта}}; "USD")`, { resultType: 'money', currency: 'USD' });
  const [empty, full, yen] = [await b.add({}), await b.add({ Число: 4, Дата: '2026-02-28', Валюта: 'EUR', Сумма: '100,50' }), await b.add({ Число: 0, Валюта: 'BTC', Сумма: '1,000001' })];
  const read = async (id: string) => { const { data } = await row(id); return [data[twice], data[share], data[until_], data[usd]]; };
  assert.deepEqual(await read(empty), [1, undefined, undefined, undefined], 'пустое число это ноль, деление на ноль, пустая дата и валюта дают пустое');
  assert.deepEqual(await read(full), [9, 2.5, 1, 12563]);
  assert.deepEqual(await read(yen), [1, undefined, undefined, undefined], 'курса BTC нет');
});

test('смена типа с данными: предпросмотр честный, перенос не теряет обещанного', async () => {
  const b = await makeBase(t, { Поле: { type: 'text' }, Имя: { type: 'text' } });
  const values = ['10', '1 200,5', 'десять', '', '-3'];
  const ids = [];
  for (const v of values) ids.push(await b.add({ Имя: 'x', ...(v ? { Поле: v } : {}) }));
  const seen = await ok(t.admin.post(`/fields/${b.f.Поле}/convert`, { type: 'number' }));
  assert.equal(seen.lost, 1, JSON.stringify(seen));
  assert.equal((await row(ids[0])).data[b.f.Поле], '10', 'предпросмотр ничего не меняет');
  const early = await t.admin.post(`/fields/${b.f.Поле}/convert`, { type: 'number', apply: true, lost: 0 });
  assert.equal(early.status, 409);
  await ok(t.admin.post(`/fields/${b.f.Поле}/convert`, { type: 'number', apply: true, lost: 1 }));
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await row(id)).data[b.f.Поле])), [10, 1200.5, undefined, undefined, -3]);
  await ok(t.admin.post(`/fields/${b.f.Поле}/convert`, { type: 'text', apply: true, lost: 0 }));
  assert.deepEqual((await Promise.all(ids.map(async (id) => (await row(id)).data[b.f.Поле])))[1], '1200.5');
});

test('массовая правка встретилась с заявкой на тех же строках: база отменила одну из двух, а человек этого не заметил', async () => {
  const b = await makeBase(t, { А: { type: 'number' }, Б: { type: 'number' } });
  const ids = (await Promise.all(Array.from({ length: 5 }, () => b.add({ А: 1 })))).sort();
  let went = () => {};
  const began = new Promise<void>((go) => (went = go));
  // Заявка держит последнюю строку и потом просит первую, а массовая правка идёт с первой к последней.
  const request = t.sql.begin(async (tx) => {
    await tx`select 1 from rows where id = ${ids[4]} for update`;
    went();
    await new Promise((go) => setTimeout(go, 500));
    await tx`select 1 from rows where id = ${ids[0]} for update`;
  });
  await began;
  const [bulk] = await Promise.all([t.admin.post(`/bases/${b.id}/bulk`, { ids, action: 'edit', data: { [b.f.Б]: 9 } }), request]);
  assert.deepEqual([bulk.status, bulk.body.done], [200, 5], JSON.stringify(bulk.body));
  for (const id of ids) assert.equal((await row(id)).data[b.f.Б], 9);
});

test('порог в условии сравнивает деньги, а не число: сумма в другой валюте его не обходит', async () => {
  // Курсы к USD: EUR 1.25, JPY 0.01. Порог 1000 это 1000 $.
  const b = await makeBase(t, { Имя: { type: 'text' }, Валюта: { type: 'currency' } });
  const sum = (await ok(t.admin.post(`/bases/${b.id}/fields`, { name: 'Сумма', type: 'money', currencyField: b.f.Валюта }))).id as string;
  const rows: [string, string | null, number][] = [['евро много', 'EUR', 90_000], ['евро мало', 'EUR', 70_000], ['иены мало', 'JPY', 5000], ['доллары', 'USD', 100_100], ['биткоин мало', 'BTC', 400_000], ['биткоин', 'BTC', 600_000], ['без валюты', null, 99_900]];
  for (const [name, code, value] of rows) await ok(t.admin.post(`/bases/${b.id}/rows`, { data: { [b.f.Имя]: name, ...(code ? { [b.f.Валюта]: code } : {}), [sum]: value } }));
  const fields = await t.sql.begin((tx) => loadFields(tx, b.id));
  const all = (await t.sql`select * from rows where base_id = ${b.id}`).map((x) => toRow(x as never));
  const more = (o: Partial<Condition> = {}): Condition => ({ id: 'a', field: sum, op: 'gt', value: '1000', ...o });
  const coin = (code: string): Condition => ({ id: 'b', field: b.f.Валюта, op: 'eq', value: code });
  // Курса биткоина нет: строку в таблице порог в долларах не находит, а заявка на таком условии остановится с понятной ошибкой.
  const priced = all.filter((x) => x.data[b.f.Валюта] !== 'BTC');
  const cases: [Filter, string[]][] = [
    [{ match: 'all', items: [more()] }, ['доллары', 'евро много']],
    [{ match: 'all', items: [more({ op: 'lte' })] }, ['без валюты', 'евро мало', 'иены мало']],
    // Рядом выбрали валюту: порог в ней самой, со всеми её знаками.
    [{ match: 'all', items: [coin('BTC'), more({ value: '0,005' })] }, ['биткоин']],
    [{ match: 'all', items: [coin('EUR'), more({ value: '800' })] }, ['евро много']],
    [{ match: 'all', items: [coin('JPY'), more()] }, ['иены мало']],
    // «Любое из условий» валюту порога не задаёт.
    [{ match: 'any', items: [coin('JPY'), more()] }, ['доллары', 'евро много', 'иены мало']],
  ];
  for (const [raw, want] of cases) {
    const filter = cleanFilter(raw, fields);
    const found = await t.sql`select r.data ->> ${b.f.Имя} as name from rows r where r.base_id = ${b.id} and ${whereSql(t.sql, fields, filter)}`;
    const memory = (raw.items.length > 1 && raw.match === 'all' ? all : priced).filter((r) => testFilter(filter, (id) => rowTyped(fields, r, id), () => ({ value: undefined }), env));
    const name = JSON.stringify(raw);
    assert.deepEqual(found.map((x) => x.name).sort(), want, `таблица ${name}`);
    assert.deepEqual(memory.map((x) => x.data[b.f.Имя]).sort(), want, `заявка ${name}`);
  }
  // Крупный платёж в другой валюте не проходит мимо согласования.
  const p = await publish(t, {
    form: [{ id: 'cur', name: 'Валюта', type: 'currency', required: true }, { id: 'sum', name: 'Сумма', type: 'money', currencyField: 'cur', required: true }],
    steps: [{ id: 'c', kind: 'condition', question: 'Крупная?', branches: [
      { id: 'y', label: 'Да', rule: when('data.sum', 'gt', '1000'), steps: [{ id: 'big', kind: 'notify', who: { kind: 'starter' }, text: 'Крупная' }] },
      { id: 'n', label: 'Нет', rule: null, steps: [{ id: 'small', kind: 'notify', who: { kind: 'starter' }, text: 'Обычная' }] },
    ] }],
  });
  const went = async (cur: string, value: string) => Object.keys((await t.sql`select state from requests where id = ${await start(t.admin, p, { data: { cur, sum: value } })}`)[0].state.visits).filter((x) => x !== 'c').join();
  assert.deepEqual([await went('EUR', '900'), await went('EUR', '700'), await went('JPY', '5000'), await went('USD', '1000,01')], ['big', 'small', 'small', 'big']);
  // Подбор по валюте и сумме заявки: и валюта, и порог приходят из неё.
  const pick = await publish(t, {
    form: [{ id: 'cur', name: 'Валюта', type: 'currency', required: true }, { id: 'sum', name: 'Сумма', type: 'money', currencyField: 'cur', required: true }],
    steps: [{ id: 'find', kind: 'total', baseId: b.id, op: 'count', of: null, filter: { match: 'all', items: [{ ...coin(''), value: { ref: 'data.cur' } }, more({ op: 'gte', value: { ref: 'data.sum' } })] }, field: { id: 'n', name: 'Нашлось', type: 'number' } } as Step],
  });
  const count = async (cur: string, value: string) => (await view(t, await start(t.admin, pick, { data: { cur, sum: value } }))).data.n;
  assert.deepEqual([await count('EUR', '700'), await count('EUR', '800'), await count('JPY', '4999'), await count('JPY', '5001')], [2, 1, 1, 0]);
});

test('«Сегодня» в фильтре базы это день компании, а не Гринвича', async () => {
  const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'];
  const b = await makeBase(t, { Дата: { type: 'date' } });
  const days = [-1, 0, 1].map((n) => addDays(ourToday(), n));
  for (const d of days) await b.add({ Дата: d });
  const { workdays } = await ok(t.admin.get('/settings'));
  try {
    for (const timezone of zones) {
      await ok(t.admin.put('/settings', { workdays: { ...workdays, timezone } }));
      await settle();
      const ask = (field: string, op: string) => t.admin.post(`/bases/${b.id}/query`, { filter: { match: 'all', items: [{ id: 'c', field, op, value: { ref: 'today' } }] } });
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
      assert.deepEqual((await ok(ask(b.f.Дата, 'eq'))).rows.map((r: { data: Record<string, Json> }) => r.data[b.f.Дата]), [today], timezone);
      // Строки созданы сейчас, а сегодня у компании началось в её полночь.
      assert.equal((await ok(ask('@created', 'gte'))).rows.length, 3, timezone);
      assert.equal((await ok(ask('@created', 'lt'))).rows.length, 0, timezone);
    }
  } finally {
    await ok(t.admin.put('/settings', { workdays }));
    await settle();
  }
});
