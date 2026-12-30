// Найдено прогоном life.test.ts: процесс убрали в архив, и пробная копия перестала создаваться навсегда.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import { emptyCommission } from '@crm/shared/motivation';
import { emptyReport } from '@crm/shared/report';
import { makeBase, ok, publish } from './bricks-kit.ts';
import { copyApp, type CopyApp } from './sandbox-kit.ts';

let t: CopyApp;
before(async () => { t = await copyApp(); });
after(() => t.close());

test('процесс в архиве, а на него смотрят отчёт, права, раздел, бот и правило комиссий: копия всё равно создаётся', async () => {
  const deal = await t.id('processes', 'digital_sale');
  const sales = await t.id('roles', 'sales');
  const config = { ...emptyReport('requests'), of: deal, view: 'number', period: { field: null, kind: 'all' }, measures: [{ id: 'n', name: 'Сколько', fn: 'count', field: null }] };
  const { id: report } = await ok(t.admin.post('/reports', { name: 'Продажи за всё время', about: '', config }));
  await ok(t.admin.put('/grants', { roleId: sales, object: 'report', objectId: report, rights: { view: true } }));
  await ok(t.admin.post('/sections', { name: 'Витрина', icon: 'star', blocks: [{ id: 'b', kind: 'report', width: 'full', title: '', reportId: report, config: null }] }));
  // Второй отчёт сломан иначе: у него удалили поле, по которому он считает.
  await ok(t.admin.post('/reports', { name: 'Сумма заказов', about: '', config: { ...emptyReport('base'), of: await t.id('bases', 'orders'), view: 'number', period: { field: null, kind: 'all' }, measures: [{ id: 's', name: 'На сумму', fn: 'sum', field: 'ord_amount' }] } }));
  // Третий собран прямо в блоке раздела, рядом с исправным.
  const inner = { ...emptyReport('base'), of: await t.id('bases', 'orders'), view: 'number', period: { field: null, kind: 'all' } };
  await ok(t.admin.post('/sections', { name: 'Сводка', icon: 'star', blocks: [
    { id: 'x', kind: 'report', width: 'half', title: 'Сколько денег', reportId: null, config: { ...inner, measures: [{ id: 's', name: 'На сумму', fn: 'sum', field: 'ord_amount' }] } },
    { id: 'y', kind: 'report', width: 'half', title: 'Сколько заказов', reportId: null, config: { ...inner, measures: [{ id: 'n', name: 'Сколько', fn: 'count', field: null }] } },
  ] }));
  await ok(t.admin.del('/fields/ord_amount'));
  const { id: rule } = await ok(t.admin.post('/motivation/rules', { name: 'За проданное', def: { ...emptyCommission(), processes: [deal], who: 'starter', how: 'fixed', rate: 5 } }));
  await ok(t.admin.post(`/motivation/rules/${rule}/on`));
  const { id: bot } = await ok(t.admin.post('/telegram/bots', { name: 'Помощник', kind: 'staff', teamId: null, greeting: '' }));
  await ok(t.admin.patch(`/telegram/bots/${bot}`, { menu: [{ id: '', kind: 'start', name: 'Продажа', command: '', processId: deal }, { id: '', kind: 'tasks', name: 'Мои задачи', command: 'tasks' }] }));
  await ok(t.admin.post(`/processes/${deal}/archive`));

  const a = t.tab(t.admin.cookie);
  const s = await t.make(a);
  assert.deepEqual([s.status, s.error], ['ready', null]);
  for (const name of ['Продажи за всё время', 'Сумма заказов', 'За проданное']) assert.ok(s.notes.some((n) => n.includes(`«${name}» не вош`)), `о том, что «${name}» не вошло, сказано прямо: ${s.notes.join(' | ')}`);
  assert.ok(s.notes.some((n) => /Раздел «Сводка».*Сколько денег/.test(n)), s.notes.join(' | '));
  const [kept] = await t.inside()`select layout from sections where name = 'Сводка'`;
  assert.deepEqual([JSON.stringify(kept.layout).includes('Сколько заказов'), JSON.stringify(kept.layout).includes('Сколько денег')], [true, false], 'исправный блок на месте');
  assert.deepEqual(await ok(a.get('/copy/changes')), { changes: [], live: [] }, 'разницы с работой нет: ничего не предложат удалить');
  // В рабочей системе всё осталось.
  assert.equal((await t.sql`select 1 from grants where object = 'report' and object_id = ${report}`).length, 1);
  assert.equal((await t.sql`select 1 from commission_rules where id = ${rule} and active and archived_at is null`).length, 1);
});

test('процесс смотрит на базу, которую убрали в корзину: копия создаётся, а процесс в ней назван и остался черновиком', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' }, Сумма: { type: 'number' } });
  const id = await publish(t, {
    form: [{ id: 'who', name: 'Кто', type: 'link', linkBaseId: base.id }],
    steps: [{ id: 'save', kind: 'record', name: 'Записать', op: 'create', baseId: base.id, target: 'filter', filter: everything, set: [{ fieldId: base.f.Имя, value: { value: 'Новый' } }] } as never],
  });
  const [{ name }] = await t.sql`select name from processes where id = ${id}`;
  await ok(t.admin.del(`/bases/${base.id}`));
  const a = t.tab(t.admin.cookie);
  const s = await t.make(a);
  assert.deepEqual([s.status, s.error], ['ready', null]);
  assert.ok(s.notes.some((x) => x.includes(`«${name}»`)), s.notes.join(' | '));
  assert.deepEqual((await t.inside()`select published is not null as live from processes where name = ${name}`).map((x) => x.live), [false], 'на работе он шёл бы с ошибкой, в копии ждёт исправления');
  assert.deepEqual(await ok(a.get('/copy/changes')), { changes: [], live: [] }, 'сам по себе он правкой копии не считается');
  // Файл настройки с таким процессом тоже читается, а не падает на «Непонятной ссылке».
  const doc = await ok(t.admin.post('/config/export', {}));
  const key = Object.keys(doc.parts.processes).find((k) => doc.parts.processes[k].name === name)!;
  const plan = await ok(t.admin.post('/config/plan', { doc: { version: doc.version, parts: { processes: { [key]: { ...doc.parts.processes[key], about: 'Проверить базу' } } } } }));
  assert.deepEqual(plan.problems, []);
});
