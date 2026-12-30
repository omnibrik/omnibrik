import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, HistoryItem, Plan } from '@crm/shared/config/doc';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import { loadUser } from '../src/core/access.ts';
import { planConfig } from '../src/modules/config/engine.ts';
import { redact } from '../src/modules/config/def-map.ts';
import { upgradeDoc } from '../src/modules/config/versions.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let a: TestApp;
let b: TestApp;
before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
});
after(async () => {
  await a?.close();
  await b?.close();
});

const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const exportAll = (c: Client, body: object = {}): Promise<any> => ok(c.post('/config/export', body));
const plan = (c: Client, body: object): Promise<Plan> => ok(c.post('/config/plan', body));
const apply = async (c: Client, body: object): Promise<{ historyId: number; plan: Plan }> => {
  const p = await plan(c, body);
  assert.deepEqual(p.problems, []);
  return ok(c.post('/config/apply', { ...body, stamp: p.stamp }));
};
const doc = (parts: object, remove?: string[]) => ({ doc: { version: 1, parts, ...(remove ? { remove } : {}) } });
const history = async (c: Client): Promise<HistoryItem[]> => (await ok(c.get('/config/history'))).items;
const text = (p: Plan) => JSON.stringify([p.changes, p.warnings, p.problems]);

/** Бизнес, собранный руками: у полей случайные id, в процессе люди, строка базы и ключи доступа. */
const PERSON = 'Аделаида Перепёлкина';
const HAND = { row: 'Строка Клиентская Тайная', header: 'Bearer ключ-в-заголовке-77', url: 'q1w2e3r4t5y6u7i8o9p0', secret: 'значение-секрета-9911' };
async function byHand(t: TestApp) {
  const c = t.admin;
  await ok(c.put('/finance/main', { currency: 'KZT' }));
  await ok(c.post('/finance/currencies', { code: 'AED', name: 'Дирхам', symbol: 'Dh', digits: 2 }));
  const person = await t.user({ roles: ['sales'], team: 'Команда 1', name: PERSON });
  const clients = (await ok(c.post('/bases', { name: 'Клиенты салона', icon: 'users' }))).id;
  const deals = (await ok(c.post('/bases', { name: 'Записи', about: 'Кто и когда придёт' }))).id;
  const field = async (base: string, body: object) => (await ok(c.post(`/bases/${base}/fields`, body))).id as string;
  const level = await field(clients, { name: 'Уровень', type: 'list', options: [{ label: 'Обычный' }, { label: 'Важный', color: 'gold' }] });
  const link = await field(deals, { name: 'Клиент', type: 'link', linkBaseId: clients });
  const cur = await field(deals, { name: 'Валюта', type: 'currency' });
  const sum = await field(deals, { name: 'Сумма', type: 'money', currencyField: cur });
  const fixed = await field(deals, { name: 'Предоплата', type: 'money', currency: 'USDT' });
  const master = await field(deals, { name: 'Мастер', type: 'user' });
  await field(deals, { name: 'Половина', type: 'formula', expr: `{${sum}} / 2`, resultType: 'money', currencyField: cur });
  const { options } = (await ok(c.get(`/bases/${clients}/structure`))).fields.find((f: any) => f.id === level);
  await ok(c.post(`/bases/${deals}/views`, {
    name: 'Крупные', type: 'table', shared: true,
    config: { filter: { match: 'all', items: [{ id: '1', field: fixed, op: 'gt', value: 5_000_000 }, { id: '2', field: master, op: 'eq', value: person.id }] }, sort: [{ field: sum, desc: true }], columns: [{ id: link, width: 200 }] },
  }));
  const title = (await ok(c.get(`/bases/${clients}/structure`))).titleField;
  const row = await ok(c.post(`/bases/${clients}/rows`, { data: { [title]: HAND.row, [level]: options[1].id } }));
  await ok(c.post('/secrets', { name: 'sms', value: HAND.secret }));
  const kindId = (await ok(c.post('/kinds', { name: 'Салон', icon: 'scissors', color: 'pink', about: '' }))).id;
  const lead = await t.id('roles', 'lead');
  const def: ProcessDef = {
    ...emptyDef(), start: { kind: 'row', baseId: deals, on: 'create', filter: { match: 'all', items: [{ id: 'x', field: fixed, op: 'gt', value: 1_500_000 }] } }, title: `Запись: {{row.${link}}}`,
    steps: [
      { id: 'st_call', kind: 'task', who: { kind: 'role', roleId: lead, team: 'request' }, action: `звонит клиенту уровня {{row.${link}.${level}}}`, form: [{ id: 'who_goes', name: 'Кто пойдёт', type: 'user', default: { value: person.id } }, { id: 'fee', name: 'Плата', type: 'money', default: { value: 250_050 } }], due: { n: 1, unit: 'hour' }, late: 'lead', watchers: [lead] },
      { id: 'st_who', kind: 'condition', question: 'Важный клиент?', branches: [
        { id: 'br_yes', label: 'Да', rule: { match: 'all', items: [{ id: 'y', field: `row.${link}.${level}`, op: 'eq', value: options[1].id }, { id: 'z', field: 'data.fee', op: 'gte', value: 100_000 }] }, steps: [
          { id: 'st_tell', kind: 'notify', who: { kind: 'user', userId: person.id }, text: `Сумма {{row.${sum}}}` }] },
        { id: 'br_no', label: 'Нет', rule: null, steps: [] }] },
      { id: 'st_sms', kind: 'http', method: 'POST', url: `https://sms.example/v1/send?token=${HAND.url}`, headers: [{ name: 'Authorization', value: HAND.header }, { name: 'X-Key', value: '{{secret}}' }], body: '{"text":"привет"}', secret: 'sms', save: [], onError: 'stop' },
      { id: 'st_note', kind: 'record', op: 'update', baseId: deals, target: 'source', filter: { match: 'all', items: [] }, set: [{ fieldId: link, value: { value: [row.id] } }, { fieldId: fixed, value: { value: 3_000_000 } }] },
    ],
  };
  const processId = (await ok(c.post('/processes', { kindId, name: 'Запись клиента', def }))).id;
  return { clients, deals, level, sum, link, person, processId, kindId, def };
}

test('начальное наполнение: применение на пустую систему и вторая выгрузка совпадают, повтор ничего не меняет', async () => {
  const from = await exportAll(a.admin);
  await apply(b.admin, { doc: from, publish: true });
  assert.equal(JSON.stringify(await exportAll(b.admin), null, 1), JSON.stringify(from, null, 1));
  const again = await plan(b.admin, { doc: from, publish: true });
  assert.deepEqual([again.changes, again.problems], [[], []]);
  // Коду нужны свои ключи: по ним находятся кадры и зарплаты.
  assert.ok(await b.id('bases', 'staff') && (await b.id('categories', 'salary')) && (await b.id('roles', 'lead')));
});

test('бизнес, собранный руками: люди, строки и ключи доступа не выгружаются, остальное переносится целиком', async () => {
  const made = await byHand(a);
  const from = await exportAll(a.admin);
  const raw = JSON.stringify(from);
  for (const secret of [PERSON, HAND.row, HAND.header, HAND.url, HAND.secret, made.person.id, 'Администратор системы']) assert.ok(!raw.includes(secret), `в выгрузке есть «${secret}»`);
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/.test(raw), 'в выгрузке остались id');
  for (const id of [made.level, made.sum, made.link]) assert.ok(!raw.includes(id), 'в выгрузке остались случайные id полей');

  const deals = from.parts.bases.zapisi;
  assert.deepEqual(Object.keys(deals.fields), ['nazvanie', 'klient', 'valyuta', 'summa', 'predoplata', 'master', 'polovina']);
  assert.equal(deals.fields.polovina.expr, '{summa} / 2');
  assert.equal(deals.views.krupnye.config.filter.items[0].value, 5); // в основных единицах USDT
  const p = from.parts.processes.zapis_klienta;
  assert.equal(p.def.steps[0].action, 'звонит клиенту уровня {{row.klient.uroven}}');
  assert.equal(p.def.steps[0].form[1].default.value, 2500.5);
  assert.equal(p.def.steps[1].branches[0].rule.items[0].field, 'row.klient.uroven');

  await apply(b.admin, { doc: from });
  // Вместо людей и ключей на новой системе пусто, всё остальное такое же.
  const blank = (v: any): any => {
    if (typeof v === 'string') return v.replaceAll('•••', '') || null;
    if (Array.isArray(v)) return v.map(blank).filter((x) => x !== null && !(x.op === 'eq' && x.value === null));
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blank(x)])) : v;
  };
  assert.equal(JSON.stringify(blank(await exportAll(b.admin)), null, 1), JSON.stringify(blank(from), null, 1));
  const [moved] = await b.sql`select draft from processes where name = 'Запись клиента'`;
  assert.equal(moved.draft.steps[1].branches[0].rule.items[1].value, 100_000);
  // На своей системе скрытое остаётся на месте даже при изменении соседних настроек.
  from.parts.processes.zapis_klienta.def.steps[0].action = 'звонит';
  await apply(a.admin, doc({ processes: { zapis_klienta: from.parts.processes.zapis_klienta } }));
  const [{ draft }] = await a.sql`select draft from processes where id = ${made.processId}`;
  const step = (id: string) => draft.steps.find((s: Step) => s.id === id);
  assert.equal(step('st_call').action, 'звонит');
  assert.equal(step('st_call').form[0].default.value, made.person.id);
  assert.equal(step('st_sms').headers[0].value, HAND.header);
  assert.ok(step('st_sms').url.endsWith(HAND.url));
  assert.equal(step('st_who').branches[0].steps[0].who.userId, made.person.id);
  assert.equal(redact('https://api.telegram.org/bot123456789:AAEhBOweik9-ai2o4s8dQwErTyUiOp/x?chat=5'), 'https://api.telegram.org/bot•••/x?chat=5');
});

test('ошибка в середине не оставляет половины, устаревший план отклонён', async () => {
  const wrong = doc({ bases: { polovina: { name: 'Половина', fields: { name: { name: 'Имя', type: 'text' } } } }, rights: { lead: { bases: { polovina: { view: 'all', hidden: ['net_takogo'] } } } } });
  const p = await plan(a.admin, wrong);
  assert.match(p.problems[0].text, /net_takogo/);
  const r = await a.admin.post('/config/apply', { ...wrong, stamp: p.stamp });
  assert.equal(r.status, 422);
  assert.equal((await a.sql`select 1 from bases where name = 'Половина'`).length, 0);
  assert.equal((await a.sql`select 1 from config_keys where key = 'polovina' and scope = 'bases'`).length, 0);

  const rename = doc({ roles: { lead: { name: 'Старший смены' } } });
  const old = await plan(a.admin, rename);
  await ok(a.admin.patch(`/roles/${await a.id('roles', 'lead')}`, { about: 'Новое описание' }));
  assert.equal((await a.admin.post('/config/apply', { ...rename, stamp: old.stamp })).status, 409);
  assert.equal((await a.admin.post('/config/apply', { ...rename, stamp: 'другой' })).status, 409);
  // Два человека применяют один план: меняет только первый.
  const fresh = await plan(a.admin, rename);
  const both = await Promise.all([1, 2].map(() => a.admin.post('/config/apply', { ...rename, stamp: fresh.stamp })));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  await apply(a.admin, doc({ roles: { lead: { name: 'Тимлид' } } }));

  // Работа в базе не мешает её настраивать, и ни одна строка не теряется.
  const orders = await a.id('bases', 'orders');
  let busy = true;
  let made = 0;
  const work = (async () => {
    while (busy) {
      await ok(a.admin.post(`/bases/${orders}/rows`, { data: { ord_buyer: `Покупатель ${++made}` } }));
      await new Promise((r) => setTimeout(r, 5));
    }
  })();
  for (const about of ['Раз', 'Два']) await apply(a.admin, doc({ bases: { orders: { about, fields: { ord_contact: { hint: about } } } } }));
  await apply(a.admin, doc({ bases: { orders: { about: '', fields: { ord_contact: { hint: '' } } } } }));
  busy = false;
  await work;
  assert.equal((await a.sql`select count(*) as n from rows where base_id = ${orders}`)[0].n, made);
});

test('документ не расширяет права того, кто его применяет', async () => {
  const role = async (name: string, caps: string[]) => {
    const { id } = await ok(a.admin.post('/roles', { name }));
    for (const cap of caps) await ok(a.admin.put('/grants', { roleId: id, object: 'cap', objectId: cap, rights: true }));
    await a.sql`update roles set key = ${name} where id = ${id}`;
    return a.user({ roles: [name] });
  };
  const keeper = await role('keeper', ['settings', 'bases', 'processes']);
  const wider = doc({ rights: { keeper: { caps: ['settings', 'bases', 'processes', 'roles'] } } });
  assert.match((await plan(keeper, wider)).problems[0].text, /Создавать роли/);
  // Раздел без права не виден и в выгрузке, и чужой процесс тоже.
  const own = await exportAll(keeper);
  assert.ok(own.parts.bases && !own.parts.rights && !own.parts.roles && !own.parts.categories);
  assert.deepEqual(own.parts.processes, {});
  const alien = await plan(keeper, doc({ processes: { payment: { name: 'Мой платёж' } } }));
  assert.match(text(alien), /менять это вам нельзя/);

  const roler = await role('roler', ['settings', 'roles']);
  const gift = doc({ rights: { roler: { caps: ['settings', 'roles', 'finance_operate'] } } });
  const p = await plan(roler, gift);
  assert.match(p.problems[0].text, /которого нет у вас/);
  assert.equal((await roler.post('/config/apply', { ...gift, stamp: p.stamp })).status, 422);
  assert.equal((await a.sql`select 1 from grants g join roles r on r.id = g.role_id where r.key = 'roler' and object_id = 'finance_operate'`).length, 0);
  assert.equal((await (await a.user({ roles: ['lead'] })).post('/config/export', {})).status, 403);

  // Код без права на код.
  const step = { id: 'st_code', kind: 'code', title: 'Считает', inputs: [], code: 'return {}', outputs: [], save: [] };
  const withCode = doc({ kinds: { mine: { name: 'Моё' } }, processes: { coded: { name: 'С кодом', kind: 'kinds.mine', def: { ...emptyDef(), steps: [step] } } } });
  const coded = await plan(keeper, withCode);
  assert.ok(coded.problems.length);
  // Шаг «Код» добавляет другой модуль. Когда он есть, отказ должен быть именно из-за права.
  if (!(await plan(a.admin, withCode)).problems.length) assert.match(text(coded), /нужно право/);
  assert.equal((await a.sql`select 1 from processes where name = 'С кодом'`).length, 0);

  // Ключ ИИ-агента ограничен сильнее своего владельца.
  const [{ id }] = await a.sql`select id from users where login = 'admin'`;
  const admin = (await loadUser(a.sql, id))!;
  const denied = await planConfig(a.app, admin, { version: 1, parts: { roles: { lead: { name: 'Босс' } } } }, { deny: ['rights'] });
  assert.match(denied.plan.problems[0].text, /не разрешено/);
  const lossy = await planConfig(a.app, admin, { version: 1, parts: { bases: { klienty_salona: { fields: { uroven: { options: [] } } } } } }, { deny: ['loss'] });
  assert.match(JSON.stringify(lossy.plan.problems), /Такое изменение делает только человек/);
});

test('сравнение понятно без знания устройства и ничего не меняет', async () => {
  const before = JSON.stringify(await exportAll(a.admin));
  const p = await plan(a.admin, doc({
    rights: { junior: { kinds: { p2p: { start: true, watch: 'team' } }, caps: ['reports'] } },
    bases: { orders: { fields: { ord_amount: { type: 'text' }, rating: { name: 'Оценка', type: 'number' } } } },
  }));
  const lines = p.changes.flatMap((c) => [c.title, ...c.lines]);
  for (const line of ['Права роли «Джун»', 'Сможет запускать процессы вида «P2P»', 'Сможет видеть заявки процессов вида «P2P»: своей команды', 'Получит право «Создавать отчёты»', 'База «Заказы»', 'Новое поле «Оценка»: число', 'Поле «Сумма». Тип: деньги → текст']) assert.ok(lines.includes(line), `${line}\n${lines.join('\n')}`);
  assert.ok(p.warnings.some((w) => w.kind === 'rights' && w.text.includes('«Джун»: сможет запускать')));
  assert.equal(JSON.stringify(await exportAll(a.admin)), before);
});

test('история и откат: правки руками, применение, более поздние изменения остаются', async () => {
  const baseId = await a.id('bases', 'klienty_salona').catch(async () => (await a.sql`select id from bases where name = 'Клиенты салона'`)[0].id);
  const n = (await history(a.admin)).length;
  // Две правки подряд одного объекта это одна запись.
  await ok(a.admin.patch(`/bases/${baseId}`, { name: 'Гости' }));
  await ok(a.admin.patch(`/bases/${baseId}`, { about: 'Все, кто к нам ходит' }));
  let list = await history(a.admin);
  assert.equal(list.length, n + 1);
  assert.equal(list[0].source, 'hand');
  assert.deepEqual(list[0].changes[0].lines, ['Название: «Клиенты салона» → «Гости»', 'Описание: не задано → «Все, кто к нам ходит»']);

  // Пока не откатили, соседнюю настройку поменяли: откат её не трогает.
  await apply(a.admin, doc({ bases: { klienty_salona: { fields: { gorod: { name: 'Город', type: 'text' } } } } }));
  await apply(a.admin, { undo: list[0].id });
  const now = (await exportAll(a.admin)).parts.bases.klienty_salona;
  assert.deepEqual([now.name, now.about, now.fields.gorod?.name], ['Клиенты салона', '', 'Город']);
  assert.equal((await a.admin.post('/config/plan', { undo: list[0].id })).status, 409);

  // Документ добавил, изменил и удалил: откат возвращает всё.
  const before = await exportAll(a.admin);
  const done = await apply(a.admin, doc({
    teams: { night: { name: 'Ночная смена', parent: 'teams.komanda_1' } }, roles: { courier: { name: 'Курьер' } }, rights: { courier: { bases: { klienty_salona: { view: 'own' } } }, lead: { caps: ['reports'] } },
    bases: { klienty_salona: { fields: { uroven: { options: [{ id: 'one', label: 'Единственный' }] }, vozrast: { name: 'Возраст', type: 'number' } } } },
  }, ['bases.klienty_salona.fields.gorod', 'processes.assignment']));
  assert.ok(done.plan.warnings.some((w) => w.kind === 'loss' && w.text.includes('«Важный» стоит в 1 строке')), text(done.plan));
  const levels = async () => (await a.sql`select r.data -> f.id as v from rows r join fields f on f.base_id = r.base_id and f.name = 'Уровень' where r.base_id = ${baseId} and r.data ? f.id`).map((r) => r.v);
  assert.deepEqual(await levels(), []);
  const back = await plan(a.admin, { undo: done.historyId, publish: true });
  assert.ok(back.warnings.some((w) => /«Уровень» вернутся и прежние значения/.test(w.text)), text(back));
  await apply(a.admin, { undo: done.historyId, publish: true });
  assert.equal((await levels()).length, 1);
  assert.equal(JSON.stringify((await exportAll(a.admin)).parts), JSON.stringify(before.parts));
  list = await history(a.admin);
  assert.equal(list[0].undoOf, done.historyId);
  assert.equal(list.find((h) => h.id === done.historyId)!.undoneBy, list[0].id);
});

test('откат говорит о том, до чего не дотянулся: база с этой правкой лежит в корзине', async () => {
  await apply(a.admin, doc({ bases: { polka: { name: 'Полка', icon: 'box', fields: { nazvanie: { name: 'Название', type: 'text' } } }, stol: { name: 'Стол', icon: 'box', fields: { nazvanie: { name: 'Название', type: 'text' } } } } }));
  const done = await apply(a.admin, doc({ bases: { polka: { fields: { ves: { name: 'Вес', type: 'number' } } }, stol: { fields: { ves: { name: 'Вес', type: 'number' } } } } }));
  const [{ id }] = await a.sql`select id from bases where name = 'Полка'`;
  await ok(a.admin.del(`/bases/${id}`));
  const back = await plan(a.admin, { undo: done.historyId });
  assert.deepEqual(back.problems, []);
  assert.ok(back.warnings.some((w) => /«Полка»: сейчас в корзине/.test(w.text)), text(back));
  assert.ok(!back.warnings.some((w) => /«Стол»: сейчас в корзине/.test(w.text)), text(back));
  await apply(a.admin, { undo: done.historyId });
  const left = await a.sql`select b.name from fields f join bases b on b.id = f.base_id where f.name = 'Вес' and f.archived_at is null and b.name in ('Полка', 'Стол')`;
  assert.deepEqual(left.map((x) => x.name), ['Полка'], 'о том, что осталось, и предупредили');
  await a.sql`update bases set archived_at = now() where name = 'Стол'`;
});

test('выбранное выгружается вместе с нужным; чужой формат и незнакомые разделы', async () => {
  const part = await exportAll(a.admin, { pick: ['processes.digital_sale'] });
  assert.deepEqual(Object.keys(part.parts.processes).sort(), ['digital_sale', 'payment']);
  assert.ok(part.parts.bases.orders && part.parts.bases.goods && part.parts.roles.sales && part.parts.kinds.sales && part.parts.accounts && !part.parts.bases.partners);
  const c = await testApp({ empty: true });
  try {
    assert.deepEqual((await plan(c.admin, { doc: part, publish: true })).problems, []);
  } finally {
    await c.close();
  }
  const newer = await a.admin.post('/config/plan', { doc: { version: 2, parts: {} } });
  assert.equal(newer.status, 400);
  assert.match(newer.body.error.message, /более новой версией/);
  const strange = await plan(a.admin, doc({ hologram: { x: 1 }, roles: { lead: { about: 'Главный', aura: 'синяя' } } }));
  assert.deepEqual(strange.problems, []);
  assert.equal(strange.changes.length, 1);
  assert.match(text(strange), /hologram.*пропущен/);
  assert.match(text(strange), /roles\.lead\.aura/);
  // Переходы идут по одному, от версии документа до нынешней.
  const up = upgradeDoc({ version: 1, parts: { old: 1 } }, 3, { 1: (d) => ({ ...d, parts: { ...(d.parts as object), two: 2 } }), 2: (d) => ({ ...d, parts: { ...(d.parts as object), three: 3 } }) });
  assert.deepEqual(up, { version: 3, parts: { old: 1, two: 2, three: 3 } } satisfies ConfigDoc);
  const schema = await ok(a.admin.get('/config/schema'));
  assert.ok(schema.properties.parts.properties.bases.description);
});

test('свой шаблон сохраняется из системы, ставится, попадает в историю под своим именем и удаляется', async () => {
  const { id } = await ok(a.admin.post('/config/templates', { name: 'Наши поручения', about: 'Для филиала', pick: ['processes.assignment'] }));
  assert.equal((await a.admin.post('/config/templates', { name: 'наши поручения', pick: ['roles.lead'] })).status, 409);
  assert.equal((await a.admin.post('/config/templates', { name: 'Пусто', pick: [] })).status, 400);
  const info = (await ok(a.admin.get('/config/templates'))).find((t: any) => t.id === id);
  assert.deepEqual([info.builtin, info.contents.find((c: any) => c.part === 'processes').names], [false, ['Поручение']]);
  await ok(a.admin.patch(`/processes/${await a.id('processes', 'assignment')}`, { about: 'Переписали' }));
  await apply(a.admin, { templateId: id });
  assert.equal((await exportAll(a.admin)).parts.processes.assignment.about, 'Любое разовое дело для сотрудника. Автор принимает результат или возвращает его на доработку.');
  assert.deepEqual([(await history(a.admin))[0].source, (await history(a.admin))[0].label], ['template', 'Наши поручения']);
  await ok(a.admin.del(`/config/templates/${id}`));
  assert.equal((await a.admin.post('/config/plan', { templateId: id })).status, 404);
  assert.equal((await a.admin.del('/config/templates/empty')).status, 400);
});

test('показ таблицы и запуск заявки не принимаются за правку настройки, а возврат поля попадает в историю', async () => {
  const [bases, kind] = [await a.id('bases', 'partners'), await a.id('process_kinds', 'services')];
  // Процесс без постоянного ключа: сравнение настройки сразу выдало бы ему ключ.
  const def = { ...emptyDef(), steps: [{ id: 'x', kind: 'task', who: { kind: 'starter' }, action: 'делает', form: [], due: null, late: 'remind', watchers: [] }] };
  const [p] = await a.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published) values (${kind}, 'Без ключа', ${a.sql.json(def as never)}, 1) returning id`;
  await a.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, 'Без ключа', ${a.sql.json(def as never)})`;
  const keyed = async () => (await a.sql`select 1 from config_keys where scope = 'processes' and object_id = ${p.id}`).length;
  const before = (await history(a.admin))[0]?.id;
  await Promise.all(Array.from({ length: 12 }, () => ok(a.admin.post(`/processes/${p.id}/start`, { data: {} }))));
  await ok(a.admin.post(`/bases/${bases}/query`, {}));
  await ok(a.admin.post(`/bases/${bases}/rows`, { data: { pt_name: 'Новый партнёр' } }));
  assert.equal(await keyed(), 0, 'рабочее действие пересобирает настройку');
  assert.equal((await history(a.admin))[0]?.id, before);

  const field = await ok(a.admin.post(`/bases/${bases}/fields`, { name: 'Временное', type: 'text' }));
  await ok(a.admin.del(`/fields/${field.id}`));
  await ok(a.admin.post(`/fields/${field.id}/restore`));
  assert.match(JSON.stringify((await history(a.admin))[0].changes), /Временное/);
});

test('два запроса одновременно дают новому объекту один и тот же ключ', async () => {
  const kind = await b.sql<{ id: string }[]>`insert into process_kinds (name) values ('Одновременный вид') returning id`;
  await b.sql`insert into processes (kind_id, name, draft) select ${kind[0].id}, 'Одинаковое имя', ${b.sql.json(emptyDef() as never)} from generate_series(1, 5)`;
  const docs = await Promise.all(Array.from({ length: 10 }, () => exportAll(b.admin)));
  const keys = docs.map((d) => Object.keys(d.parts.processes ?? {}).filter((k) => k.startsWith('odinakovoe_imya')).sort().join());
  assert.equal(new Set(keys).size, 1, keys.join(' | '));
  assert.equal(keys[0].split(',').length, 5);
});
