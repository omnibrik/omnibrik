// Каталог процессов: каждый находится, понятно спрашивает и становится черновиком на пустой системе и на системе с похожими своими базами.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { akin, FRESH, PROCESS_GROUPS, processTexts, searchIn, type CatalogAnswers, type CatalogItem, type CatalogMade, type CatalogPlan } from '@crm/shared/config/catalog';
import type { ConfigDoc, HistoryItem, Plan } from '@crm/shared/config/doc';
import type { ProcessDef } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { allSteps } from '@crm/shared/tree';
import { loadUser } from '../src/core/access.ts';
import { RECIPES } from '../src/modules/config/recipes/index.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

/** a: пустая система, b: компания, которая всё назвала по-своему. */
let a: TestApp;
let b: TestApp;
let list: CatalogItem[];
/** Стенды живут до конца файла: таймеры общие, и закрытая база мешала бы соседней. */
const stands: TestApp[] = [];
const stand = async (): Promise<TestApp> => { const t = await testApp({ empty: true }); stands.push(t); return t; };
before(async () => {
  a = await stand();
  b = await stand();
  list = await ok(a.admin.get('/catalog'));
});
after(async () => {
  for (const t of stands) await t.close();
});

const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const plan = (c: Client, id: string, x: CatalogAnswers = {}): Promise<CatalogPlan> => ok(c.post(`/catalog/${id}/plan`, x));
async function make(c: Client, id: string, x: CatalogAnswers = {}): Promise<CatalogMade & { plan: CatalogPlan }> {
  const p = await plan(c, id, x);
  assert.deepEqual(p.plan.problems, [], id);
  return { ...(await ok(c.post(`/catalog/${id}/create`, { ...x, stamp: p.plan.stamp }))), plan: p };
}
const need = (p: CatalogPlan, ref: string) => p.needs.find((n) => n.ref === ref)!;
const everything = async (t: TestApp): Promise<ConfigDoc> => ok(t.admin.post('/config/export', {}));
const draft = async (t: TestApp, id: string) => (await t.sql<{ draft: ProcessDef; published: number | null }[]>`select draft, published from processes where id = ${id}`)[0];
async function issues(t: TestApp, id: string) {
  const { access } = (await loadUser(t.sql, t.admin.id))!;
  return checkDef((await draft(t, id)).draft, await loadWorld(t.sql, access, id)).issues;
}
/** Чего процесс не может знать заранее: каналы ещё не подключены, вложенный процесс ещё черновик. */
const later = /подключает администратор|не опубликован/;

/** Каталог большой: за один круг вход администратора успел бы «устареть», а новая роль просит свежий. */
const awake = (s: TestApp) => s.sql`update sessions set proved_at = now()`;

test('у каждого процесса есть группа, польза, начало и шаги, и каждый стоит один раз', () => {
  assert.equal(new Set(list.map((x) => x.id)).size, list.length);
  for (const x of list) {
    assert.ok(x.group in PROCESS_GROUPS, x.id);
    assert.ok(x.name && x.about.length > 20 && x.start && x.steps.length, x.id);
    assert.ok(x.steps.every((s) => s.text.length > 3 && !/\{\{|undefined|null/.test(s.text)), JSON.stringify(x.steps));
  }
  const ids = list.map((x) => x.id);
  for (const r of RECIPES) for (const key of Object.keys(r.words)) assert.ok(ids.includes(key), key);
  // Процесс шаблона попадает в каталог сам. group: null честно говорит, что его там нет.
  for (const t of BUILTIN) for (const [key, p] of Object.entries((t.parts().processes ?? {}) as Record<string, { group?: string | null; name: string }>)) {
    assert.notEqual(p.group, undefined, `${t.id}: у процесса «${p.name}» нет группы`);
    if (p.group && !t.hidden) assert.ok(list.some((x) => (x.id === key || x.id.endsWith(`_${key}`)) && x.from.includes(t.name)), `${t.id}.${key}`);
  }
  assert.equal(list.filter((x) => x.name === 'Закупка товара').length, 1);
  assert.deepEqual(list.find((x) => x.id === 'purchase')!.from, ['Магазин и заказы', 'Оптовая торговля и поставки']);
  assert.ok(!list.some((x) => x.id === 'p2p_deal' || x.id === 'payment'));
});

test('по-английски в карточках и вопросах нет русских слов', async () => {
  const t = await stand();
  const english = async (method: 'GET' | 'POST', url: string, payload?: object) => (await t.app.inject({ method, url: `/api${url}`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' }, ...(payload ? { payload } : {}) })).json();
  const bad: string[] = [];
  // Своё название роли переводит не каталог.
  const look = (where: string, v: unknown) => { for (const m of JSON.stringify(v).matchAll(/[^"]*[а-яё][^"]*/gi)) bad.push(`${where}: ${m[0]}`); };
  for (const { words: _, ...x } of (await english('GET', '/catalog')) as CatalogItem[]) {
    look(x.id, x);
    const { needs, blanks } = (await english('POST', `/catalog/${x.id}/plan`, {})) as CatalogPlan;
    look(x.id, [needs.map(({ options: _, ...n }) => n), blanks]);
  }
  assert.deepEqual([...new Set(bad)], []);
});

test('процессы находятся обычными словами, с окончаниями и опечатками', () => {
  const find = (q: string) => searchIn(list, q, processTexts).map((x) => x.id);
  for (const [q, id] of [['отпуска', 'day_off'], ['отгул', 'day_off'], ['закупки', 'purchase'], ['соглосование платежа', 'payment_ok'], ['долги', 'payment_late'], ['лиды', 'lead_new'], ['отзыв', 'review_ask'], ['поручения', 'errand'], ['срок договора', 'date_remind'], ['vacation', 'day_off'],
    ['командировки', 'trip'], ['собеседование', 'candidate'], ['новый сотрудник', 'new_hire'], ['компенсация', 'expense_back'], ['подотчёт', 'cash_out'], ['аренда', 'regular_payment'], ['счёт от поставщика', 'supplier_bill'], ['подрядчик', 'new_supplier'], ['пересчёт склада', 'stock_count'],
    ['согласовать договор', 'contract_ok'], ['чек лист', 'day_open'], ['сводка', 'morning'], ['авария', 'incident'], ['принтер сломался', 'broken'], ['выдать ноутбук', 'gear_out'], ['вернуть деньги', 'refund'], ['анкета', 'intake'], ['лист ожидания', 'waitlist'], ['совещание', 'meeting'], ['business trip', 'trip'], ['stocktake', 'stock_count']] as const) {
    assert.ok(find(q).slice(0, 3).includes(id), `${q}: ${find(q).slice(0, 5)}`);
  }
  assert.deepEqual([akin('Клиенты', 'Наши клиенты'), akin('Управляющий', 'Управляющий мастерской'), akin('Клиенты', 'Поставщики')], [true, true, false]);
});

test('на пустой системе каждый процесс становится черновиком, ничего не запускает и отменяется', async () => {
  const was = await everything(a);
  for (const x of list) {
    await awake(a);
    const made = await make(a.admin, x.id);
    assert.deepEqual(made.blanks, [], x.id);
    const row = await draft(a, made.id);
    assert.equal(row.published, null, x.id);
    assert.deepEqual((await issues(a, made.id)).filter((i) => !later.test(i.text)), [], x.id);
  }
  const [{ n }] = await a.sql`select count(*)::int as n from requests`;
  assert.equal(n, 0);
  // Общее не повторяется: вторые «Клиенты» или второй «Менеджер» запутали бы всех.
  const now = await everything(a);
  for (const part of ['bases', 'roles', 'kinds', 'categories', 'accounts']) {
    const names = Object.values(now.parts[part] as Record<string, { name: string; kind?: string }>).map((v) => `${v.name.toLowerCase()} ${part === 'categories' ? v.kind : ''}`);
    assert.deepEqual(names.filter((v, i) => names.indexOf(v) !== i), [], part);
  }
  // Второй раз ничего, кроме самого процесса, не создаётся, а название не совпадает с первым.
  const again = await make(a.admin, 'review_ask');
  assert.deepEqual(again.plan.plan.changes.map((c) => c.part), ['processes']);
  assert.notEqual(again.name, 'Отзыв после работы');

  const [{ id: last, label, source }] = (await ok(a.admin.get('/config/history'))).items as HistoryItem[];
  assert.deepEqual([label, source], [`Каталог: ${again.name}`, 'template']);
  const back = await ok<Plan>(a.admin.post('/config/plan', { undo: last }));
  await ok(a.admin.post('/config/apply', { undo: last, stamp: back.stamp }));
  assert.ok(!Object.keys((await everything(a)).parts.processes as object).includes(again.key));
  assert.equal(Object.keys(was.parts.processes as object).length, 0);
});

test('новая роль получает только этот процесс и его базы', async () => {
  const t = await stand();
  const made = await make(t.admin, 'payment_late');
  const { rights } = (await everything(t)).parts as { rights: Record<string, { caps: string[]; processes: object; bases: Record<string, { view: string; edit: string }>; kinds: object }> };
  assert.deepEqual([rights.manager.caps, Object.keys(rights.manager.processes), Object.keys(rights.manager.bases), rights.manager.kinds], [[], [made.key], ['payments', 'clients'], {}]);
  // В задаче сказано, кому звонить, поэтому клиента эта роль видит, но не правит.
  for (const b of ['payments', 'clients']) assert.deepEqual([rights.manager.bases[b].view, rights.manager.bases[b].edit], ['all', 'none']);
  // «Клиент» связывать не с кем: базы клиентов нет, и о ней никто не спрашивал.
  const u = await stand();
  await make(u.admin, 'payment_in');
  const { bases } = (await everything(u)).parts as { bases: Record<string, { fields: object }> };
  assert.ok('pm_sum' in bases.payments.fields && !('pm_client' in bases.payments.fields) && !('clients' in bases));
});

/** Компания, которая жила без шаблонов: свои названия, случайные ключи, в списке другие варианты. */
async function byHand(t: TestApp) {
  const c = t.admin;
  const field = async (base: string, body: object) => (await ok(c.post(`/bases/${base}/fields`, body))).id as string;
  const clients = (await ok(c.post('/bases', { name: 'Наши клиенты', icon: 'users' }))).id as string;
  const fio = (await ok(c.get(`/bases/${clients}/structure`))).base?.titleField;
  await field(clients, { name: 'Мобильный', type: 'phone' });
  await field(clients, { name: 'E-mail', type: 'email' });
  const pays = (await ok(c.post('/bases', { name: 'Оплаты', icon: 'wallet' }))).id as string;
  const sum = await field(pays, { name: 'Сумма', type: 'money' });
  await field(pays, { name: 'Оплатить до', type: 'date' });
  const status = await field(pays, { name: 'Статус', type: 'list', options: [{ label: 'Ждём' }, { label: 'Оплачено' }] });
  await field(pays, { name: 'Клиент', type: 'link', linkBaseId: clients });
  const role = (await ok(c.post('/roles', { name: 'Управляющий студией', color: 'gold' }))).id as string;
  await ok(c.post('/finance/categories', { name: 'Оплата услуг', kind: 'income' }));
  await ok(c.post('/finance/categories', { name: 'Оплата услуг', kind: 'expense' }));
  const cash = (await ok(c.post('/finance/accounts', { name: 'Касса студии', kind: 'cash', currency: 'USD' }))).id as string;
  const { fields } = await ok(c.get(`/bases/${pays}/structure`));
  return { clients, fio, pays, sum, status, role, cash, options: fields.find((f: any) => f.id === status).options as { id: string; label: string }[], title: fields.find((f: any) => f.type === 'text')?.id as string };
}

test('у компании со своими базами похожее уже подставлено, а процесс работает на её полях', async () => {
  const own = await byHand(b);
  const p = await plan(b.admin, 'payment_in');
  const base = need(p, 'bases.payments');
  assert.equal(base.options.find((o) => o.value === base.value)!.label, 'Оплаты');
  assert.deepEqual(base.fields!.map((f) => [f.name, f.options.find((o) => o.value === f.value)?.label ?? f.value]).filter(([, v]) => v !== 'Название'), [['Сумма', 'Сумма'], ['Статус', 'Статус'], ['Когда оплатили', FRESH], ['Доход записан', FRESH]]);
  // «Оплата услуг» есть и среди расходов: подходит только статья того же вида. Счёт один, выбирать не из чего.
  assert.equal(need(p, 'categories.service').options.length, 1);
  assert.equal(need(p, 'accounts.osnovnoy').options.find((o) => o.value === need(p, 'accounts.osnovnoy').value)!.label, 'Касса студии');
  const made = await make(b.admin, 'payment_in');
  assert.deepEqual(made.plan.plan.changes.map((c) => c.part).sort(), ['bases', 'kinds', 'processes']);
  assert.deepEqual(await issues(b, made.id), []);

  // Своё «Оплачено» с другим ключом: условие запуска переведено на него.
  const { draft: def } = await draft(b, made.id);
  const [{ draft_rev: rev }] = await b.sql`select draft_rev from processes where id = ${made.id}`;
  assert.ok(JSON.stringify(def.start).includes(own.options.find((o) => o.label === 'Оплачено')!.id) && !JSON.stringify(def.start).includes('"paid"'));
  await ok(b.admin.post(`/processes/${made.id}/publish`, { rev }));
  const row = (await ok(b.admin.post(`/bases/${own.pays}/rows`, { data: { [own.title]: 'Аренда зала', [own.sum]: 900_000, [own.status]: own.options[0].id } }))).row.id as string;
  await b.settle();
  assert.equal((await b.sql`select 1 from operations`).length, 0);
  await ok(b.admin.patch(`/rows/${row}`, { version: 1, data: { [own.status]: own.options[1].id } }));
  await b.settle();
  const [op] = await b.sql`select o.amount, o.comment, a.name from operations o join accounts a on a.id = o.account_id`;
  assert.deepEqual([op.amount, op.name], [900_000, 'Касса студии']);
});

test('каждый процесс ложится на чужую систему и не заводит вторых клиентов', async () => {
  for (const x of list) {
    await awake(b);
    const p = await plan(b.admin, x.id);
    const clients = need(p, 'bases.clients');
    if (clients) assert.equal(clients.options.find((o) => o.value === clients.value)?.label, 'Наши клиенты', x.id);
    const made = await make(b.admin, x.id);
    assert.deepEqual((await issues(b, made.id)).filter((i) => !later.test(i.text)), [], x.id);
  }
  const names = Object.values((await everything(b)).parts.bases as Record<string, { name: string }>).map((v) => v.name);
  assert.deepEqual([names.filter((n) => /клиенты/i.test(n)), names.filter((n) => n === 'Оплаты')], [['Наши клиенты'], ['Оплаты']]);
  // Недостающий вариант дописан к своему списку, а прежние остались.
  const pays = Object.values((await everything(b)).parts.bases as Record<string, { name: string; fields: Record<string, { name: string; options?: { label: string }[] }> }>).find((v) => v.name === 'Оплаты')!;
  const labels = Object.values(pays.fields).find((f) => f.name === 'Статус')!.options!.map((o) => o.label);
  assert.deepEqual(labels.slice(0, 2), ['Ждём', 'Оплачено']);
  assert.equal(new Set(labels).size, labels.length);
});

test('можно выбрать другое, создать своё или оставить пустым', async () => {
  const p = await plan(b.admin, 'review_ask', { name: 'Спросить, понравилось ли', use: { 'roles.manager': FRESH, 'roles.owner': '' } });
  assert.equal(p.name, 'Спросить, понравилось ли');
  assert.deepEqual(p.blanks, ['Роль «Управляющий»']);
  const made = await make(b.admin, 'review_ask', { name: 'Спросить, понравилось ли', use: { 'roles.manager': FRESH, 'roles.owner': '' } });
  // «Менеджер» уже есть: новую роль так же не назвать.
  const roles = Object.values((await everything(b)).parts.roles as Record<string, { name: string }>).map((r) => r.name);
  assert.ok(roles.includes('Менеджер') && roles.includes('Менеджер (Отзыв после работы)'), roles.join());
  // Пустое место названо шагом: «Проверить» приведёт к нему.
  const { draft: def } = await draft(b, made.id);
  const empty = allSteps(def.steps).find((s) => 'who' in s && s.who === null)!;
  assert.ok((await issues(b, made.id)).some((i) => i.stepId === empty.id));

  // Без базы остаются пустыми все её места, но черновик всё равно открывается.
  for (const x of list) {
    await awake(b);
    const asked = await plan(b.admin, x.id);
    const none = Object.fromEntries(asked.needs.filter((n) => !n.must).map((n) => [n.ref, '']));
    const bare = await make(b.admin, x.id, { use: none });
    assert.deepEqual(bare.plan.plan.changes.map((c) => c.part), ['processes'], x.id);
    if (bare.blanks.length) assert.ok((await issues(b, bare.id)).length, x.id);
    // Проверенный черновик больше не нужен: с сотнями процессов каждая следующая проверка шла бы дольше.
    await b.sql`update processes set archived_at = now() where id = ${bare.id}`;
  }
});

test('посторонняя база вместо «Клиентов» сама не подставляется ни в один процесс', async () => {
  const t = await stand();
  const make1 = async (name: string, fields: [string, string][]) => {
    const { id } = await ok(t.admin.post('/bases', { name, icon: 'tag' }));
    for (const [title, type] of fields) await ok(t.admin.post(`/bases/${id}/fields`, { name: title, type }));
    return id as string;
  };
  await make1('Станки', [['Инвентарный номер', 'text']]);
  const wrong = async () => {
    const out = [];
    for (const x of list) for (const n of (await plan(t.admin, x.id)).needs) if (n.part === 'bases' && n.value && n.value !== FRESH && !n.ref.endsWith('staff') && !(n.ref === 'bases.suppliers' && n.value === 'postavschiki')) out.push(`${x.id}: ${n.name} → ${n.value}`);
    return out;
  };
  assert.deepEqual(await wrong(), []);
  // Имя, телефон и почта есть и у поставщиков: на них показывают, но выбирает человек. Закупке та же база подходит сразу.
  const suppliers = await make1('Поставщики', [['Телефон', 'phone'], ['Почта', 'email'], ['Заметка', 'long']]);
  assert.deepEqual(await wrong(), []);
  const p = await plan(t.admin, 'lead_new');
  assert.deepEqual([need(p, 'bases.clients').value, need(p, 'bases.clients').maybe], [FRESH, 'Поставщики']);
  assert.equal(need(await plan(t.admin, 'review_ask'), 'bases.clients').value, FRESH);
  // Две похожие по названию: тоже спрашивают. Одна: берут, даже если процесс её полей не читает.
  await make1('Наши клиенты', [['Телефон', 'phone'], ['Почта', 'email']]);
  const label = async (id: string) => { const n = need(await plan(t.admin, id), 'bases.clients'); return n.options.find((o) => o.value === n.value)?.label ?? n.value; };
  assert.deepEqual([await label('review_ask'), await label('lead_new')], ['Наши клиенты', 'Наши клиенты']);
  await make1('Клиенты филиала', [['Телефон', 'phone'], ['Почта', 'email']]);
  assert.deepEqual([await label('review_ask'), await label('lead_new')], [FRESH, FRESH]);
  // Назвали сами: берётся то, что назвали.
  const own = await make(t.admin, 'lead_new', { use: { 'bases.clients': 'Поставщики' } });
  assert.ok(!own.plan.plan.changes.some((c) => c.kind === 'add' && c.path === 'bases.clients') && suppliers);
});

test('роль с похожим названием, но чужой работой не подставляется', async () => {
  const t = await stand();
  for (const templateId of ['stock', 'documents']) {
    const p = await ok<Plan>(t.admin.post('/config/plan', { templateId }));
    await ok(t.admin.post('/config/apply', { templateId, stamp: p.stamp }));
  }
  // «Управляющий складом» не согласует платежи, «Менеджер по документам» не звонит должникам, а «Owner» никто управляющим не называл.
  await ok(t.admin.post('/roles', { name: 'Owner' }));
  const p = await plan(t.admin, 'payment_ok');
  assert.equal(need(p, 'roles.owner').value, FRESH);
  assert.equal(need(await plan(t.admin, 'payment_late'), 'roles.manager').value, FRESH);
  const made = await make(t.admin, 'payment_ok');
  // Во второй раз берётся уже созданная роль, хотя ключ «owner» занят.
  const again = await plan(t.admin, 'payment_late');
  assert.equal(need(again, 'roles.owner').options.find((o) => o.value === need(again, 'roles.owner').value)?.label, 'Управляющий');
  assert.ok(made.plan.plan.changes.some((c) => c.title === 'Роль «Управляющий»'));
});

test('пустой ответ о поле действует, даже если такое поле в базе есть', async () => {
  const t = await stand();
  await make(t.admin, 'payment_in');
  const made = await make(t.admin, 'payment_in', { fields: { pm_paid: '' } });
  assert.deepEqual(made.blanks, ['Поле «Когда оплатили» базы «Оплаты»']);
  const { draft: def } = await draft(t, made.id);
  const paid = (await t.sql`select object_id as id from config_keys where scope like 'bases/%' and key = 'pm_paid'`)[0].id;
  assert.ok(!JSON.stringify(def).includes(`"${paid}"`) && !JSON.stringify(def).includes(`row.${paid}"`), JSON.stringify(def));
  assert.ok((await issues(t, made.id)).some((i) => !i.warn));
  const [{ draft_rev: rev }] = await t.sql`select draft_rev from processes where id = ${made.id}`;
  assert.equal((await t.admin.post(`/processes/${made.id}/publish`, { rev })).status, 422);
});

test('на другом языке похожее узнаётся так же: и базы, и поля, и варианты', async () => {
  const t = await stand();
  await byHand(t);
  await ok(t.admin.post('/roles', { name: 'Управляющий' }));
  for (const id of ['payment_in', 'payment_late', 'lead_new', 'payment_ok']) {
    const english = (await t.app.inject({ method: 'POST', url: `/api/catalog/${id}/plan`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' }, payload: {} })).json() as CatalogPlan;
    const short = (p: CatalogPlan) => p.needs.map((n) => [n.ref, n.value, (n.fields ?? []).map((f) => [f.key, f.value, f.added.length])]);
    assert.deepEqual(short(english), short(await plan(t.admin, id)), id);
  }
});

test('каталогом не создать больше, чем руками', async () => {
  const t = await stand();
  const nobody = await t.user({ roles: [] });
  for (const r of [nobody.get('/catalog'), nobody.post('/catalog/errand/plan', {}), nobody.post('/catalog/errand/create', { stamp: 'x' })]) assert.equal((await r).status, 403);

  const role = (await ok(t.admin.post('/roles', { name: 'Методист' }))).id;
  await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: 'processes', rights: true }));
  const hr = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${hr.id}, ${role})`;
  const p = await plan(hr, 'payment_ok');
  // Ролей, статей и счетов он не создаёт, поэтому и не предлагает: места остаются пустыми.
  assert.deepEqual(p.needs.filter((n) => n.may).map((n) => n.part), ['kinds']);
  assert.deepEqual(p.needs.filter((n) => !n.value).map((n) => n.part).sort(), ['accounts', 'categories', 'roles', 'roles']);
  const was = await everything(t);
  const forced = await plan(hr, 'payment_ok', { use: { 'roles.owner': FRESH, 'accounts.osnovnoy': FRESH } });
  assert.ok(forced.plan.problems.length);
  assert.equal((await hr.post('/catalog/payment_ok/create', { use: { 'roles.owner': FRESH, 'accounts.osnovnoy': FRESH }, stamp: forced.plan.stamp })).status, 422);
  assert.deepEqual(await everything(t), was);

  const made = await make(hr, 'payment_ok');
  assert.deepEqual(made.plan.plan.changes.map((c) => c.part).sort(), ['kinds', 'processes']);
  assert.equal(made.blanks.length, 4);

  // Счёт чужой компании в вариантах не появится: в конструкторе этот человек его тоже не видит.
  const other = (await ok(t.admin.post('/finance/companies', { name: 'Вторая фирма' }))).id;
  await ok(t.admin.post('/finance/accounts', { name: 'Тайный счёт', currency: 'USD', companyId: other }));
  const [{ id: main }] = await t.sql`select id from companies where main`;
  await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: 'finance_view', rights: true }));
  await ok(t.admin.put('/grants', { roleId: role, object: 'companies', objectId: '*', rights: { only: [main] } }));
  assert.ok(!JSON.stringify(await plan(hr, 'payment_ok')).includes('Тайный'));
  assert.equal((await hr.post('/catalog/payment_ok/plan', { use: { 'accounts.osnovnoy': 'Тайный счёт' } })).status, 400);
});

test('чего в списке нет, а менять базу нельзя: место названо и его видит проверка', async () => {
  const t = await stand();
  const own = await byHand(t);
  const role = (await ok(t.admin.post('/roles', { name: 'Методист' }))).id;
  await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: 'processes', rights: true }));
  const hr = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${hr.id}, ${role})`;
  const made = await make(hr, 'payment_late');
  assert.ok(made.blanks.includes('Вариант «Просрочено» в поле «Статус»'), made.blanks.join());
  assert.ok((await issues(t, made.id)).some((i) => /варианта/.test(i.text)));
  // База осталась такой, какой её сделала компания.
  const { fields } = await ok(t.admin.get(`/bases/${own.pays}/structure`));
  assert.equal(fields.find((f: any) => f.id === own.status).options.length, 2);
});

test('странные ответы и устаревший план ничего не создают', async () => {
  const was = await everything(b);
  const bad = async (body: object, id = 'payment_in') => (await b.admin.post(`/catalog/${id}/plan`, body)).status;
  assert.equal(await bad({}, 'нет такого'), 404);
  for (const body of [{ use: { 'bases.leads': FRESH } }, { use: { 'bases.payments': 'нет_такой' } }, { use: { 'kinds.payments': '' } }, { fields: { pm_sum: 'нет_такого' } }, { fields: { zzz: FRESH } }, { use: 5 }, { name: 'я'.repeat(200) }, { use: { 'constructor': 'x' } }, { fields: { __proto__x: 'y' } }]) assert.equal(await bad(body), 400, JSON.stringify(body));
  // Поле другого вида не подставить даже явным ответом.
  const p = await plan(b.admin, 'payment_in');
  const status = need(p, 'bases.payments').fields!.find((f) => f.key === 'pm_status')!.value;
  assert.equal(await bad({ fields: { pm_sum: status } }), 400);
  assert.equal((await b.admin.post('/catalog/payment_in/create', { stamp: 'старый' })).status, 409);
  assert.equal((await b.admin.post('/catalog/payment_in/create', {})).status, 400);
  // Отпечаток плана с одними ответами не подходит к другим.
  assert.equal((await b.admin.post('/catalog/payment_in/create', { name: 'Другое', stamp: p.plan.stamp })).status, 409);
  assert.deepEqual(await everything(b), was);
});

test('общие процессы из библиотеки действительно идут', async () => {
  const t = await stand();
  const works = async (id: string) => {
    const made = await make(t.admin, id);
    const [{ draft_rev: rev }] = await t.sql`select draft_rev from processes where id = ${made.id}`;
    await ok(t.admin.post(`/processes/${made.id}/publish`, { rev }));
    return made.id;
  };
  const start = async (id: string, data: object) => { await ok(t.admin.post(`/processes/${await works(id)}/start`, { data })); await t.settle(); };
  const act = async (what: 'decide' | 'complete', body: object = {}) => {
    const [task] = await ok(t.admin.get(`/tasks?tab=${what === 'decide' ? 'approvals' : 'tasks'}`));
    assert.ok(task, 'задачи нет');
    await ok(t.admin.post(`/tasks/${task.id}/${what}`, what === 'decide' ? { data: {}, ok: true, ...body } : { data: {}, ...body }));
    await t.settle();
  };
  /** Роли создаёт первый же процесс: администратор берёт их себе. */
  const wear = () => t.sql`insert into user_roles (user_id, role_id) select ${t.admin.id}, id from roles on conflict do nothing`;
  const rows = async (key: string) => (await t.sql<{ data: Record<string, unknown> }[]>`select r.data from rows r join bases b on b.id = r.base_id join config_keys k on k.scope = 'bases' and k.object_id = b.id::text where k.key = ${key} order by r.created_at`).map((r) => r.data);
  await t.sql`update users set name = 'Анна' where id = ${t.admin.id}`;

  await works('payment_ok');
  await wear();
  await start('day_off', { vc_kind: 'rest', vc_from: '2027-03-01', vc_to: '2027-03-10' });
  await act('decide');
  const [rest] = await rows('absences');
  assert.deepEqual([rest.ab_name, rest.ab_kind, rest.ab_from], ['Анна', 'rest', '2027-03-01']);

  await start('errand', { er_who: t.admin.id, er_what: 'Заказать визитки' });
  await act('complete', { data: { er_result: 'Заказала' } });
  await act('decide');
  const [{ status }] = await t.sql`select status from requests order by created_at desc limit 1`;
  assert.equal(status, 'done');

  await start('purchase', { pu_what: 'Бумага', pu_sum: 120_000 });
  await act('decide');
  await act('complete');
  const [op] = await t.sql`select o.amount, c.name from operations o join categories c on c.id = o.category_id`;
  assert.deepEqual([Math.abs(op.amount), op.name], [120_000, 'Закупки']);
});
