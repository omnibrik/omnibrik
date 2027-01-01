// Каталог процессов: каждый находится, понятно спрашивает и узнаёт своё. Полные круги по всему каталогу лежат рядом: catalog-empty, catalog-foreign, catalog-blank, а права в catalog-rights.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { akin, FRESH, PROCESS_GROUPS, processTexts, searchIn, type CatalogItem, type CatalogPlan } from '@crm/shared/config/catalog';
import type { Plan } from '@crm/shared/config/doc';
import { allSteps } from '@crm/shared/tree';
import { loadUser } from '../src/core/access.ts';
import { inLang } from '../src/core/lang.ts';
import { readyFor, shelf } from '../src/modules/config/catalog.ts';
import { RECIPES } from '../src/modules/config/recipes/index.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import type { TestApp } from './helpers.ts';
import { asked, byHand, draft, everything, issues, listOf, make, need, ok, plan, stand } from './catalog-kit.ts';

/** b: компания, которая всё назвала по-своему. */
let b: TestApp;
let list: CatalogItem[];
before(async () => {
  b = await stand();
  list = await listOf(b);
});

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
  // Этот процесс личный кабинет заводит себе сам: второй, да ещё черновик, встал бы на его место.
  assert.ok(!list.some((x) => x.id === 'profile_change'));
});

test('по-английски в карточках и вопросах нет русских слов', async () => {
  const t = await stand();
  const bad: string[] = [];
  // Своё название роли переводит не каталог.
  const look = (where: string, v: unknown) => { for (const m of JSON.stringify(v).matchAll(/[^"]*[а-яё][^"]*/gi)) bad.push(`${where}: ${m[0]}`); };
  for (const { words: _, near: _n, ...x } of (await t.app.inject({ method: 'GET', url: '/api/catalog', headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' } })).json() as CatalogItem[]) {
    look(x.id, x);
    const { needs, blanks } = await inLang('en', () => asked(t, x.id));
    look(x.id, [needs.map(({ options: _, ...n }) => n), blanks]);
  }
  assert.deepEqual([...new Set(bad)], []);
});

test('число, которое у каждого своё, каталог спрашивает, а порог согласования всегда', async () => {
  const admin = (await loadUser(b.sql, b.admin.id))!;
  for (const [id, key, usual] of [
    ['ex_deal', 'limit', 50], ['visit_remind', 'days', 1], ['stock_check', 'time', '09:00'], ['party_year', 'days', 300], ['party_week', 'days', 7], ['party_final', 'days', 3], ['course_lag', 'days', 2], ['truck_papers', 'days', 14], ['pet_shot', 'days', 14], ['service_end', 'days', 30],
    ['payroll', 'day', 5], ['payroll', 'time', '10:00'], ['candidate', 'days', 180],
  ] as const) {
    const ask = (await readyFor(b.sql, admin, id, {}, true)).asks.find((x) => x.key === key);
    assert.equal(ask?.value, usual, `${id}.${key}`);
  }
  for (const [id, e] of shelf()) {
    const spots = new Set(Object.values(e.asks).flatMap((x) => x.at));
    for (const s of allSteps(e.proc.def.steps)) if (s.kind === 'condition') s.branches.forEach((way, i) => {
      if (!allSteps(way.steps).some((x) => x.kind === 'approval')) return;
      way.rule?.items.forEach((x, j) => { if ('value' in x && typeof x.value === 'number' && x.value > 0) assert.ok(spots.has(`${s.id}.branches.${i}.rule.items.${j}.value`), `${id}: порог ${x.value} не спрошен`); });
    });
  }
});

test('процессы находятся обычными словами, с окончаниями и опечатками', () => {
  const find = (q: string) => searchIn(list, q, processTexts).map((x) => x.id);
  for (const [q, id] of [['отпуска', 'day_off'], ['отгул', 'day_off'], ['закупки', 'purchase'], ['соглосование платежа', 'payment_ok'], ['долги', 'payment_late'], ['лиды', 'lead_new'], ['отзыв', 'review_ask'], ['поручения', 'errand'], ['срок договора', 'date_remind'], ['vacation', 'day_off'],
    ['командировки', 'trip'], ['собеседование', 'candidate'], ['новый сотрудник', 'new_hire'], ['компенсация', 'expense_back'], ['подотчёт', 'cash_out'], ['аренда', 'regular_payment'], ['счёт от поставщика', 'supplier_bill'], ['подрядчик', 'new_supplier'], ['пересчёт склада', 'stock_count'],
    ['согласовать договор', 'contract_ok'], ['чек лист', 'day_open'], ['сводка', 'morning'], ['авария', 'incident'], ['принтер сломался', 'broken'], ['выдать ноутбук', 'gear_out'], ['вернуть деньги', 'refund'], ['анкета', 'intake'], ['лист ожидания', 'waitlist'], ['совещание', 'meeting'], ['business trip', 'trip'], ['stocktake', 'stock_count'],
    ['нанять', 'candidate'], ['найм', 'new_hire'], ['нанять сотрудника', 'new_hire'], ['отписаться', 'mailing_stop'], ['рекламация', 'complaint'], ['рекламация', 'trade_claim'], ['претензия', 'trade_claim'], ['клиент сам записывается', 'visit_link'], ['онлайн-запись', 'visit_link'], ['не забыть про оплату', 'payment_remind'],
    ['премия', 'payroll'], ['штраф', 'payroll'], ['опоздание', 'payroll'], ['повышение', 'promotion']] as const) {
    assert.ok(find(q).slice(0, 3).includes(id), `${q}: ${find(q).slice(0, 5)}`);
  }
  // «План лечения» не должен заслонять планёрку, а процесс бизнеса находится и по словам о самом бизнесе.
  assert.deepEqual([find('планёрка')[0], find('шиномонтаж')[0]], ['meeting', 'car_link']);
  assert.deepEqual([akin('Клиенты', 'Наши клиенты'), akin('Управляющий', 'Управляющий мастерской'), akin('Клиенты', 'Поставщики')], [true, true, false]);
});

test('у компании со своими базами похожее уже подставлено, а процесс работает на её полях', async () => {
  const own = await byHand(b);
  const p = await plan(b.admin, 'payment_in');
  const base = need(p, 'bases.payments');
  assert.equal(base.options.find((o) => o.value === base.value)!.label, 'Оплаты');
  assert.deepEqual(base.fields!.map((f) => [f.name, f.options.find((o) => o.value === f.value)?.label ?? f.value]).filter(([, v]) => v !== 'Название'), [['Сумма', 'Сумма'], ['Статус', 'Статус'], ['Когда оплатили', FRESH], ['Записано в доход', FRESH]]);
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

test('можно выбрать другое, создать своё или оставить пустым', async () => {
  await make(b.admin, 'review_ask');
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
    for (const x of list) for (const n of (await asked(t, x.id)).needs) if (n.part === 'bases' && n.value && n.value !== FRESH && !n.ref.endsWith('staff') && !(n.ref === 'bases.suppliers' && n.value === 'postavschiki')) out.push(`${x.id}: ${n.name} → ${n.value}`);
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
