// Похожие строки и объединение.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { matchKey } from '@crm/shared/match';
import { phoneFrom, phoneKey, phoneRule } from '@crm/shared/phones';
import type { FieldType } from '@crm/shared/fields';
import { phoneKeySql } from '../src/core/phones.ts';
import { kit, ok, where, type Made } from './bases2-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let k: ReturnType<typeof kit>;
let people: Made;
let orders: Made;
before(async () => {
  t = await testApp();
  k = kit(t);
  await k.currency('USD');
  people = await k.base('Покупатели', [
    { name: 'Телефон', type: 'phone' }, { name: 'Почта', type: 'email', unique: true }, { name: 'Город', type: 'text' }, { name: 'Метки', type: 'multi', options: [{ label: 'Опт' }, { label: 'Розница' }] },
    { name: 'Валюта', type: 'currency' }, { name: 'Заметка', type: 'text' }, { name: 'Пароль', type: 'secret' },
  ]);
  await k.addField(people, { name: 'Долг', type: 'money', currencyField: people.f['Валюта'] });
  orders = await k.base('Покупки', [{ name: 'Клиент', type: 'link', linkBaseId: people.id }, { name: 'Сумма', type: 'number' }]);
  await k.addField(people, { name: 'Куплено', type: 'rollup', via: orders.f['Клиент'], op: 'sum', of: orders.f['Сумма'] });
  await k.addField(orders, { name: 'Телефон клиента', type: 'lookup', via: orders.f['Клиент'], of: people.f['Телефон'] });
});
after(() => t.close());

const data = async (id: string, c = t.admin) => ok(await c.get(`/rows/${id}`)).row.data;
const find = async (c: Client, fields: string[], more: object = {}) => ok(await c.post(`/data/bases/${people.id}/doubles`, { fields: fields.map((x) => people.f[x]), ...more }));
const nos = (g: { rows: { no: number }[] }) => g.rows.map((r) => r.no).sort((a, b) => a - b);

test('ключ для сравнения одинаков в базе данных и в коде', async () => {
  const list: [FieldType, string][] = [
    ['email', '  Ivan@Mail.TEST '], ['url', 'https://www.Site.test/a/'], ['url', 'site.test/a'], ['text', '  Фёдор \u00a0  Ким\n'], ['long', 'ТОО  «Ромашка»'], ['number', '15'], ['date', '2026-01-02'], ['text', '   '],
  ];
  for (const [type, v] of list) {
    const [{ key }] = await t.sql<{ key: string | null }[]>`select match_key(${type}, ${v}) as key`;
    assert.equal(matchKey(type, v, null), key, `${type}: ${v}`);
  }
});

test('телефон: местная запись понятна только своей стране, международная всегда, и в базе данных так же', async () => {
  const written = ['+77011234567', '87011234567', '8 (701) 123-45-67', '0077011234567', '7011234567', '+82212345678', '84912345678', '0151 23456789', '+49 151 23456789', '4915123456789', '07911 123456', '(202) 555-0147', '1 202 555 0147',
    '80291234567', '+375 29 123-45-67', '06 1234 5678', '112', '', '+'];
  for (const country of [null, 'KZ', 'DE', 'GB', 'US', 'IT', 'BY', 'VN', 'DK', 'HU', 'JP']) {
    const rule = phoneRule(country);
    for (const v of written) {
      const [{ key }] = await t.sql<{ key: string | null }[]>`select ${phoneKeySql(t.sql, t.sql`${v}::text`, rule)} as key`;
      assert.equal(matchKey('phone', v, rule), key, `${country}: ${v}`);
    }
  }
  const same = (country: string | null, a: string, b: string) => phoneKey(a, phoneRule(country)) === phoneKey(b, phoneRule(country));
  assert.ok(same('KZ', '+7 701 123-45-67', '8 701 123 45 67') && same('KZ', '+7 701 123-45-67', '701 123 45 67'));
  assert.ok(same('DE', '0151 23456789', '+49 151 23456789') && same('GB', '07911 123456', '+44 7911 123456') && same('US', '(202) 555-0147', '+1 202 555 0147'));
  assert.ok(same('IT', '06 1234 5678', '+39 06 1234 5678') && same('BY', '8 029 123 45 67', '+375 29 123-45-67') && same('DK', '12 34 56 78', '+45 12 34 56 78'));
  assert.ok(!same(null, '8 701 123 45 67', '+7 701 123 45 67'), 'страну не выбрали: гадать нельзя');
  assert.ok(!same('KZ', '+84 912 345 678', '+7 491 234 56 78'), 'номер другой страны на восьмёрку чужим не становится');
  // Сервис прислал номер без плюса: код страны в нём уже есть, второй не нужен.
  assert.equal(phoneFrom('84912345678', phoneRule('DE')), '84912345678');
  assert.equal(phoneFrom('0151 23456789', phoneRule('DE')), '4915123456789');
});

test('похожие находятся по телефону в разных записях, а имя без регистра и лишних пробелов', async () => {
  ok(await t.admin.put('/choices/phoneCountry', { value: 'KZ' }));
  const a = await k.add(t.admin, people, { Название: 'Иван  Петров', Телефон: '+7 701 111 22 33' });
  const b = await k.add(t.admin, people, { Название: 'И. Петров', Телефон: '8 (701) 111-22-33' });
  const c = await k.add(t.admin, people, { Название: ' иван петров ' });
  await k.add(t.admin, people, { Название: 'Другой', Телефон: '+7 701 999 99 99' });
  assert.deepEqual((await find(t.admin, ['Телефон'])).groups.map(nos), [[a.no, b.no]]);
  assert.deepEqual((await find(t.admin, ['Телефон', 'Название'])).groups.map(nos), [[a.no, b.no, c.no]], 'любое совпадение сводит всех в одну группу');
  assert.deepEqual((await find(t.admin, ['Телефон', 'Название'], { match: 'all' })).groups, []);
  // Подсказка при добавлении.
  const hint = ok(await t.admin.post(`/data/bases/${people.id}/similar`, { data: { [people.f['Телефон']]: '8 701 111 22 33' } }));
  assert.deepEqual([hint.rows.map((r: any) => r.no), hint.rows[0].by], [[a.no, b.no], ['Телефон']]);
  assert.deepEqual(ok(await t.admin.post(`/data/bases/${people.id}/similar`, { data: { [people.f['Телефон']]: '8 701' } })).rows, []);
  ok(await t.admin.patch(`/bases/${people.id}`, { doubles: [people.f['Название']] }));
  assert.deepEqual(ok(await t.admin.post(`/data/bases/${people.id}/similar`, { data: { [people.f['Название']]: 'ИВАН ПЕТРОВ', [people.f['Телефон']]: '87011112233' } })).rows.map((r: any) => r.no), [a.no, c.no]);
  ok(await t.admin.patch(`/bases/${people.id}`, { doubles: null }));
});

test('о совпадении по закрытому полю и о чужих строках человек не узнаёт', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  await k.grant('lead', people.id, { view: 'own', create: true, edit: 'own', remove: 'own' });
  const similar = async (value: string) => ok(await lead.post(`/data/bases/${people.id}/similar`, { data: { [people.f['Телефон']]: value } })).rows;
  assert.deepEqual(await similar('+77011112233'), [], 'строки есть, но чужие');
  const mine = await k.add(lead, people, { Название: 'Мой', Телефон: '+77015550001' });
  assert.equal((await similar('87015550001')).length, 1);
  await k.add(lead, people, { Название: 'Мой ещё раз', Телефон: '87015550001' });
  assert.equal((await find(lead, ['Телефон'])).total, 1);
  // Поле скрыли от роли: ни подсказки, ни поиска, и ответ не отличается от удалённого поля.
  await k.grant('lead', people.id, { view: 'own', create: true, edit: 'own', remove: 'own', hidden: [people.f['Телефон']] });
  assert.deepEqual(await similar('87015550001'), []);
  assert.equal((await lead.post(`/data/bases/${people.id}/doubles`, { fields: [people.f['Телефон']] })).status, 400);
  // Поле с точками: искать по нему повторы может только тот, кому открыто скрытое.
  await k.grant('lead', people.id, { view: 'own', create: true, edit: 'own', remove: 'own' });
  ok(await t.admin.patch(`/fields/${people.f['Телефон']}`, { mask: 2 }));
  assert.match((await lead.post(`/data/bases/${people.id}/doubles`, { fields: [people.f['Телефон']] })).body.error.message, /скрыты/);
  // В группе, найденной по имени, расхождение закрытых значений тоже не называется.
  await k.edit(lead, people, mine.id, { Название: 'Мой ещё раз' });
  const [g] = (await find(lead, ['Название'])).groups;
  assert.deepEqual([g.rows.length, g.exact], [2, false], 'телефоны одинаковы, но сказать об этом нельзя');
  assert.ok(!JSON.stringify(g).includes('5550001'));
  ok(await t.admin.patch(`/fields/${people.f['Телефон']}`, { mask: null }));
  assert.equal((await find(lead, ['Название'])).groups[0].exact, true);
});

test('объединение переносит связи, заявки, выдачу, обсуждение и историю и возвращается обратно', async () => {
  const a = await k.add(t.admin, people, { Название: 'Ромашка', Телефон: '+77020000001', Метки: ['Опт'], Валюта: 'USD', Долг: '100', Пароль: 'первый' });
  const b = await k.add(t.admin, people, { Название: 'ТОО Ромашка', Почта: 'r@mail.test', Метки: ['Розница'], Город: 'Алматы', Валюта: 'KZT', Долг: '500', Пароль: 'второй' });
  const [o1, o2, o3] = [await k.add(t.admin, orders, { Название: '1', Клиент: [b.id], Сумма: 10 }), await k.add(t.admin, orders, { Название: '2', Клиент: [a.id, b.id], Сумма: 5 }), await k.add(t.admin, orders, { Название: '3', Клиент: [b.id], Сумма: 7 })];
  ok(await t.admin.del(`/rows/${o3.id}`));
  const [p] = await t.sql`select id, published from processes where published is not null and not is_block limit 1`;
  const [q] = await t.sql`insert into requests (process_id, version, title, row_id, data, steps) values (${p.id}, ${p.published}, 'Заявка', ${b.id}, ${t.sql.json({ who: [b.id], note: 'x' })}, ${t.sql.json({ s1: { rowId: b.id, rowIds: [a.id, b.id] } })}) returning id`;
  await t.sql`insert into issued_rows (row_id, base_id, process_id, request_id, step_id, user_id, scope_key) values (${b.id}, ${people.id}, ${p.id}, ${q.id}, 's', ${t.admin.id}, 'once'), (${o1.id}, ${orders.id}, ${p.id}, ${q.id}, 's', ${t.admin.id}, ${`ref=${b.id}`})`;
  ok(await t.admin.post(`/talk/rows/${b.id}`, { text: 'Звонили вчера' }));
  await t.settle();
  const before = await t.sql`select (select jsonb_agg(h order by h.id) from row_history h where row_id = ${b.id}) as history, (select data from rows where id = ${a.id}) as a`;

  // Сумма и валюта из разных строк: 500 тенге не станут долларами.
  assert.match((await t.admin.post(`/rows/${a.id}/merge`, { other: b.id, take: { [people.f['Долг']]: 'other', [people.f['Валюта']]: 'main' } })).body.error.message, /из одной строки/);
  const merged = ok(await t.admin.post(`/rows/${a.id}/merge`, { other: b.id, take: { [people.f['Долг']]: 'other', [people.f['Название']]: 'other', [people.f['Пароль']]: 'other' }, version: a.version, otherVersion: b.version }));
  await t.settle();
  const now = await data(a.id);
  const pickOf = (d: Record<string, any>) => [d[people.f['Название']], d[people.f['Телефон']], d[people.f['Почта']], d[people.f['Город']], d[people.f['Метки']].length, d[people.f['Валюта']], d[people.f['Долг']], d[people.f['Куплено']]];
  assert.deepEqual(pickOf(now), ['ТОО Ромашка', '+77020000001', 'r@mail.test', 'Алматы', 2, 'KZT', 50_000, 15]);
  assert.equal(merged.other.no, b.no);
  assert.equal(ok(await t.admin.post(`/rows/${a.id}/reveal`, { field: people.f['Пароль'] })).value, 'второй');
  assert.deepEqual([(await data(o1.id))[orders.f['Клиент']], (await data(o2.id))[orders.f['Клиент']]], [[a.id], [a.id]]);
  const phones = async () => [(await data(o1.id))[orders.f['Телефон клиента']] ?? null, (await data(o2.id))[orders.f['Телефон клиента']] ?? null];
  assert.deepEqual(await phones(), ['+77020000001', '+77020000001'], 'заказы второй строки берут телефон у главной');
  const [r] = await t.sql`select row_id, data, steps from requests where id = ${q.id}`;
  assert.deepEqual([r.row_id, r.data, r.steps], [a.id, { who: [a.id], note: 'x' }, { s1: { rowId: a.id, rowIds: [a.id, a.id] } }]);
  assert.deepEqual((await t.sql`select row_id, scope_key from issued_rows where request_id = ${q.id} order by id`).map((x) => [x.row_id, x.scope_key]), [[a.id, 'once'], [o1.id, `ref=${a.id}`]]);
  assert.equal(ok(await t.admin.get(`/talk/rows/${a.id}`)).messages.length, 1);
  const history = ok(await t.admin.get(`/rows/${a.id}/history`)).items;
  assert.ok(history.some((h: any) => h.fromNo === b.no && h.event === 'create'), 'история второй строки видна у главной');
  assert.ok(history.some((h: any) => h.changes.some((c: any) => c.field === '@merged' && c.to === b.no)));
  // Старая ссылка ведёт к главной, в корзине написано, с кем объединили.
  const gone = await t.admin.get(`/rows/${b.id}`);
  assert.deepEqual([gone.status, gone.body.error.code, gone.body.error.fields.row], [404, 'merged', a.id]);
  assert.equal(ok(await t.admin.get(`/bases/${people.id}/trash`)).rows.find((x: any) => x.id === b.id).mergedNo, a.no);

  // После объединения главную правили: эта правка при возврате остаётся.
  await k.edit(t.admin, people, a.id, { Город: 'Астана' });
  ok(await t.admin.post(`/rows/${b.id}/restore`));
  await t.settle();
  assert.deepEqual(pickOf(await data(a.id)), ['Ромашка', '+77020000001', undefined, 'Астана', 1, 'USD', 10_000, 5]);
  assert.deepEqual(pickOf(await data(b.id)), ['ТОО Ромашка', undefined, 'r@mail.test', 'Алматы', 1, 'KZT', 50_000, 15]);
  assert.deepEqual([await t.admin.post(`/rows/${a.id}/reveal`, { field: people.f['Пароль'] }), await t.admin.post(`/rows/${b.id}/reveal`, { field: people.f['Пароль'] })].map((x) => x.body.value), ['первый', 'второй']);
  assert.deepEqual([(await data(o1.id))[orders.f['Клиент']], (await data(o2.id))[orders.f['Клиент']].sort()], [[b.id], [a.id, b.id].sort()]);
  assert.deepEqual(await phones(), [null, '+77020000001']);
  ok(await t.admin.post(`/rows/${o3.id}/restore`));
  assert.deepEqual((await data(o3.id))[orders.f['Клиент']], [b.id], 'связь строки из корзины тоже переезжала и вернулась');
  const [back] = await t.sql`select row_id, data, steps from requests where id = ${q.id}`;
  assert.deepEqual([back.row_id, back.data.who, back.steps.s1], [b.id, [b.id], { rowId: b.id, rowIds: [a.id, b.id] }]);
  assert.deepEqual((await t.sql`select row_id, scope_key from issued_rows where request_id = ${q.id} order by id`).map((x) => [x.row_id, x.scope_key]), [[b.id, 'once'], [o1.id, `ref=${b.id}`]]);
  assert.equal(ok(await t.admin.get(`/talk/rows/${b.id}`)).messages.length, 1);
  const again = await t.sql`select (select jsonb_agg(h order by h.id) from row_history h where row_id = ${b.id} and h.id <= ${before[0].history.at(-1).id}) as history`;
  assert.deepEqual(again[0].history, before[0].history);
  assert.equal((await t.admin.post(`/rows/${b.id}/restore`)).status, 404, 'второй раз возвращать нечего');
});

test('два одновременных объединения одной строки: проходит одно', async () => {
  for (let i = 0; i < 5; i++) {
    const [x, y, z] = [await k.add(t.admin, people, { Название: `А${i}` }), await k.add(t.admin, people, { Название: `Б${i}` }), await k.add(t.admin, people, { Название: `В${i}` })];
    const o = await k.add(t.admin, orders, { Название: 'з', Клиент: [z.id], Сумма: 1 });
    // Одну и ту же строку объединяют с двумя разными, а ещё две строки объединяют друг с другом навстречу.
    const both = await Promise.all([t.admin.post(`/rows/${x.id}/merge`, { other: z.id }), t.admin.post(`/rows/${y.id}/merge`, { other: z.id })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], JSON.stringify(both.map((r) => r.body)));
    const winner = both[0].status === 200 ? x.id : y.id;
    assert.deepEqual((await data(o.id))[orders.f['Клиент']], [winner]);
    const cross = await Promise.all([t.admin.post(`/rows/${x.id}/merge`, { other: y.id }), t.admin.post(`/rows/${y.id}/merge`, { other: x.id })]);
    assert.deepEqual(cross.map((r) => r.status).sort(), [200, 409], JSON.stringify(cross.map((r) => r.body)));
    assert.equal((await t.sql`select 1 from rows where id = any(${[x.id, y.id, z.id]}::uuid[]) and deleted_at is null`).length, 1);
  }
});

test('права: нужны правка и удаление обеих строк, закрытое поле выбрать нельзя, но значение не теряется', async () => {
  await k.grant('sales', people.id, { view: 'all', create: true, edit: 'all', remove: 'own', hidden: [people.f['Заметка']], readonly: [people.f['Город']] });
  const seller = await t.user({ roles: ['sales'], team: 'Команда 1' });
  const mine = await k.add(seller, people, { Название: 'Своя' });
  const alien = await k.add(t.admin, people, { Название: 'Чужая', Заметка: 'тайна', Город: 'Омск' });
  assert.equal((await seller.post(`/rows/${mine.id}/merge`, { other: alien.id })).status, 403, 'удалить чужую нельзя');
  await k.grant('sales', people.id, { view: 'all', create: true, edit: 'all', remove: 'all', hidden: [people.f['Заметка']], readonly: [people.f['Город']] });
  for (const f of ['Заметка', 'Город']) assert.equal((await seller.post(`/rows/${mine.id}/merge`, { other: alien.id, take: { [people.f[f]]: 'other' } })).status, 403);
  const reply = ok(await seller.post(`/rows/${mine.id}/merge`, { other: alien.id }));
  assert.ok(!JSON.stringify(reply).includes('тайна'));
  assert.deepEqual([(await data(mine.id))[people.f['Заметка']], (await data(mine.id))[people.f['Город']]], ['тайна', 'Омск']);
});

test('массовое объединение берёт только точные совпадения', async () => {
  await k.add(t.admin, people, { Название: 'Точка', Телефон: '+77030000001', Город: 'Актау' });
  await k.add(t.admin, people, { Название: 'точка', Телефон: '87030000001' });
  await k.add(t.admin, people, { Название: 'Спор', Телефон: '+77030000002', Город: 'Актау' });
  await k.add(t.admin, people, { Название: 'Спор', Телефон: '87030000002', Город: 'Уральск' });
  const all = (await find(t.admin, ['Телефон'])).total;
  const sure = await find(t.admin, ['Телефон'], { exact: true });
  assert.ok(sure.total < all);
  const names = sure.groups.map((g: any) => g.rows[0].data[people.f['Название']]);
  assert.ok(names.includes('Точка') && !names.includes('Спор'));
  const groups = sure.groups.map((g: any) => g.rows.map((r: any) => r.id));
  const dispute = (await find(t.admin, ['Название'], { match: 'all' })).groups.find((g: any) => g.rows[0].data[people.f['Название']] === 'Спор').rows.map((r: any) => r.id);
  const done = ok(await t.admin.post(`/data/bases/${people.id}/merge`, { groups: [...groups, dispute] }));
  assert.deepEqual([done.done, done.failed], [groups.length, 1]);
  assert.match(done.errors[0].message, /расходятся/);
  assert.equal((await find(t.admin, ['Телефон'], { exact: true })).total, 0);
  const [left] = ok(await t.admin.post(`/bases/${people.id}/query`, { filter: where(people.f['Телефон'], 'eq', '+77030000001') })).rows;
  assert.equal(left.data[people.f['Город']], 'Актау');
});
