// База в корзине не держит живые: поле, из которого она брала значение, можно править. А вернулась она, и всё посчитанное в ней собирается заново.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ok } from './business-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp({ empty: true }); });
after(() => t.close());

const base = async (name: string): Promise<string> => (await ok(t.admin.post('/bases', { name }))).id;
const field = async (to: string, body: object): Promise<string> => (await ok(t.admin.post(`/bases/${to}/fields`, body))).id;
const fields = async (id: string): Promise<{ id: string; name: string; type: string; personal?: boolean; options?: { label: string }[] }[]> => (await ok(t.admin.get(`/bases/${id}/structure`))).fields;
/** «Клиенты» с городом и «Заказы», которые берут город у клиента и считают из него свой. */
async function pair(tail: string) {
  const clients = await base(`Клиенты ${tail}`);
  const city = await field(clients, { name: 'Город', type: 'text' });
  const visits = await field(clients, { name: 'Сколько раз был', type: 'number' });
  const orders = await base(`Заказы ${tail}`);
  const client = await field(orders, { name: 'Клиент', type: 'link', linkBaseId: clients });
  const from = await field(orders, { name: 'Откуда', type: 'lookup', via: client, of: city });
  const times = await field(orders, { name: 'Был раз', type: 'lookup', via: client, of: visits });
  const twice = await field(orders, { name: 'Вдвое', type: 'formula', expr: `{${times}} * 2` });
  return { clients, city, visits, orders, from, times, twice };
}

test('базу удалили, а поля той, из которой она брала значения, можно править', async () => {
  const x = await pair('1');
  await ok(t.admin.del(`/bases/${x.orders}`));
  for (const body of [{ name: 'Населённый пункт' }, { hint: 'Без улицы' }, { personal: true }]) await ok(t.admin.patch(`/fields/${x.city}`, body));
  // Вернулась: отметка «личное» дошла и до поля, которое берёт этот город.
  assert.deepEqual((await ok(t.admin.post(`/bases/${x.orders}/restore`))).lost, []);
  assert.equal((await fields(x.orders)).find((f) => f.id === x.from)!.personal, true);
  // И снова следует за ним.
  await ok(t.admin.patch(`/fields/${x.city}`, { name: 'Город' }));
});

test('пока база лежала в корзине, поле, из которого она считала, удалили: посчитанное уходит в корзину и называется', async () => {
  const x = await pair('2');
  await ok(t.admin.del(`/bases/${x.orders}`));
  await ok(t.admin.del(`/fields/${x.visits}`));
  const { lost } = await ok(t.admin.post(`/bases/${x.orders}/restore`));
  assert.deepEqual([...lost].sort(), ['Был раз', 'Вдвое']);
  assert.deepEqual((await fields(x.orders)).map((f) => f.name), ['Название', 'Клиент', 'Откуда']);
  // Остальное живёт: исходную базу можно править, а ушедшее вернуть, когда вернулось то, из чего оно считалось.
  await ok(t.admin.patch(`/fields/${x.city}`, { name: 'Где живёт' }));
  assert.equal((await t.admin.post(`/fields/${x.times}/restore`)).status, 400);
  await ok(t.admin.post(`/fields/${x.visits}/restore`));
  await ok(t.admin.post(`/fields/${x.times}/restore`));
  await ok(t.admin.post(`/fields/${x.twice}/restore`));
});

test('вариант списка, по которому отбирала база из корзины, можно убрать', async () => {
  const pays = await base('Оплаты 3');
  const status = await field(pays, { name: 'Статус', type: 'list', options: [{ label: 'Ждём' }, { label: 'Просрочено' }] });
  const deals = await base('Сделки 3');
  const deal = await field(pays, { name: 'Сделка', type: 'link', linkBaseId: deals });
  const [{ options }] = (await ok(t.admin.get(`/bases/${pays}/structure`))).fields.filter((f: { id: string }) => f.id === status);
  const late = { match: 'all', items: [{ id: '1', field: status, op: 'eq', value: options[1].id }] };
  await field(deals, { name: 'Просрочено счетов', type: 'rollup', back: true, via: deal, op: 'count', where: late });
  const refused = await t.admin.patch(`/fields/${status}`, { options: [options[0]] });
  assert.match(JSON.stringify(refused.body), /По варианту «Просрочено» отбирает строки поле «Просрочено счетов»/);
  // Связь на эту базу своя, поэтому сначала уходит она.
  const wanted = await base('Выбор 3');
  await field(wanted, { name: 'Счёт', type: 'link', linkBaseId: pays, where: late });
  await ok(t.admin.del(`/bases/${wanted}`));
  const again = await t.admin.patch(`/fields/${status}`, { options: [options[0]] });
  assert.match(JSON.stringify(again.body), /базы «Сделки 3»/);
});
