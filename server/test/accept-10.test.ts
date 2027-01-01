// Приёмка, пункт 10. HR увольняет сотрудника: вход закрыт, задачи и строки вернулись команде. Личные данные не видит никто, кроме HR и администратора.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { everything } from '@crm/shared/fields';
import { add, base, device, enter, everyPage, hire, lead, mine, ok, publish, request, shut, start, starter, task, testApp, work, type Client, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let [hr, boss, vera, mate, stranger]: Person[] = [];
const others: Record<string, Person> = {};
let staff = '';
let card = '';
let calls = '';
let clients: { id: string; f: Record<string, string> };
/** Личное Веры. Каждое значение такое, что случайно в ответах не встретится. */
const PRIVATE = { st_phone: '+12025550177', st_birth: '1993-04-17', st_rate: '7313' };
const MARKS = [/2025550177/, /202 555 01 77/, /1993-04-17/, /17\.04\.1993/, /(?<![0-9a-f])731300(?![0-9a-f])/, /(?<!\d)7\s313(?!\d)/];
before(async () => {
  t = await testApp();
  hr = await hire(t, 'Анна Кадры', ['hr']);
  [boss, vera, mate, stranger] = [await hire(t, 'Тимлид', ['lead'], 'Команда 1', t.admin), await hire(t, 'Вера Уходящая', ['junior'], 'Команда 1', hr), await hire(t, 'Коллега', ['junior'], 'Команда 1', hr), await hire(t, 'Чужой Тимлид', ['lead'], 'Команда 2')];
  await lead(t, 'Команда 1', boss);
  await lead(t, 'Команда 2', stranger);
  for (const r of ['tester', 'sales', 'finance', 'findir']) others[r] = await hire(t, `Роль ${r}`, [r], 'Команда 1');
  await ok(others.findir.put('/finance/main', { currency: 'USD' }));
  await t.settle();
  ({ id: card } = await ok(hr.post(`/users/${vera.id}/card`)));
  staff = await t.id('bases', 'staff');
  const { row } = await ok(hr.get(`/rows/${card}`));
  await ok(hr.patch(`/rows/${card}`, { version: row.version, data: { ...PRIVATE, st_job: 'Оператор' } }));
  clients = await base(t, 'Обзвон', {});
  for (let i = 1; i <= 4; i++) await add(t.admin, clients.id, { [clients.f.Название]: `Клиент ${i}` });
  calls = await publish(t, 'Обзвонить', await t.id('process_kinds', 'services'), {
    form: [{ id: 'who', name: 'Кому', type: 'user', required: true }],
    steps: [
      { id: 'give', kind: 'issue', baseId: clients.id, filter: everything, who: { kind: 'ref', ref: 'data.who' }, perTake: 2, perDay: null, repeat: 'scoped', scope: ['process'], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [] },
      task('call', { kind: 'ref', ref: 'data.who' }, 'обзванивает клиентов'), task('sum', starter, 'подводит итог'),
    ],
  });
});
after(() => t.close());
const heldBy = async () => (await t.sql<{ user_id: string }[]>`select i.user_id from issued_rows i where i.process_id = ${calls} and i.status = 'active'`).map((x) => x.user_id);

test('личные данные: ни одна роль, кроме HR и администратора, не находит их ни на одном адресе', async () => {
  const seen = async (who: Client) => {
    const found = new Set<string>();
    const look = (url: string, _status: number, body: string) => void (MARKS.some((m) => m.test(body)) && found.add(url));
    await everyPage(t, who, [card, vera.id, staff, hr.id], look);
    // То же самое списком, поиском, выгрузкой, отбором, группировкой и отчётом.
    const filter = (field: string, value: string) => ({ filter: { match: 'all', items: [{ id: '1', field, op: 'eq', value }] } });
    const asks: [string, object][] = [
      [`/bases/${staff}/query`, {}], [`/bases/${staff}/export`, { format: 'csv' }], [`/bases/${staff}/query`, filter('st_phone', PRIVATE.st_phone)], [`/bases/${staff}/query`, { group: 'st_birth' }], [`/bases/${staff}/totals`, { fields: ['st_rate'] }],
      ['/data/reports/run', { config: { source: `base:${staff}`, view: 'table', group: 'st_birth', measure: { kind: 'sum', field: 'st_rate' } } }],
    ];
    for (const [url, body] of asks) {
      const x = await who.post(url, body);
      look(`POST ${url} ${JSON.stringify(body)}`, x.status, JSON.stringify(x.body));
    }
    for (const q of ['2025550177', '1993-04-17']) look(`поиск ${q}`, 200, JSON.stringify((await ok(who.get(`/search?q=${q}`))).filter((g: any) => g.items.some((i: any) => JSON.stringify(i).includes(card)))));
    return [...found];
  };
  for (const [name, who] of Object.entries({ 'тимлид': boss, 'чужой тимлид': stranger, 'коллега': mate, ...others })) assert.deepEqual(await seen(who), [], name);
  // Проверка сама не слепая: HR и администратор всё это видят.
  for (const who of [hr, t.admin]) assert.ok((await seen(who)).some((url) => url === `/api/rows/${card}`));
  const log = JSON.stringify(await ok(t.admin.get('/audit?limit=200')));
  assert.match(log, /view_personal|personal/, 'просмотр личного записан в журнал');
});

test('HR увольняет: вход закрыт на всех устройствах, задачи и строки сразу у команды', async () => {
  const [one, two] = [await start(boss, calls, { who: vera.id }), await start(boss, calls, { who: vera.id })];
  assert.deepEqual([(await mine(vera, one)).length, (await mine(vera, two)).length, await heldBy()], [1, 1, Array(4).fill(vera.id)]);
  const phone = await device(t, vera);
  assert.equal((await phone.get('/me')).status, 200);
  assert.deepEqual((await ok(hr.get(`/users/${vera.id}/work`))).tasks, 2, 'до увольнения видно, что останется без хозяина');

  // Коллега и чужой тимлид уволить не могут.
  for (const who of [mate, boss, stranger]) await shut(who.post(`/users/${vera.id}/dismiss`));
  await ok(hr.post(`/users/${vera.id}/dismiss`));
  await t.settle();
  for (const c of [vera, phone]) assert.equal((await c.get('/me')).status, 401, 'открытая вкладка закрылась');
  assert.equal((await enter(t, vera.login, vera.password)).statusCode, 403, 'с верным паролем не войти');

  // Задачи не потерялись и не остались за уволенной, строки ушли вместе с ними.
  for (const id of [one, two]) {
    const now = (await request(boss, id)).now;
    assert.equal(now.length, 1);
    assert.notEqual(now[0].person, 'Вера Уходящая');
    assert.notEqual(now[0].person, null, 'у задачи есть новый хозяин');
  }
  const holders = new Set(await heldBy());
  assert.ok(!holders.has(vera.id), 'за уволенной не осталось ни одной строки');
  const free = await start(boss, calls, { who: mate.id });
  assert.equal((await request(boss, free)).status, 'active');
  const taker = (await mine(boss, one)).length ? boss : mate;
  await work(t, taker, one);
  await work(t, boss, one);
  assert.equal((await request(boss, one)).status, 'done', 'заявка дошла до конца без неё');
  assert.equal((await ok(hr.get(`/rows/${card}`))).row.data.st_status, 'dismissed');
});

test('готовый процесс «Увольнение» делает то же и доводит до расчёта', async () => {
  const { id: mateCard } = await ok(hr.post(`/users/${mate.id}/card`));
  const { row } = await ok(hr.get(`/rows/${mateCard}`));
  await ok(hr.patch(`/rows/${mateCard}`, { version: row.version, data: { st_rate: '2000', st_hired: '2020-01-01' } }));
  const id = await start(hr, await t.id('processes', 'dismissal'), { ds_person: [mateCard], ds_reason: 'По желанию', ds_last: ourToday() });
  await t.settle();
  assert.equal((await mate.get('/me')).status, 401, 'вход закрылся первым же шагом');
  const doer = (await mine(boss, id)).length ? boss : stranger;
  await work(t, doer, id);
  assert.ok((await mine(others.finance, id)).length, `дальше сверяет финансист: ${JSON.stringify((await request(hr, id)).now)}`);
});
