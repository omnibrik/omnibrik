import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import type { ConditionStep, RecordStep, TotalStep } from '@crm/shared/process';
import type { StartManyReply, TaskDetail } from '@crm/shared/runtime';
import { draft, edit, makeBase, ok, publish, start, testApp, view, when, type TestApp } from './bricks-kit.ts';
import { refreshMoney } from '../src/core/rates.ts';
import { nextRun } from '../src/modules/engine/time.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());

const end = (id: string, label: string) => ({ id, kind: 'end' as const, label, outcome: 'ok' as const });

test('30 одновременных продаж последних 10 штук: ровно 10 прошли, остаток не ушёл в минус', async () => {
  const goods = await makeBase(t, { Товар: { type: 'text' }, Остаток: { type: 'number' }, Выручка: { type: 'money', currency: 'USD' } });
  const [lamp, chair] = [await goods.add({ Товар: 'Лампа', Остаток: 10, Выручка: '0' }), await goods.add({ Товар: 'Стул', Остаток: 1 })];
  const sale = (o: Partial<RecordStep> = {}): RecordStep => ({
    id: 'take', kind: 'record', op: 'update', baseId: goods.id, target: 'ref:data.item', filter: everything,
    set: [{ fieldId: goods.f.Остаток, op: 'sub', value: { ref: 'data.count' }, min: { value: 0 } }, { fieldId: goods.f.Выручка, op: 'add', value: { value: 2000 } }], ...o,
  });
  const form = [{ id: 'item', name: 'Товар', type: 'link' as const, linkBaseId: goods.id, required: true }, { id: 'count', name: 'Сколько', type: 'number' as const, required: true }];
  const p = await publish(t, { form, steps: [sale({ branches: [{ id: 'yes', label: 'Хватило', rule: null, steps: [end('sold', 'Продано')] }, { id: 'no', label: 'Не хватило', rule: null, steps: [end('none', 'Нет в наличии')] }] })] });
  const ids = await Promise.all(Array.from({ length: 30 }, () => start(t.admin, p, { data: { item: [lamp], count: 1 } })));
  const results = await t.sql<{ result: string; n: number }[]>`select result, count(*) as n from requests where id = any(${ids}::uuid[]) group by result order by n`;
  assert.deepEqual(results.map((r) => [r.result, r.n]), [['Продано', 10], ['Нет в наличии', 20]]);
  assert.deepEqual(await goods.row(lamp), { Товар: 'Лампа', Остаток: 0, Выручка: 20_000 }, 'у неудачной продажи не меняется и выручка');

  // Без ветки заявка останавливается, а после пополнения шаг можно повторить.
  const strict = await publish(t, { form, steps: [sale()] });
  const stuck = await start(t.admin, strict, { data: { item: [chair], count: 3 } });
  const error = await view(t, stuck);
  assert.equal(error.status, 'error');
  assert.match(error.error!, /Не хватает: в строке «Стул» стало бы «Остаток» -2, а меньше 0 нельзя/);
  await ok(edit(t, chair, { [goods.f.Остаток]: 7 }));
  await ok(t.admin.post(`/requests/${stuck}/retry`));
  assert.deepEqual([(await view(t, stuck)).status, (await goods.row(chair)).Остаток], ['done', 4]);

  const wrong = await draft(t, { form, steps: [sale({ op: 'create', branches: undefined }), sale({ id: 'text', set: [{ fieldId: goods.f.Товар, op: 'add', value: { value: 'x' } }], branches: [{ id: 'a', label: 'Хватило', rule: null, steps: [] }, { id: 'b', label: 'Не хватило', rule: null, steps: [] }] })] });
  const issues = await wrong.issues();
  assert.match(issues, /take: .*только у строки, которая уже есть/s);
  assert.match(issues, /text: .*только у числа и денег/s);
  assert.match(issues, /text: .*Ветка «Не хватило» никогда не сработает/s);
});

test('подсчёт по базе: количество, суммы, края и порядок; разные валюты только через набор курсов', async () => {
  const [{ id: rates }] = await t.sql<{ id: string }[]>`select id from rate_sets where archived_at is null order by position limit 1`;
  await t.sql`insert into currencies (code, name, symbol, digits) values ('USD', 'Доллар', '$', 2), ('EUR', 'Евро', '€', 2) on conflict (code) do update set archived_at = null`;
  await t.sql`insert into settings (key, value) values ('currency', '"USD"') on conflict (key) do update set value = excluded.value`;
  await t.sql`insert into rates (set_id, code, rate) values (${rates}, 'EUR', 2)`;
  await refreshMoney(t.sql);
  const b = await makeBase(t, { Имя: { type: 'text' }, Число: { type: 'number' }, Валюта: { type: 'currency' }, Сумма: { type: 'money', currencyField: 'Валюта' }, День: { type: 'date' }, Вид: { type: 'list', options: [{ id: '', label: 'Свой' }, { id: '', label: 'Чужой' }] } });
  const [own] = (await ok(t.admin.get(`/bases/${b.id}`))).fields.find((f: any) => f.name === 'Вид').options;
  for (const x of [{ Имя: 'а', Число: 0.1, Валюта: 'USD', Сумма: '10', День: '2026-05-01' }, { Имя: 'б', Число: 0.2, Валюта: 'EUR', Сумма: '5', День: '2026-03-01' }, { Имя: 'в', Число: 3, Валюта: 'USD', Сумма: '1', День: '2026-04-01' }, { Имя: 'г', Вид: 'Чужой', Число: 100 }]) await b.add({ Вид: 'Свой', ...x });
  const total = (id: string, o: Partial<TotalStep>): TotalStep => ({ id, kind: 'total', baseId: b.id, filter: when(b.f.Вид, 'eq', own.id), op: 'count', of: null, field: { id, name: id, type: 'number' }, ...o });
  const [number, money, day] = [b.f.Число, b.f.Сумма, b.f.День];
  const usd = (id: string) => ({ id, name: id, type: 'money' as const, currency: 'USD' });
  const p = await publish(t, {
    steps: [
      total('n', {}), total('all', { filter: everything }), total('sum', { op: 'sum', of: number }), total('avg', { op: 'avg', of: number }), total('max', { op: 'max', of: number }), total('early', { op: 'min', of: day, field: { id: 'early', name: 'early', type: 'date' } }),
      total('usd', { op: 'sum', of: money, field: usd('usd'), rates: { setId: null } }), total('top', { op: 'max', of: money, field: usd('top'), rates: { setId: rates } }), total('one', { op: 'sum', of: money, field: usd('one'), filter: when(b.f.Валюта, 'eq', 'USD') }),
      total('last', { op: 'last', of: b.f.Имя, order: day, field: { id: 'last', name: 'last', type: 'text' } }), total('none', { op: 'sum', of: number, filter: when(b.f.Имя, 'eq', 'нет такого') }), total('empty', { op: 'first', of: number, filter: when(b.f.Имя, 'eq', 'нет такого') }),
    ],
  });
  const { data, error: failed } = await view(t, await start(t.admin, p));
  assert.equal(failed, null);
  assert.deepEqual(data, { n: 3, all: 4, sum: 3.3, avg: 1.1, max: 3, early: '2026-03-01', usd: 2_100, top: 1_000, one: 1_100, last: 'а', none: 0 });

  const mixed = await publish(t, { steps: [total('usd', { op: 'sum', of: money, field: usd('usd') })] });
  assert.match((await view(t, await start(t.admin, mixed))).error!, /Суммы в разных валютах: EUR и USD. Выберите в этом шаге набор курсов/);
});

test('случайная доля: примерно столько, сколько просили, у новичков все, а при возврате ветка та же', async () => {
  const lot: ConditionStep = {
    id: 'lot', kind: 'condition', question: 'Проверять?',
    branches: [{ id: 'check', label: 'Проверить', rule: null, share: { expr: 'если({data.fresh}; 100; 30)' }, steps: [{ id: 'mark', kind: 'calc', field: { id: 'seen', name: 'Проверено', type: 'number' }, expr: '1' }] }, { id: 'skip', label: 'Пропустить', rule: null, steps: [] }],
  };
  const form = [{ id: 'fresh', name: 'Новичок', type: 'bool' as const }];
  const p = await publish(t, { form, steps: [lot] });
  const run = (fresh: boolean, n: number) => Promise.all(Array.from({ length: n }, () => start(t.admin, p, { data: { fresh } })));
  const share = async (ids: string[]) => (await t.sql<{ n: number }[]>`select count(*) as n from requests where id = any(${ids}::uuid[]) and data ? 'seen'`)[0].n;
  const n = await share(await run(false, 120));
  assert.ok(n > 14 && n < 60, `из 120 выбрано ${n}`);
  const all = await run(true, 20);
  assert.equal(await share(all), 20);
  assert.match((await view(t, all[0])).log.find((l) => l.kind === 'condition')!.text, /^Проверять\?: Проверить\. Случайный выбор: выпало [\d,]+ из 100$/);

  const back = await publish(t, {
    form, steps: [{ id: 'do', kind: 'task', who: { kind: 'starter' }, action: 'делает', form: [{ id: 'fresh', name: 'Новичок', type: 'bool' }, { id: 'again', name: 'Ещё раз', type: 'bool' }], due: null, late: 'remind', watchers: [] }, lot,
      { id: 'if', kind: 'condition', question: 'Повторить?', branches: [{ id: 'r', label: 'Да', rule: when('data.again', 'eq', true), steps: [{ id: 'go', kind: 'goto', target: 'do' }] }, { id: 'e', label: 'Нет', rule: null, steps: [] }] }],
  });
  for (let i = 0; i < 6; i++) {
    const requestId = await start(t.admin, back);
    for (const data of [{ fresh: false, again: true }, { fresh: true, again: true }, { fresh: false, again: false }]) {
      const [task] = (await ok(t.admin.get('/tasks'))).filter((x: any) => x.requestId === requestId);
      await ok(t.admin.post(`/tasks/${task.id}/complete`, { data }));
    }
    const taken = (await view(t, requestId)).log.filter((l) => l.text.startsWith('Проверять?')).map((l) => l.text.split('.')[0]);
    assert.equal(taken.length, 3);
    assert.equal(new Set(taken).size, 1, 'доля изменилась, а ветка заявки прежняя');
  }
  assert.match(await (await draft(t, { steps: [{ ...lot, branches: [{ ...lot.branches[0], share: { value: 130 } }, lot.branches[1]] }] })).issues(), /lot: .*от 0 до 100 процентов/);
});

test('поля по условию: «обязательно, когда» не обойти прямым запросом, скрытое не требуется и не сохраняется', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Статус: { type: 'list', options: [{ id: '', label: 'Новый' }, { id: '', label: 'Отказ' }] }, Причина: { type: 'text' }, Скидка: { type: 'number' }, Почему: { type: 'text', required: false } });
  const options = (await ok(t.admin.get(`/bases/${b.id}`))).fields.find((f: any) => f.name === 'Статус').options;
  const [fresh, refused] = options.map((o: any) => o.id);
  const old = await b.add({ Имя: 'Старая', Статус: refused });
  await ok(t.admin.patch(`/fields/${b.f.Причина}`, { requiredWhen: when(b.f.Статус, 'eq', refused) }));
  await ok(t.admin.patch(`/fields/${b.f.Скидка}`, { showWhen: when(b.f.Статус, 'eq', fresh) }));
  await ok(t.admin.patch(`/fields/${b.f.Почему}`, { showWhen: when(b.f.Скидка, 'gt', 0), required: true }));
  const post = (data: object) => t.admin.post(`/bases/${b.id}/rows`, { data });
  const { Имя, Статус, Причина, Скидка, Почему } = b.f;

  const bare = await post({ [Имя]: 'А', [Статус]: refused });
  assert.deepEqual([bare.status, bare.body.error.fields], [400, { [Причина]: 'Заполните поле' }]);
  assert.equal((await post({ [Имя]: 'А', [Статус]: fresh, [Скидка]: 5 })).body.error.fields[Почему], 'Заполните поле');
  const hidden = await ok(post({ [Имя]: 'Б', [Статус]: refused, [Причина]: 'дорого', [Скидка]: 5, [Почему]: 'просил' }));
  assert.deepEqual(hidden.row.data, { [Имя]: 'Б', [Статус]: refused, [Причина]: 'дорого' }, 'скрытое по цепочке тоже отброшено');
  const id = (await ok(post({ [Имя]: 'В', [Статус]: fresh, [Скидка]: 5, [Почему]: 'постоянный' }))).row.id;
  const move = await edit(t, id, { [Статус]: refused });
  assert.deepEqual([move.status, Object.keys(move.body.error.fields)], [400, [Причина]], 'причина стала нужна из-за этой правки, хотя её не прислали');
  await ok(edit(t, old, { [Имя]: 'Правка старой' }));
  assert.equal((await edit(t, old, { [Причина]: '' })).status, 400);
  await ok(edit(t, id, { [Статус]: refused, [Причина]: 'передумал', [Скидка]: 50 }));
  assert.equal((await b.row(id)).Скидка, 5, 'сохранённое раньше остаётся, новое в скрытое поле не пишется');

  assert.match((await t.admin.del(`/fields/${Статус}`)).body.error.message, /зависит, когда показывать или требовать поле «Причина»/);
  assert.match((await t.admin.patch(`/fields/${Статус}`, { options: [options[0]] })).body.error.message, /От варианта «Отказ» зависит/);
  assert.equal((await t.admin.patch(`/fields/${Скидка}`, { showWhen: when(Почему, 'filled') })).status, 400, 'круг из условий');

  // То же в форме процесса: условие смотрит и на поле, заполненное при запуске.
  const p = await publish(t, {
    form: [{ id: 'kind', name: 'Вид', type: 'list', required: true, options: [{ id: 'org', label: 'Компания' }, { id: 'man', label: 'Человек' }] }, { id: 'bin', name: 'БИН', type: 'text', showWhen: when('kind', 'eq', 'org'), required: true }],
    steps: [{ id: 'do', kind: 'task', who: { kind: 'starter' }, action: 'проверяет', due: null, late: 'remind', watchers: [], form: [
      { id: 'paper', name: 'Устав', type: 'text', showWhen: when('kind', 'eq', 'org') }, { id: 'bad', name: 'Есть замечания', type: 'bool' }, { id: 'note', name: 'Какие', type: 'long', requiredWhen: when('bad', 'eq', true) },
    ] }],
  });
  assert.equal((await t.admin.post(`/processes/${p}/start`, { data: { kind: 'org' } })).body.error.fields.bin, 'Заполните поле');
  const requestId = await start(t.admin, p, { data: { kind: 'man', bin: '123' } });
  assert.deepEqual((await view(t, requestId)).data, { kind: 'man' });
  const [task] = (await ok(t.admin.get('/tasks'))).filter((x: any) => x.requestId === requestId);
  const detail: TaskDetail = await ok(t.admin.get(`/tasks/${task.id}`));
  assert.deepEqual(detail.form.map((f) => f.id), ['bad', 'note'], 'условие по прошлой форме посчитал сервер');
  assert.equal((await t.admin.post(`/tasks/${task.id}/complete`, { data: { bad: true, paper: 'х' } })).body.error.fields.note, 'Заполните поле');
  await ok(t.admin.post(`/tasks/${task.id}/complete`, { data: { bad: true, paper: 'х', note: 'нет печати' } }));
  assert.deepEqual((await view(t, requestId)).data, { kind: 'man', bad: true, note: 'нет печати' });
});

test('запуск по выбранным строкам: каждая со своими правами, неудачные названы', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  const other = await makeBase(t, { Имя: { type: 'text' } });
  const p = await publish(t, { start: { kind: 'row', baseId: b.id, on: 'create', filter: when(b.f.Имя, 'eq', 'никогда') }, form: [{ id: 'why', name: 'Зачем', type: 'text', required: true }], title: `{{row.${b.f.Имя}}}: {{data.why}}`, steps: [end('e', 'Готово')] });
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const roleId = await t.id('roles', 'lead');
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${roleId}, 'base', ${b.id}, ${t.sql.json({ view: 'own', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [] })}), (${roleId}, 'process', ${p}, ${t.sql.json({ start: true, watch: 'none', edit: false })})
    on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
  const [mine, foreign, wrong] = [await b.add({ Имя: 'Моя' }), await b.add({ Имя: 'Чужая' }), await other.add({ Имя: 'Не та база' })];
  await t.sql`update rows set owner_id = ${lead.id} where id = ${mine}`;
  assert.equal((await lead.post(`/processes/${p}/start-many`, { rowIds: [mine], data: {} })).body.error.fields.why, 'Заполните поле');
  const r: StartManyReply = await ok(lead.post(`/processes/${p}/start-many`, { rowIds: [mine, foreign, mine], data: { why: 'проверка' } }));
  assert.deepEqual([r.done.map((x) => x.rowId), r.failed.map((x) => x.rowId)], [[mine], [foreign]]);
  assert.equal((await view(t, r.done[0].requestId)).title, 'Моя: проверка');
  const all: StartManyReply = await ok(t.admin.post(`/processes/${p}/start-many`, { rowIds: [mine, foreign, wrong], data: { why: 'всё' } }));
  assert.deepEqual([all.done.length, all.failed], [2, [{ rowId: wrong, message: 'Этот процесс начинается со строки другой базы' }]]);
  assert.equal((await ok(t.admin.get('/directory'))).processes.find((x: any) => x.id === p).startBaseId, b.id);
});

test('расписание: минуты, часы, дни недели, конец месяца и рабочие дни', () => {
  const w = { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: ['2027-01-01', '2027-01-04'], timezone: 'Asia/Karachi' };
  const next = (s: object, from: string) => nextRun({ kind: 'schedule', every: 'day', day: 1, time: '10:00', ...s }, new Date(from), w).toLocaleString('sv-SE', { timeZone: w.timezone }).slice(0, 16);
  // 29 декабря 2026 года вторник, 10:07 по часам компании.
  const now = '2026-12-29T05:07:00Z';
  assert.equal(next({ every: 'min', n: 15 }, now), '2026-12-29 10:15');
  assert.equal(next({ every: 'hour', n: 6 }, now), '2026-12-29 12:00');
  assert.equal(next({ every: 'min', n: 30, workdays: true }, '2026-12-31T18:50:00Z'), '2027-01-05 00:00');
  assert.equal(next({ every: 'week', days: [2, 4] }, now), '2026-12-31 10:00');
  assert.equal(next({ every: 'month', last: true }, now), '2026-12-31 10:00');
  assert.equal(next({ every: 'month', last: true, workdays: true }, '2027-01-30T05:07:00Z'), '2027-02-26 10:00');
  assert.equal(next({ every: 'month', day: 2, workdays: true }, now), '2027-01-05 10:00', 'второе выпало на выходные и праздник');
  // Старые расписания считаются как раньше.
  assert.deepEqual([next({}, now), next({ every: 'week', day: 1 }, now), next({ every: 'month', day: 15 }, now)], ['2026-12-30 10:00', '2027-01-04 10:00', '2027-01-15 10:00']);
});
