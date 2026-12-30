// Приёмка, пункты 7 и 8. 50 сотрудников одновременно запрашивают строки, и ни одна не достаётся двоим.
// Строка, выданная в один сервис, второй раз туда не попадает, но в другой сервис выдаётся.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import type { IssueStep } from '@crm/shared/process';
import { add, base, card, hire, mine, NO_BASE, ok, openBase, openProcess, publish, role, shut, starter, task, testApp, type Person, type TestApp } from './accept-kit.ts';

const PEOPLE = 50;
const EACH = 7;
let t: TestApp;
let people: Person[] = [];
let get = '';
let clients: { id: string; f: Record<string, string> };
let services: { id: string; f: Record<string, string> };
let service: string[] = [];
const issue = (baseId: string, more: Partial<IssueStep>): IssueStep => ({ id: 'give', kind: 'issue', baseId, filter: everything, who: starter, perTake: EACH, perDay: null, repeat: 'scoped', scope: ['data.svc'], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [], ...more });
before(async () => {
  t = await testApp();
  services = await base(t, 'Куда звоним', {});
  clients = await base(t, 'Клиенты для обзвона', { Итог: { type: 'text' } });
  service = [await add(t.admin, services.id, { [services.f.Название]: 'Первый сервис' }), await add(t.admin, services.id, { [services.f.Название]: 'Второй сервис' })];
  // 300 строк на 350 просьб: последним не хватит, и это должно быть честно видно.
  for (let i = 1; i <= 300; i++) await add(t.admin, clients.id, { [clients.f.Название]: `Клиент ${i}` });
  get = await publish(t, 'Получить клиентов', await t.id('process_kinds', 'services'), {
    form: [{ id: 'svc', name: 'Сервис', type: 'link', linkBaseId: services.id, required: true }],
    steps: [issue(clients.id, { editable: [clients.f['Итог']] }), task('call', starter, 'обзванивает клиентов')],
  });
  const caller = await role(t, 'Оператор');
  await openProcess(t, caller, get, { start: true, watch: 'own' });
  await openBase(t, caller, services.id, { ...NO_BASE, view: 'all' });
  for (let i = 0; i < PEOPLE; i++) people.push(await hire(t, `Оператор ${i + 1}`, ['Оператор'], 'Команда 1'));
});
after(() => t.close());

const ask = (who: Person, svc: string) => who.post(`/processes/${get}/start`, { data: { svc: [svc] } });
const rowsOf = async (who: Person, requestId: string) => {
  const [x] = await mine(who, requestId);
  return (await card(who, x.id)).issued.flatMap((g) => g.rows.map((r) => ({ id: r.rowId, issued: r.id, title: r.data[clients.f.Название] as string })));
};
const got = new Map<string, { who: Person; issued: string; request: string }>();

test('50 человек нажали «Получить строки» в один миг: у каждой строки один хозяин', async () => {
  const replies = await Promise.all(people.map((p) => ask(p, service[0])));
  assert.deepEqual([...new Set(replies.map((r) => r.status))], [200]);
  const counts: number[] = [];
  for (const [i, p] of people.entries()) {
    const list = await rowsOf(p, replies[i].body.requestId);
    counts.push(list.length);
    for (const r of list) {
      assert.ok(!got.has(r.id), `${r.title} достался двоим`);
      got.set(r.id, { who: p, issued: r.issued, request: replies[i].body.requestId });
    }
  }
  assert.equal(got.size, 300, 'все строки розданы');
  assert.ok(counts.every((n) => n <= EACH), 'больше положенного не получил никто');
});

test('человек видит только своё: чужую выданную строку не открыть и не изменить', async () => {
  const [[mineRow, a], [foreignRow, b]] = [[...got][0], [...got].find(([, x]) => x.who !== [...got][0][1].who)!];
  await ok(a.who.patch(`/issued/${a.issued}`, { data: { [clients.f['Итог']]: 'Перезвонить' } }));
  await shut(a.who.patch(`/issued/${b.issued}`, { data: { [clients.f['Итог']]: 'чужое' } }));
  await shut(a.who.get(`/rows/${foreignRow}`));
  await shut(a.who.post(`/bases/${clients.id}/query`, {}), 'всю базу');
  await shut(a.who.post(`/bases/${clients.id}/export`, { format: 'csv' }), 'выгрузка');
  assert.equal((await ok(t.admin.get(`/rows/${mineRow}`))).row.data[clients.f['Итог']], 'Перезвонить');
});

test('пункт 8: в тот же сервис строка второй раз не попадает, в другой попадает', async () => {
  // Все закончили работу: строки обработаны и свободны.
  for (const { who, request } of new Map([...got.values()].map((x) => [x.request, x])).values()) {
    const [x] = await mine(who, request);
    await ok(who.post(`/tasks/${x.id}/complete`, { data: {} }));
  }
  await t.settle();
  // Снова все разом, половина просит прежний сервис.
  const replies = await Promise.all(people.map((p, i) => ask(p, service[i % 2])));
  const [again, second]: string[][] = [[], []];
  for (const [i, p] of people.entries()) (i % 2 ? second : again).push(...(replies[i].status === 200 ? await rowsOf(p, replies[i].body.requestId) : []).map((r) => r.id));
  assert.deepEqual(again, [], 'в первый сервис уже выдано всё');
  assert.equal(second.length, 25 * EACH, 'во второй сервис те же строки подходят');
  assert.equal(new Set(second).size, second.length);
  // История говорит то же: на пару «строка и сервис» одна выдача.
  const [twice] = await t.sql`select row_id, scope_key, count(*)::int as n from issued_rows where process_id = ${get} group by 1, 2 having count(*) > 1`;
  assert.equal(twice, undefined);
});
