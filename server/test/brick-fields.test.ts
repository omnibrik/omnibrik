// Какие строки и кого можно выбрать, начальное значение, согласие и итоги: всё решает сервер, где бы поле ни записывали.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { inTotals } from '@crm/shared/choose';
import { everything, type FieldDef, type Filter } from '@crm/shared/fields';
import type { FormField, RecordStep, Step } from '@crm/shared/process';
import { forgetHits } from '../src/core/bus.ts';
import { drain } from '../src/core/events.ts';
import { draft, edit, makeBase, ok, publish, start, testApp, view, when, type Client, type TestApp } from './bricks-kit.ts';
import { NOBODY } from './guard-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());

const STATUS = { type: 'list', options: [{ id: '', label: 'Свободен' }, { id: '', label: 'Выдан' }] } as const;
const setField = (id: string, patch: Partial<Record<keyof FieldDef, unknown>>) => t.admin.patch(`/fields/${id}`, patch);
const fieldsOf = async (u: Client, baseId: string): Promise<FieldDef[]> => (await ok(u.get(`/bases/${baseId}`))).fields;
const optionsOf = async (baseId: string, field: string): Promise<Record<string, string>> => Object.fromEntries((await fieldsOf(t.admin, baseId)).find((f) => f.id === field)!.options!.map((o) => [o.label, o.id]));
const same = (field: string, ref: string): Filter => ({ match: 'all', items: [{ id: 'c', field, op: 'eq', value: { ref } }] });
const end: Step = { id: 'end', kind: 'end', label: 'Готово', outcome: 'ok' };
const grant = (role: string, object: 'base' | 'process', id: string, rights: object) => t.sql`insert into grants (role_id, object, object_id, rights) select id, ${object}, ${id}, ${t.sql.json(rights as never)} from roles where key = ${role} on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
const START = { start: true, watch: 'own', edit: false };
let n = 0;
/** Сотрудник со своей ролью: права одной проверки не достаются другой. */
async function worker(bases: Record<string, object>, processes: string[] = []): Promise<Client & { role: string }> {
  const key = `brick_${++n}`;
  const [{ id }] = await t.sql<{ id: string }[]>`insert into roles (key, name) values (${key}, ${key}) returning id`;
  for (const [base, rights] of Object.entries(bases)) await grant(key, 'base', base, { ...NOBODY, ...rights });
  for (const p of processes) await grant(key, 'process', p, START);
  return { ...(await t.user({ roles: [key] })), role: id };
}
const refused = (r: { status: number; body: any }, field: string, text: RegExp, code = 'bad') => {
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error.code, code);
  assert.match(r.body.error.fields[field] ?? '', text, JSON.stringify(r.body));
};

/** Велосипеды и прокат: выбрать можно только свободный. */
async function rental() {
  const bikes = await makeBase(t, { Модель: { type: 'text' }, Статус: { ...STATUS } as never, Город: { type: 'text' } });
  const status = await optionsOf(bikes.id, bikes.f.Статус);
  const free = when(bikes.f.Статус, 'eq', status.Свободен);
  const rents = await makeBase(t, { Велосипед: { type: 'link', linkBaseId: bikes.id, where: free }, Заметка: { type: 'text' } });
  const bike = (name: string, state: 'Свободен' | 'Выдан' = 'Свободен', city = 'Лондон') => bikes.add({ Модель: name, Статус: status[state], Город: city });
  const take: RecordStep = { id: 'take', kind: 'record', op: 'update', baseId: bikes.id, target: 'ref:data.bike', filter: everything, set: [{ fieldId: bikes.f.Статус, value: { value: status.Выдан } }] };
  const form: FormField[] = [{ id: 'bike', name: 'Велосипед', type: 'link', linkBaseId: bikes.id, required: true, where: free }];
  /** Строка стала неподходящей давно: это уже не «только что заняли». */
  const old = (id: string) => t.sql`update rows set updated_at = now() - interval '2 days' where id = ${id}`;
  return { bikes, rents, status, free, bike, take, form, old };
}

test('двое одновременно берут последний свободный велосипед: первый получает, второй узнаёт, что его только что заняли', async () => {
  const { bike, take, form } = await rental();
  const process = await publish(t, { form, steps: [take, end] });
  const one = await worker({ [form[0].linkBaseId!]: {} }, [process]);
  const people = [one, ...(await Promise.all(Array.from({ length: 5 }, () => t.user({ roles: [] }))))];
  for (const p of people.slice(1)) await t.sql`insert into user_roles (user_id, role_id) values (${p.id}, ${one.role})`;
  for (let round = 0; round < 3; round++) {
    const last = await bike(`Последний ${round}`);
    const replies = await Promise.all(people.map((p) => p.post(`/processes/${process}/start`, { data: { bike: [last] } })));
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 400, 400, 400, 400, 400]);
    for (const r of replies.filter((x) => x.status !== 200)) {
      refused(r, 'bike', /Эту строку только что заняли/, 'taken');
      assert.match(r.body.error.message, /Поле «Велосипед»: эту строку только что заняли/);
    }
  }
  const [{ count }] = await t.sql<{ count: number }[]>`select count(*)::int as count from requests where process_id = ${process}`;
  assert.equal(count, 3, 'от отказанных запусков заявок не остаётся');
});

test('условие проверяют карточка, правка, массовое действие, импорт, шаг процесса, выданная строка и личный кабинет, а уже выбранное не мешает править остальное', async () => {
  const { bikes, rents, status, bike, old } = await rental();
  const [good, busy] = [await bike('Свободный'), await bike('Занятый', 'Выдан')];
  await old(busy);
  const bad = /Эта строка не подходит/;
  refused(await t.admin.post(`/bases/${rents.id}/rows`, { data: { [rents.f.Велосипед]: [busy] } }), rents.f.Велосипед, bad);
  const rent = await rents.add({ Велосипед: [good] });
  // Велосипед ушёл к другому, а строка проката с ним остаётся: соседнее поле правится, и то же значение ошибкой не считается.
  await ok(edit(t, good, { [bikes.f.Статус]: status.Выдан }));
  await ok(edit(t, rent, { [rents.f.Заметка]: 'Продлили' }));
  await ok(edit(t, rent, { [rents.f.Велосипед]: [good], [rents.f.Заметка]: 'Ещё раз' }));
  refused(await edit(t, rent, { [rents.f.Велосипед]: [busy] }), rents.f.Велосипед, bad);
  const bulk = await ok(t.admin.post(`/bases/${rents.id}/bulk`, { ids: [rent], action: 'edit', data: { [rents.f.Велосипед]: [busy] } }));
  assert.match(bulk.errors[0].message, /Поле «Велосипед»: эта строка не подходит/);

  // Импорт называет такую строку ещё при проверке файла.
  const free = await bike('Для импорта');
  const form = new FormData();
  form.append('file', new Blob(['Велосипед;Заметка\nЗанятый;первая\nДля импорта;вторая']), 'прокат.csv');
  const sent = new Response(form);
  const file = await t.app.inject({ method: 'POST', url: `/api/bases/${rents.id}/import`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': sent.headers.get('content-type')! }, payload: Buffer.from(await sent.arrayBuffer()) });
  const body = { columns: [{ index: 0, fieldId: rents.f.Велосипед }, { index: 1, fieldId: rents.f.Заметка }], mode: 'create' };
  const check = await ok(t.admin.post(`/imports/${file.json().id}/check`, body));
  assert.deepEqual([check.create, check.errorCount, check.errors.map((e: any) => [e.line, e.column])], [1, 1, [[2, 'Велосипед']]]);
  assert.match(check.errors[0].message, bad);
  await ok(t.admin.post(`/imports/${file.json().id}/run`, body));
  for (let i = 0; i < 1500 && (await ok(t.admin.get(`/imports/${file.json().id}`))).status === 'running'; i++) await new Promise((go) => setTimeout(go, 20));
  assert.deepEqual((await t.sql`select data ->> ${rents.f.Заметка} as note, data -> ${rents.f.Велосипед} ->> 0 as bike from rows where base_id = ${rents.id} and id <> ${rent}`).map((r) => [r.note, r.bike]), [['вторая', free]]);

  // Шаг «Строка в базе» останавливается с понятной причиной, а не пишет неподходящее.
  const process = await publish(t, { form: [{ id: 'any', name: 'Любой', type: 'link', linkBaseId: bikes.id }], steps: [{ id: 'new', kind: 'record', op: 'create', baseId: rents.id, target: '', filter: everything, set: [{ fieldId: rents.f.Велосипед, value: { ref: 'data.any' } }] } as RecordStep, end] });
  const request = await start(t.admin, process, { data: { any: [busy] } });
  await drain(t.sql);
  const seen = await view(t, request);
  assert.equal(seen.status, 'error');
  assert.match(JSON.stringify(seen), /Поле «Велосипед»: эта строка не подходит/);

  // Выданная строка: получатель выбирает из подходящих, хотя сама база ему закрыта.
  const give = { id: 'i', kind: 'issue', baseId: rents.id, filter: everything, who: { kind: 'starter' }, perTake: 1, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [rents.f.Велосипед] } as unknown as Step;
  const work = { id: 'w', kind: 'task', who: { kind: 'starter' }, action: 'звонит', form: [], due: null, late: 'remind', watchers: [] } as unknown as Step;
  const issuing = await publish(t, { form: [], steps: [give, work, end] });
  const u = await worker({ [bikes.id]: {} }, [issuing]);
  const run = await start(u, issuing);
  await drain(t.sql);
  const [given] = await t.sql<{ id: string }[]>`select id from issued_rows where request_id = ${run}`;
  assert.deepEqual((await ok(u.post(`/issued/${given.id}/pick`, { field: rents.f.Велосипед }))).rows.map((r: any) => r.id), [free]);
  refused(await u.patch(`/issued/${given.id}`, { data: { [rents.f.Велосипед]: [busy] } }), rents.f.Велосипед, bad);

  // Личный кабинет: своя карточка сотрудника.
  const staff = await t.id('bases', 'staff');
  const { id: own } = await ok(t.admin.post(`/bases/${staff}/fields`, { name: 'Служебный велосипед', type: 'link', linkBaseId: bikes.id, where: when(bikes.f.Статус, 'eq', status.Свободен) }));
  await ok(t.admin.post(`/bases/${staff}/rows`, { data: { st_name: 'Проверка', st_user: u.id } }));
  const { settings } = await ok(t.admin.get('/settings/cabinet'));
  await ok(t.admin.put('/settings/cabinet', { blocks: settings.blocks, fields: settings.fields.map((f: any) => (f.id === own ? { ...f, mode: 'edit' } : f)), roles: settings.roles }));
  assert.deepEqual((await ok(u.post('/cabinet/pick', { field: own }))).rows.map((r: any) => r.id), [free]);
  refused(await u.put('/cabinet/fields', { data: { [own]: [busy] } }), own, bad);
  await ok(u.put('/cabinet/fields', { data: { [own]: [free] } }));
});

test('город велосипеда равен городу клиента: в базе и в форме список ждёт клиента, потом показывает подходящее', async () => {
  const { bikes, bike } = await rental();
  const [london, paris] = [await bike('Лондонский'), await bike('Парижский', 'Свободен', 'Париж')];
  const clients = await makeBase(t, { Имя: { type: 'text' }, Город: { type: 'text' } });
  const anna = await clients.add({ Имя: 'Анна', Город: 'Париж' });
  const orders = await makeBase(t, { Клиент: { type: 'link', linkBaseId: clients.id } });
  const { id: field } = await ok(t.admin.post(`/bases/${orders.id}/fields`, { name: 'Велосипед', type: 'link', linkBaseId: bikes.id, where: same(bikes.f.Город, `row.${orders.f.Клиент}.${clients.f.Город}`) }));
  const u = await worker({ [bikes.id]: {}, [clients.id]: {}, [orders.id]: {} });
  const list = async (url: string, data: object) => ok(u.post(url, { field: url.startsWith('/bases') ? field : 'bike', data }));
  assert.match((await list(`/bases/${orders.id}/pick`, {})).why, /Сначала заполните «Клиент»/);
  assert.deepEqual((await list(`/bases/${orders.id}/pick`, { [orders.f.Клиент]: [anna] })).rows.map((r: any) => r.title), ['Парижский']);
  refused(await u.post(`/bases/${orders.id}/rows`, { data: { [field]: [paris] } }), field, /Сначала заполните «Клиент»/);
  refused(await u.post(`/bases/${orders.id}/rows`, { data: { [field]: [london], [orders.f.Клиент]: [anna] } }), field, /не подходит/);
  await ok(u.post(`/bases/${orders.id}/rows`, { data: { [field]: [paris], [orders.f.Клиент]: [anna] } }));
  // Само условие человеку без права на устройство баз не приходит: в нём названия и значения чужих полей.
  const mine = (await fieldsOf(u, orders.id)).find((f) => f.id === field)!;
  assert.deepEqual([mine.where, mine.picky], [undefined, true]);

  const form: FormField[] = [{ id: 'client', name: 'Клиент', type: 'link', linkBaseId: clients.id, required: true }, { id: 'bike', name: 'Велосипед', type: 'link', linkBaseId: bikes.id, required: true, where: same(bikes.f.Город, `data.client.${clients.f.Город}`) }];
  const again: Step = { id: 'again', kind: 'task', who: { kind: 'starter' }, action: 'меняет велосипед', form: [form[1]], due: null, late: 'remind', watchers: [] } as never;
  const process = await publish(t, { form, steps: [again, end] });
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${u.role}, 'process', ${process}, ${t.sql.json(START)})`;
  assert.match((await list(`/processes/${process}/pick`, {})).why, /Сначала заполните «Клиент»/);
  assert.deepEqual((await list(`/processes/${process}/pick`, { client: [anna] })).rows.map((r: any) => r.id), [paris]);
  refused(await u.post(`/processes/${process}/start`, { data: { client: [anna], bike: [london] } }), 'bike', /не подходит/);
  const run = await ok(u.post(`/processes/${process}/start`, { data: { client: [anna], bike: [paris] } }));
  await drain(t.sql);
  const [{ id: task }] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${run.requestId} and status = 'open'`;
  // Список следующей задачи знает клиента, выбранного при запуске.
  assert.deepEqual((await ok(u.post(`/tasks/${task}/pick`, { field: 'bike' }))).rows.map((r: any) => r.id), [paris]);
  for (const url of ['/directory', `/bases/${orders.id}`, `/tasks/${task}`, `/requests/${run.requestId}`, '/cabinet']) assert.doesNotMatch(JSON.stringify(await ok(u.get(url))), /"where":/, `${url}: условие не уходит тому, кто не меняет базы`);
});

test('кого можно выбрать: роли, команда, команда того, кто заполняет', async () => {
  const team = async (name: string, parentId: string | null = null): Promise<string> => (await ok(t.admin.post('/teams', { name, parentId }))).id;
  const service = await team('Сервис');
  const night = await team('Ночная смена', service);
  const sales = await team('Продажи Б');
  const u = await worker({});
  const [master, seller, guard] = [await t.user({ roles: ['junior'] }), await t.user({ roles: ['lead'] }), await t.user({ roles: ['junior'] })];
  const put = (who: Client, teamId: string) => t.sql`update users set team_id = ${teamId} where id = ${who.id}`;
  await put(u, service); await put(master, night); await put(seller, sales); await put(guard, sales);
  const junior = await t.id('roles', 'junior');
  const jobs = await makeBase(t, { Мастер: { type: 'user', people: { roles: [junior] } }, Помощник: { type: 'user', people: { team: service } }, Свой: { type: 'user', people: { team: 'mine', roles: [junior] } } });
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${u.role}, 'base', ${jobs.id}, ${t.sql.json({ ...NOBODY } as never)})`;
  const save = (data: Record<string, string>) => u.post(`/bases/${jobs.id}/rows`, { data });
  const no = /Этого сотрудника здесь выбрать нельзя/;
  refused(await save({ [jobs.f.Мастер]: seller.id }), jobs.f.Мастер, no);
  refused(await save({ [jobs.f.Помощник]: guard.id }), jobs.f.Помощник, no);
  refused(await save({ [jobs.f.Свой]: guard.id }), jobs.f.Свой, no);
  // Отдел включает команды внутри него.
  const row = (await ok(save({ [jobs.f.Мастер]: guard.id, [jobs.f.Помощник]: master.id, [jobs.f.Свой]: master.id }))).row;
  await put(master, sales);
  await ok(u.patch(`/rows/${row.id}`, { version: row.version, data: { [jobs.f.Помощник]: master.id, [jobs.f.Мастер]: master.id } }));

  const process = await publish(t, { form: [{ id: 'who', name: 'Кто поедет', type: 'user', required: true, people: { team: 'mine' } }], steps: [end] });
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${u.role}, 'process', ${process}, ${t.sql.json(START)})`;
  refused(await u.post(`/processes/${process}/start`, { data: { who: seller.id } }), 'who', no);
  await ok(u.post(`/processes/${process}/start`, { data: { who: u.id } }));
  // Роль, из которой выбирают, просто так не удалить: поле перестало бы принимать кого-либо.
  const usage = await ok(t.admin.get(`/roles/${junior}`));
  assert.match(JSON.stringify(usage.places), /Мастер/);
});

test('начальное значение получает только новая строка и только то поле, которое не прислали', async () => {
  const jobs = await makeBase(t, { Имя: { type: 'text' }, Число: { type: 'number' } });
  const before = await jobs.add({ Имя: 'Старая' });
  const add = async (name: string, more: object): Promise<string> => (await ok(t.admin.post(`/bases/${jobs.id}/fields`, { name, ...more }))).id;
  const kind = await add('Вид', { type: 'list', options: [{ label: 'Обычный' }, { label: 'Срочный' }] });
  const usual = (await optionsOf(jobs.id, kind)).Обычный;
  await ok(setField(kind, { initial: { value: usual }, required: true }));
  const [day, at, who, team, price, sure] = [
    await add('День', { type: 'date', initial: { ref: 'today' } }), await add('Время', { type: 'datetime', initial: { ref: 'now' } }), await add('Автор', { type: 'user', initial: { ref: 'me' } }),
    await add('Отдел', { type: 'team', initial: { ref: 'my.team' } }), await add('Цена', { type: 'money', currency: 'EUR', initial: { value: '12.5' } }), await add('Проверен', { type: 'bool', initial: { value: false } }),
  ];
  const data = async (id: string) => (await t.sql<{ data: Record<string, any> }[]>`select data from rows where id = ${id}`)[0].data;
  assert.deepEqual(Object.keys(await data(before)), [jobs.f.Имя], 'старая строка осталась как была');

  const u = await worker({ [jobs.id]: {} });
  const teamId = (await ok(t.admin.post('/teams', { name: 'Отдел начальных' }))).id;
  await t.sql`update users set team_id = ${teamId} where id = ${u.id}`;
  const made = await data((await ok(u.post(`/bases/${jobs.id}/rows`, { data: { [jobs.f.Имя]: 'Новая' } }))).row.id);
  assert.deepEqual([made[kind], made[who], made[team], made[price], made[sure]], [usual, u.id, teamId, 1250, false]);
  assert.match(made[day], /^\d{4}-\d\d-\d\d$/);
  assert.ok(Math.abs(Date.now() - Date.parse(made[at])) < 60_000);
  // Человек стёр значение сам: null это ответ, а не «не прислали».
  const bare = await data((await ok(u.post(`/bases/${jobs.id}/rows`, { data: { [jobs.f.Имя]: 'Без дня', [day]: null, [who]: null } }))).row.id);
  assert.deepEqual([bare[day] ?? null, bare[who] ?? null, bare[kind]], [null, null, usual]);
  refused(await u.post(`/bases/${jobs.id}/rows`, { data: { [kind]: null } }), kind, /Заполните поле/);

  const process = await publish(t, { form: [], steps: [{ id: 'new', kind: 'record', op: 'create', baseId: jobs.id, target: '', filter: everything, set: [{ fieldId: jobs.f.Имя, value: { value: 'Из процесса' } }] } as RecordStep, end] });
  await start(t.admin, process);
  await drain(t.sql);
  const [{ id: byStep }] = await t.sql<{ id: string }[]>`select id from rows where base_id = ${jobs.id} and data ->> ${jobs.f.Имя} = 'Из процесса'`;
  assert.deepEqual([(await data(byStep))[kind], (await data(byStep))[price]], [usual, 1250]);
  // Сотрудник, которого поле не принимает, начальным значением не становится: ошибся бы не тот, кто заполняет.
  await ok(setField(who, { people: { roles: [await t.id('roles', 'lead')] } }));
  assert.equal((await data((await ok(u.post(`/bases/${jobs.id}/rows`, { data: { [jobs.f.Имя]: 'Не тот' } }))).row.id))[who] ?? null, null);
  assert.equal((await setField(kind, { initial: { value: 'нет такого' } })).status, 400);
  assert.equal((await setField(day, { initial: { ref: 'me' } })).status, 400);
});

test('согласие: обязательное «Да или нет» с отметкой принимает только «Да», без отметки «Нет» тоже ответ', async () => {
  const people = await makeBase(t, { Имя: { type: 'text' }, Согласие: { type: 'bool', required: true, onlyYes: true }, Рассылка: { type: 'bool', required: true } });
  const save = (yes: unknown, more: object = {}) => t.admin.post(`/bases/${people.id}/rows`, { data: { [people.f.Согласие]: yes, [people.f.Рассылка]: false, ...more } });
  refused(await save(false), people.f.Согласие, /Подходит только «Да»/);
  refused(await save(null), people.f.Согласие, /Заполните поле/);
  const { row } = await ok(save(true));
  refused(await edit(t, row.id, { [people.f.Согласие]: false }), people.f.Согласие, /Подходит только «Да»/);
  // Отметку поставили позже: старое «Нет» не мешает править остальное.
  await ok(setField(people.f.Рассылка, { onlyYes: true }));
  await ok(edit(t, row.id, { [people.f.Имя]: 'Анна' }));

  const process = await publish(t, { start: { kind: 'link' }, form: [{ id: 'yes', name: 'Согласен с условиями', type: 'bool', required: true, onlyYes: true }], steps: [end] });
  await ok(t.admin.get(`/processes/${process}/link`));
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${process}`;
  const send = (yes: boolean) => t.app.inject({ method: 'POST', url: `/api/start/${token}`, remoteAddress: `198.51.100.${++n}`, payload: { data: { yes } } }).then((r) => ({ status: r.statusCode, body: r.json() }));
  refused(await send(false), 'yes', /Подходит только «Да»/);
  assert.equal((await send(true)).status, 200);
});

test('список не выдаёт значений поля, которого человек не видит', async () => {
  const { bikes, rents, bike, status } = await rental();
  const [good, busy] = [await bike('Доступный'), await bike('Недоступный', 'Выдан')];
  const u = await worker({ [bikes.id]: { hidden: [bikes.f.Статус] }, [rents.id]: {} });
  const list = () => u.post(`/bases/${rents.id}/pick`, { field: rents.f.Велосипед });
  const save = (id: string) => u.post(`/bases/${rents.id}/rows`, { data: { [rents.f.Велосипед]: [id] } });
  const shut = /строки отбираются по полю, которое вам не видно/;
  const first = await ok(list());
  assert.deepEqual(first.rows, []);
  assert.match(first.why, shut);
  // Ответ одинаков для подходящей и неподходящей строки: по нему статус не узнать.
  refused(await save(good), rents.f.Велосипед, shut);
  refused(await save(busy), rents.f.Велосипед, shut);
  await ok(t.admin.put('/choices/pickBlind', { value: 'show' }));
  try {
    assert.deepEqual((await ok(list())).rows.map((r: any) => r.id), [good]);
    await ok(save(good));
    // Подбор на счету: сравнивать со всё новыми значениями скрытого поля долго не дадут.
    const probe = await makeBase(t, { Что: { type: 'text' } });
    const { id: field } = await ok(t.admin.post(`/bases/${probe.id}/fields`, { name: 'Велосипед', type: 'link', linkBaseId: bikes.id, where: same(bikes.f.Статус, `row.${probe.f.Что}`) }));
    await t.sql`insert into grants (role_id, object, object_id, rights) values (${u.role}, 'base', ${probe.id}, ${t.sql.json({ ...NOBODY } as never)})`;
    let last = 200;
    for (let i = 0; i < 200 && last === 200; i++) last = (await u.post(`/bases/${probe.id}/pick`, { field, data: { [probe.f.Что]: `${status.Свободен}${i}` } })).status;
    assert.equal(last, 429);
  } finally {
    forgetHits();
    await ok(t.admin.put('/choices/pickBlind', { value: 'stop' }));
  }
});

test('итоги: номера не складываются, а как поступать с остальным, решает автор', async () => {
  const f = (name: string, more: Partial<FieldDef> = {}): FieldDef => ({ id: 'x', name, type: 'number', ...more });
  for (const name of ['Номер', 'Номер договора', '№', 'Код товара', 'Артикул', 'Год выпуска', 'Order number', 'ID']) assert.equal(inTotals(f(name)), false, name);
  for (const name of ['Количество', 'Часы', 'Номеров в отеле', 'Кодекс', 'Paid']) assert.equal(inTotals(f(name)), true, name);
  assert.deepEqual([inTotals(f('Номер', { total: true })), inTotals(f('Часы', { total: false })), inTotals(f('Код', { type: 'money' })), inTotals(f('Имя', { type: 'text' }))], [true, false, true, false]);
  const jobs = await makeBase(t, { Номер: { type: 'number' }, Часы: { type: 'number' } });
  await jobs.add({ Номер: 101, Часы: 2 });
  await jobs.add({ Номер: 205, Часы: 3 });
  const sums = async () => ok(t.admin.post(`/bases/${jobs.id}/totals`, { fields: [jobs.f.Номер, jobs.f.Часы] }));
  assert.deepEqual(await sums(), { [jobs.f.Часы]: [{ currency: null, sum: 5 }] });
  await ok(setField(jobs.f.Номер, { total: true }));
  await ok(setField(jobs.f.Часы, { total: false }));
  assert.deepEqual(await sums(), { [jobs.f.Номер]: [{ currency: null, sum: 306 }] });
});

test('устройство: на чём держится выбор, просто так не убрать, а процесс с ошибкой в условии не публикуется', async () => {
  const { bikes, rents, status, free } = await rental();
  const gone = await t.admin.del(`/fields/${bikes.f.Статус}`);
  assert.deepEqual([gone.status, /По этому полю отбирает строки поле «Велосипед»/.test(gone.body.error.message)], [400, true], JSON.stringify(gone.body));
  assert.equal((await setField(rents.f.Велосипед, { where: when('нет_такого', 'eq', 1) })).status, 400);
  assert.equal((await setField(rents.f.Велосипед, { where: same(bikes.f.Город, 'row.нет_такого') })).status, 400);
  const form = (where: Filter): FormField[] => [{ id: 'bike', name: 'Велосипед', type: 'link', linkBaseId: bikes.id, where }];
  assert.match(await (await draft(t, { form: form(when('нет_такого', 'eq', 1)), steps: [end] })).issues(), /start: /);
  assert.match(await (await draft(t, { form: form(same(bikes.f.Модель, 'data.bike')), steps: [end] })).issues(), /не может зависеть от него самого/);
  assert.match(await (await draft(t, { form: [{ id: 'who', name: 'Кто', type: 'user', people: { roles: ['00000000-0000-4000-8000-000000000000'] } }], steps: [end] })).issues(), /роли, из которой можно выбрать сотрудника, больше нет/);
  // Прежние процессы и базы без новых свойств открываются и работают как раньше.
  const plain = await publish(t, { form: [{ id: 'bike', name: 'Велосипед', type: 'link', linkBaseId: bikes.id }], steps: [end] });
  await ok(t.admin.post(`/processes/${plain}/start`, { data: { bike: [await bikes.add({ Модель: 'Любой', Статус: status.Выдан })] } }));
  await ok(setField(rents.f.Велосипед, { where: null }));
  await ok(t.admin.del(`/fields/${bikes.f.Статус}`));
  assert.ok(free);
});
