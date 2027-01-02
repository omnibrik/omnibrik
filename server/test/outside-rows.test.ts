// Строки базы в форме для человека без входа в CRM: видно только то, что отметил автор, и выбрать можно только то, что в списке. Одинаково в форме по ссылке, на сайте, в кабинете клиента и в задаче.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { emptyDef, type FormField } from '@crm/shared/process';
import { newPortalProcess } from '@crm/shared/portal';
import { NOBODY } from './guard-kit.ts';
import { noIds } from './helpers.ts';
import { draft, enter, fakeSender, forgetLimits, kit, makeBase, nextIp, ok, publish, step, testApp, type Browser, type TestApp } from './portal-kit.ts';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
let shop: Awaited<ReturnType<typeof makeBase>>;
let kinds: Awaited<ReturnType<typeof makeBase>>;
const R: Record<string, string> = {};
const KIND: Record<string, string> = {};
/** Услуга из каталога: рядом с названием цена и минуты. */
const what = (o: Partial<FormField> = {}): FormField => ({
  id: 'what', name: 'Услуга', type: 'link', linkBaseId: shop.id, required: true, where: { match: 'all', items: [{ id: 'w', field: shop.f.Каталог, op: 'eq', value: true }] }, outside: { show: [shop.f.Цена, shop.f.Минуты] }, ...o,
});
const inner = () => step('task', { id: 'inner', title: 'Принять', who: { kind: 'user', userId: k.master.id }, action: 'принимает', form: [] });

before(async () => {
  t = await testApp();
  fakeSender('email', 'email');
  k = await kit(t);
  kinds = await makeBase(t, { Имя: { type: 'text' }, Тайна: { type: 'text' } });
  KIND.hair = await kinds.add({ Имя: 'Волосы', Тайна: 'слово-один' });
  KIND.nail = await kinds.add({ Имя: 'Ногти', Тайна: 'слово-два' });
  shop = await makeBase(t, {
    Имя: { type: 'text' }, Каталог: { type: 'bool' }, Цена: { type: 'money' }, Минуты: { type: 'number' }, Себестоимость: { type: 'money' }, Мастер: { type: 'user' }, Личное: { type: 'text', personal: true }, Телефон: { type: 'phone', mask: 2 }, Вид: { type: 'link', linkBaseId: kinds.id },
  });
  R.cut = await shop.add({ Имя: 'Стрижка', Каталог: true, Цена: '1500', Минуты: 30, Себестоимость: '700', Мастер: k.master.id, Личное: 'личная-тайна', Телефон: '+12010000009', Вид: [KIND.hair] });
  R.nail = await shop.add({ Имя: 'Маникюр', Каталог: true, Цена: '2000', Минуты: 60, Вид: [KIND.nail] });
  R.hidden = await shop.add({ Имя: 'Внутренняя услуга', Каталог: false, Цена: '1' });
});
beforeEach(() => forgetLimits());
after(() => t.close());

type Door = { page: () => Promise<any>; pick: (body: object) => Promise<{ status: number; body: any }>; send: (data: object) => Promise<{ status: number; body: any }>; got: () => Promise<any> };
const http = async (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) => {
  const r = await t.app.inject({ method, url: `/api${url}`, remoteAddress: nextIp(), headers, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json() };
};
const last = async (id: string) => (await t.sql<{ data: any }[]>`select data from requests where process_id = ${id} order by created_at desc, no desc limit 1`)[0]?.data;
const linkOf = async (id: string) => (await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`)[0].token;

/** Форма по ссылке, форма на сайте, кабинет клиента и задача: в кабинете и человеку без входа. */
async function doors(form: () => FormField[]): Promise<Record<string, Door>> {
  const byLink = await publish(t, { start: { kind: 'link' }, title: 'Запись', teams: null, form: form(), steps: [inner()] });
  const token = await linkOf(byLink);
  const cabinet = await publish(t, { start: { kind: 'button' }, title: 'Запись из кабинета', teams: null, form: [...form(), { id: 'client', name: 'Клиент', type: 'link', linkBaseId: k.base.id }], steps: [inner()] });
  const asked = await publish(t, { start: { kind: 'button' }, title: 'Выбор', teams: null, form: [], steps: [step('task', { id: 'choose', title: 'Выберите услугу', who: { kind: 'external', label: 'Клиент' }, action: 'выбирает', form: form() }), inner()] });
  const own = await publish(t, { start: { kind: 'button' }, title: 'Выбор в кабинете', teams: null, form: [{ id: 'client', name: 'Клиент', type: 'link', linkBaseId: k.base.id }], steps: [step('task', { id: 'choose', title: 'Выберите услугу', who: { kind: 'external', label: 'Клиент' }, action: 'выбирает', form: form() }), inner()] });
  await k.save({
    site: { ...k.settings.site, forms: [byLink], sites: ['https://shop.example'] },
    processes: [...k.settings.processes.filter((p) => p.name === 'Ремонт'), { ...newPortalProcess(cabinet), name: 'Записаться', by: 'client', start: true }, { ...newPortalProcess(own), name: 'Выбрать', by: 'client', answers: ['choose'] }],
  });
  await k.invite(k.anna);
  const anna: Browser = await enter(t, 'anna@example.com');
  const { requestId } = await ok(t.admin.post(`/processes/${asked}/start`, { data: {} }));
  const mine = (await ok(t.admin.post(`/processes/${own}/start`, { data: { client: [k.anna] } }))).requestId;
  const [{ id: inside }] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${mine} and external is not null`;
  const task = async () => (await t.sql<{ token: string }[]>`select token from tasks where request_id = ${requestId} and external is not null`)[0].token;
  const site = { 'x-site': 'https://shop.example', 'x-crm': '1' };
  const x = await task();
  return {
    'форма по ссылке': { page: async () => (await http('GET', `/start/${token}`)).body, pick: (b) => http('POST', `/start/${token}/pick`, b), send: (data) => http('POST', `/start/${token}`, { data }), got: () => last(byLink) },
    'форма на сайте': {
      page: async () => (await http('GET', `/site/forms/${token}`, undefined, site)).body.page, pick: (b) => http('POST', `/site/forms/${token}/pick`, b, site), got: () => last(byLink),
      send: async (data) => { const { check } = (await http('GET', `/site/forms/${token}`, undefined, site)).body; await new Promise((r) => setTimeout(r, 1600)); return http('POST', `/site/forms/${token}`, { data, check }, site); },
    },
    'кабинет клиента': { page: () => ok(anna.get(`/portal/processes/${cabinet}`)), pick: (b) => anna.post(`/portal/processes/${cabinet}/pick`, b), send: (data) => anna.post(`/portal/processes/${cabinet}`, { data }), got: () => last(cabinet) },
    'задача в кабинете': { page: () => ok(anna.get(`/portal/tasks/${inside}`)), pick: (b) => anna.post(`/portal/tasks/${inside}/pick`, b), send: (data) => anna.post(`/portal/tasks/${inside}`, { data }), got: async () => (await t.sql<{ data: any }[]>`select data from requests where id = ${mine}`)[0].data },
    'задача без входа': { page: async () => (await http('GET', `/x/${x}`)).body, pick: (b) => http('POST', `/x/${x}/pick`, b), send: (data) => http('POST', `/x/${x}`, { data }), got: async () => (await t.sql<{ data: any }[]>`select data from requests where id = ${requestId}`)[0].data },
  };
}

test('Везде, где форму заполняет человек без входа, видно название и отмеченные поля подходящих строк, а чужую строку выбрать нельзя', async () => {
  for (const [name, d] of Object.entries(await doors(() => [what()]))) {
    const page = await d.page();
    const f = page.form.find((x: FormField) => x.id === 'what');
    assert.deepEqual(f, { id: 'what', name: 'Услуга', type: 'link', required: true, outside: { show: [] } }, `${name}: в форме нет ни условия, ни базы`);
    assert.ok(!page.form.some((x: FormField) => x.id === 'client'), name);
    const list = await d.pick({ field: 'what' });
    assert.equal(list.status, 200, `${name}: ${JSON.stringify(list.body)}`);
    assert.deepEqual(list.body.rows.map((r: any) => [r.id, r.title, r.about.map((x: any) => x.name)]), [[R.cut, 'Стрижка', ['Цена', 'Минуты']], [R.nail, 'Маникюр', ['Цена', 'Минуты']]], name);
    assert.match(list.body.rows[0].about[0].text, /1\s?500/, name);
    const text = JSON.stringify([page, list.body]);
    for (const secret of ['Внутренняя', 'личная-тайна', '2010000009', k.master.id, shop.id, shop.f.Цена, KIND.hair, 'Мастер Тайнов']) assert.ok(!text.includes(secret), `${name}: наружу ушло ${secret}`);
    assert.ok(!noIds(text).includes('700'), `${name}: наружу ушла закрытая цена`);
    assert.deepEqual((await d.pick({ field: 'what', q: 'мани' })).body.rows.map((r: any) => r.title), ['Маникюр'], name);
    assert.deepEqual((await d.pick({ field: 'what', q: 'тайна' })).body.rows, [], `${name}: поиск по закрытому полю ничего не находит`);
    assert.equal((await d.pick({ field: 'client' })).status, 404, name);
    // Строка не из списка, чужая база и выдуманный id отвечают одними словами.
    const refusals = [];
    for (const id of [R.hidden, k.anna, '0199f1c0-0000-7000-8000-000000000000', 'не-id']) refusals.push(await d.send({ what: [id] }));
    assert.deepEqual(refusals.map((r) => r.status), [400, 400, 400, 400], name);
    assert.equal(new Set(refusals.map((r) => JSON.stringify(r.body.error))).size, 1, `${name}: по ответу не понять, есть ли такая строка`);
    assert.equal((await d.send({ what: [R.cut, R.nail] })).status, 400, `${name}: можно выбрать только одну`);
    assert.equal((await d.send({})).status, 400, `${name}: поле обязательное`);
    forgetLimits();
    const sent = await d.send({ what: [R.cut] });
    assert.equal(sent.status, 200, `${name}: ${JSON.stringify(sent.body)}`);
    assert.deepEqual((await d.got()).what, [R.cut], name);
  }
});

test('Условие зависит от другого ответа. Подставленная чужая строка не помогает узнать, что в ней записано', async () => {
  const id = await publish(t, {
    start: { kind: 'link' }, title: 'Каталог', teams: null, steps: [inner()],
    form: [
      { id: 'kind', name: 'Вид', type: 'link', linkBaseId: kinds.id, where: { match: 'all', items: [{ id: 'k', field: kinds.f.Имя, op: 'eq', value: 'Волосы' }] }, outside: { show: [] } },
      what({ where: { match: 'all', items: [{ id: 'w', field: shop.f.Вид, op: 'has', value: { ref: 'data.kind' } }] }, outside: { show: [], many: true } }),
    ],
  });
  const token = await linkOf(id);
  const pick = async (data: object) => (await http('POST', `/start/${token}/pick`, { field: 'what', data })).body;
  assert.match((await pick({})).why, /Вид/);
  assert.deepEqual((await pick({ kind: [KIND.hair] })).rows.map((r: any) => r.title), ['Стрижка']);
  assert.deepEqual((await pick({ kind: [KIND.nail] })).rows, [], 'вида «Ногти» в списке нет, и подставить его нельзя');
  assert.equal((await http('POST', `/start/${token}`, { data: { kind: [KIND.hair], what: [R.nail] } })).status, 400);
  assert.equal((await http('POST', `/start/${token}`, { data: { kind: [KIND.nail], what: [R.nail] } })).status, 400);
  assert.equal((await http('POST', `/start/${token}`, { data: { what: [R.cut], kind: [KIND.hair] } })).status, 200);
});

test('Отметить личное, закрытое, файл или сотрудника нельзя, а строки показывает только тот, кто сам видит всю базу', async () => {
  const issues = async (f: FormField, extra: Partial<Parameters<typeof draft>[1]> = {}) => (await draft(t, { start: { kind: 'link' }, title: 'Каталог', teams: null, form: [f], steps: [inner()], ...extra })).issues();
  for (const name of ['Личное', 'Телефон', 'Мастер', 'Вид'] as const) assert.match(await issues(what({ outside: { show: [shop.f[name]] } })), new RegExp(`«${name}» нельзя показать`));
  assert.match(await issues(what({ outside: { show: ['net_takogo'] } })), /больше нет/);
  assert.match(await issues(what({ outside: undefined })), /разрешите показывать/, 'без явного разрешения связь по-прежнему не дают');
  assert.match(await issues({ id: 'who', name: 'Кто', type: 'user', outside: { show: [] } } as never), /внутренний список/, 'разрешение действует только на связь с базой');
  // Автор процесса, который видит не все строки или не видит поле.
  const author = async (rights: object) => {
    const [role] = await t.sql<{ id: string; key: string }[]>`insert into roles (key, name) values (${`r${Math.random().toString(36).slice(2, 8)}`}, ${`Роль ${Math.random()}`}) returning id, key`;
    await t.sql`insert into grants (role_id, object, object_id, rights) values (${role.id}, 'cap', 'processes', 'true'), (${role.id}, 'base', ${shop.id}, ${t.sql.json({ ...NOBODY, view: 'all', ...rights } as never)})`;
    const u = await t.user({ roles: [role.key], name: 'Автор' });
    const kindId = (await t.sql<{ id: string }[]>`select id from process_kinds order by position limit 1`)[0].id;
    const made = await ok(u.post('/processes', { kindId, name: `Каталог ${Math.random()}`, def: { ...emptyDef(), start: { kind: 'link' }, form: [what()], steps: [step('task', { id: 'x', who: { kind: 'starter' }, action: 'делает', form: [] })] } }));
    return JSON.stringify((await u.post(`/processes/${made.id}/publish`, { rev: 1 })).body);
  };
  assert.match(await author({ view: 'own' }), /видеть все строки/);
  assert.match(await author({ hidden: [shop.f.Цена] }), /не видно поле «Цена»/);
  assert.ok(!/видеть все строки|не видно/.test(await author({ hidden: [shop.f.Себестоимость] })));
});

test('Поле стало личным после публикации: наружу оно больше не выходит, и названием строки не служит', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' }, Цена: { type: 'money' } });
  const row = await base.add({ Имя: 'Имя-человека', Цена: '10' });
  const id = await publish(t, { start: { kind: 'link' }, title: 'Каталог', teams: null, steps: [inner()], form: [{ id: 'what', name: 'Что', type: 'link', linkBaseId: base.id, outside: { show: [base.f.Цена] } }] });
  const token = await linkOf(id);
  const list = async () => JSON.stringify((await http('POST', `/start/${token}/pick`, { field: 'what' })).body);
  assert.match(await list(), /Имя-человека/);
  await ok(t.admin.patch(`/fields/${base.f.Имя}`, { personal: true }));
  await ok(t.admin.patch(`/fields/${base.f.Цена}`, { personal: true }));
  const now = await list();
  assert.ok(!now.includes('Имя-человека') && !now.includes('Цена'), now);
  assert.match(now, /№ 1/);
  await ok(t.admin.del(`/bases/${base.id}`));
  assert.equal((await http('POST', `/start/${token}/pick`, { field: 'what' })).status, 404, 'базу убрали в корзину');
  assert.equal((await http('POST', `/start/${token}`, { data: { what: [row] } })).status, 400);
});

test('Строк много: за раз не больше пятидесяти, остальные находит поиск. Странные запросы не ломают', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' } });
  await t.sql`insert into rows (base_id, no, data) select ${base.id}, 100 + n, jsonb_build_object(${base.f.Имя}::text, 'Товар ' || n) from generate_series(1, 120) n`;
  const id = await publish(t, { start: { kind: 'link' }, title: 'Товары', teams: null, steps: [inner()], form: [{ id: 'what', name: 'Что', type: 'link', linkBaseId: base.id, outside: { show: [], many: true } }] });
  const token = await linkOf(id);
  const pick = (body: object) => http('POST', `/start/${token}/pick`, { field: 'what', ...body });
  const all = (await pick({})).body;
  assert.equal(all.rows.length, 50);
  assert.equal(all.more, true);
  for (const body of [{ q: "%_'\"\\" }, { q: 'x'.repeat(100) }, { data: { what: 'мусор' } }, { data: { чужое: 1 } }]) assert.equal((await pick(body)).status, 200, JSON.stringify(body));
  assert.equal((await pick({ q: 'x'.repeat(101) })).status, 400);
  const many = all.rows.map((r: any) => r.id);
  assert.equal((await http('POST', `/start/${token}`, { data: { what: many.slice(0, 21) } })).status, 400, 'больше двадцати за раз не выбрать');
  assert.equal((await http('POST', `/start/${token}`, { data: { what: many.slice(0, 20) } })).status, 200);
  assert.equal((await http('POST', `/start/${token}`, { data: {} })).status, 200, 'необязательное поле можно не заполнять');
});

test('Правило уходит в документ настройки и возвращается тем же', async () => {
  const id = await publish(t, { start: { kind: 'link' }, title: 'Каталог в документе', teams: null, form: [what()], steps: [inner()] });
  const { name } = await ok(t.admin.get(`/processes/${id}`));
  const { parts, ...head } = await ok(t.admin.post('/config/export', {}));
  const [key, p] = Object.entries<any>(parts.processes).find(([, x]) => x.name === name)!;
  const f = p.def.form[0];
  assert.deepEqual(f.outside.show.map((x: string) => /^[a-z]/.test(x) && !x.includes('-')), [true, true]);
  const doc = { ...head, parts: { processes: { [key]: { ...p, def: { ...p.def, form: [{ ...f, outside: { show: [f.outside.show[1]], many: true } }] } } } } };
  const plan = await ok(t.admin.post('/config/plan', { doc }));
  assert.deepEqual(plan.problems ?? [], []);
  await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
  const [{ draft: now }] = await t.sql<{ draft: any }[]>`select draft from processes where id = ${id}`;
  assert.deepEqual(now.form[0].outside, { show: [shop.f.Минуты], many: true });
});
