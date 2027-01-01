// «Мои процессы» в боковом меню: кому что видно, порядок, отметка «новый», настройка и перенос.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { MINE, PAGES, type MenuConfig, type MenuEntry, type MenuItem, type MenuState } from '@crm/shared/menu';
import { emptyDef, type ProcessDef } from '@crm/shared/process';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let sales: Client;
let lead: Client;
let kindId: string;
const role: Record<string, string> = {};
const ok = <T extends { status: number; body: any }>(r: T): any => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const steps: ProcessDef['steps'] = [{ id: 'e', kind: 'end', label: 'Готово', outcome: 'ok' }];
const make = async (name: string, def: Partial<ProcessDef> = {}): Promise<string> => {
  const { id } = ok(await t.admin.post('/processes', { kindId, name, def: { ...emptyDef(), steps, ...def } }));
  ok(await t.admin.post(`/processes/${id}/publish`, { rev: 1 }));
  return id;
};
const rights = async (key: string, processId: string, rights: object | null) => ok(await t.admin.put('/grants', { roleId: role[key], object: 'process', objectId: processId, rights }));
const START = { start: true, watch: 'own', edit: false };
const menuOf = async (c: Client): Promise<MenuEntry[]> => ok(await c.get('/me')).menu;
const mine = async (c: Client): Promise<MenuEntry | undefined> => (await menuOf(c)).find((e) => e.mine);
const names = async (c: Client): Promise<string[]> => ((await mine(c))?.items ?? []).map((e) => e.name);
const saveMenu = async (items: object[]) => ok(await t.admin.put('/menu', { items }));
const page = (id: string) => ({ id, kind: 'page', page: id });

before(async () => {
  t = await testApp();
  for (const r of ['sales', 'lead', 'hr', 'admin']) role[r] = await t.id('roles', r);
  // Готовые процессы и права на них здесь только мешают: каждый тест открывает своё.
  await t.sql`delete from grants where object in ('kind', 'process')`;
  await t.sql`update processes set archived_at = now()`;
  kindId = ok(await t.admin.post('/kinds', { name: 'Проверка меню', icon: 'box', color: 'slate', about: '' })).id;
  sales = await t.user({ roles: ['sales'], team: 'Команда 1' });
  lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
});
after(() => t.close());

test('опубликованный процесс сам появляется у того, кто может его запустить, и пропадает вместе с правом и в архиве', async () => {
  assert.equal(await mine(sales), undefined, 'процессов нет, и группы нет');
  const id = await make('Возврат денег');
  assert.equal(await mine(sales), undefined, 'без права запуска не появился');
  await rights('sales', id, START);
  const menu = await menuOf(sales);
  const at = menu.findIndex((e) => e.mine);
  assert.equal(menu[at - 1].path, '/processes', 'группа стоит после «Процессов»');
  assert.deepEqual([menu[at].name, menu[at].mine], ['Мои процессы', { add: false }], 'создавать процессы продавцу нельзя');
  assert.deepEqual(menu[at].items!.map((e) => [e.name, e.path, e.start, e.fresh]), [['Возврат денег', `/requests?process=${id}`, id, true]], '«Процессы» стоят рядом: ссылка на ту же страницу ни к чему');
  assert.equal(await mine(lead), undefined, 'у остальных его нет');
  assert.deepEqual((await mine(t.admin))!.mine, { add: true });
  assert.equal((await mine(t.admin))!.items![0].fresh, undefined, 'тому, кто опубликовал, он не новый');

  ok(await sales.post('/data/menu/visit', { processId: id }));
  assert.equal((await mine(sales))!.items![0].fresh, undefined, 'открыл, и точка погасла');
  assert.equal((await lead.post('/data/menu/visit', { processId: id })).status, 404);
  assert.ok(!JSON.stringify((await sales.get(`/search?q=${encodeURIComponent('возврат')}`)).body.find((g: { kind: string }) => g.kind === 'pages') ?? '').includes(id), 'в поиске процесс не повторяется среди разделов');

  await rights('sales', id, { start: false, watch: 'own', edit: false });
  assert.equal(await mine(sales), undefined, 'право забрали');
  await rights('sales', id, START);
  ok(await t.admin.post(`/processes/${id}/archive`));
  assert.equal(await mine(sales), undefined, 'процесс в архиве');
  ok(await t.admin.post(`/processes/${id}/restore`));
  assert.deepEqual(await names(sales), ['Возврат денег']);
});

test('кнопкой не запускается: виден только тому, кто отвечает; чужой команде не предлагается', async () => {
  const daily = await make('Ежедневная сверка', { start: { kind: 'schedule', every: 'min', day: 1, time: '00:00', n: 60, days: [1, 2, 3, 4, 5, 6, 7] } as ProcessDef['start'] });
  await rights('lead', daily, { start: true, watch: 'all', edit: false });
  assert.equal(await mine(lead), undefined);
  const boss = await t.user({ roles: ['hr'] });
  ok(await t.admin.patch(`/processes/${daily}`, { ownerIds: [boss.id] }));
  assert.deepEqual((await mine(boss))!.items!.map((e) => [e.name, e.start]), [['Ежедневная сверка', undefined]], 'ответственный видит, но запускать нечего');

  const other = await make('Только второй команде', { teams: [await t.id('teams', 'Команда 2')] });
  await rights('sales', other, START);
  assert.ok(!(await names(sales)).includes('Только второй команде'));
  const second = await t.user({ roles: ['sales'], team: 'Команда 2' });
  assert.ok((await names(second)).includes('Только второй команде'));
});

test('сверху то, чем пользуются чаще; обычно пять; новый виден, даже если все места заняты', async () => {
  const worker = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const ids: string[] = [];
  for (let i = 1; i <= 9; i++) {
    ids.push(await make(`Дело ${i}`));
    await rights('lead', ids.at(-1)!, START);
  }
  const start = async (i: number, times: number) => { for (let k = 0; k < times; k++) ok(await worker.post(`/processes/${ids[i - 1]}/start`, { data: {} })); };
  for (let i = 1; i <= 7; i++) await start(i, i === 5 ? 4 : i === 2 ? 3 : 1);
  ok(await worker.post('/data/menu/visit', { processId: ids[1] }));
  ok(await worker.post('/data/menu/visit', { processId: ids[1] }));
  const list = await names(worker);
  assert.deepEqual(list.slice(0, 2), ['Дело 2', 'Дело 5'], 'считаются и запуски, и открытия');
  assert.deepEqual([list.length, list.at(-1)], [6, 'Все процессы']);
  assert.ok(list.includes('Дело 8') && list.includes('Дело 9'), 'новые не потерялись за теми, что в работе');
  // Привычка полугодовой давности уступает недавней.
  await t.sql`update process_visits set visited_at = now() - interval '180 days' where user_id = ${worker.id} and process_id = ${ids[1]}`;
  assert.equal((await names(worker))[0], 'Дело 5');
  assert.notDeepEqual((await names(lead)).slice(0, 2), ['Дело 2', 'Дело 5'], 'порядок у каждого свой');
  // Сколько показывать, решает компания.
  await saveMenu([page('processes'), { id: 'm', kind: 'my_processes', limit: 3 }]);
  const few = await names(worker);
  assert.deepEqual([few.length, few[0], few.at(-1)], [4, 'Дело 5', 'Все процессы']);
  assert.ok(few.includes('Дело 8') || few.includes('Дело 9'), 'новому место есть и в коротком списке');
  await saveMenu([page('processes'), { id: 'm', kind: 'my_processes', limit: 20 }]);
  assert.deepEqual([(await names(worker)).length, (await names(worker)).includes('Все процессы')], [9, false], 'показано всё');
  await saveMenu([{ id: 'm', kind: 'my_processes', limit: 20 }]);
  assert.equal((await names(worker)).at(-1), 'Все процессы', 'другого пути к процессам в меню нет');
  ok(await t.admin.del('/menu'));
});

test('обычное меню разложено по группам; пустые разделы видит только тот, кто может их начать', async () => {
  const shape = (menu: MenuEntry[]) => menu.map((e) => (e.items && !e.mine ? { [e.name]: e.items.map((y) => y.path), ...(e.closed ? { closed: true } : {}) } : (e.path ?? e.name)));
  await t.sql`delete from commissions`;
  await t.sql`delete from shifts`;
  await t.sql`delete from shift_drafts`;
  const own = (x: unknown) => typeof x === 'string' && x.startsWith('/s/');
  const before = shape(await menuOf(t.admin));
  assert.ok(before.findLastIndex(own) < before.findIndex((x) => typeof x !== 'string'), 'свои разделы стоят перед группами');
  assert.deepEqual(before.filter((x) => !own(x)), ['/', '/tasks', '/inbox', '/bases', '/processes', 'Мои процессы', '/watch', { 'Деньги и отчёты': ['/finance', '/motivation', '/reports'] },
    { 'Люди и знания': ['/company', '/knowledge', '/shifts', '/people'] }, { Инструменты: ['/papers', '/calculators'], closed: true }, '/settings']);

  const has = async (c: Client, path: string) => JSON.stringify(await menuOf(c)).includes(`"${path}"`);
  assert.equal(await has(sales, '/shifts'), false, 'смен в компании нет, и пункта нет');
  assert.equal(await has(lead, '/shifts'), false);
  ok(await t.admin.patch(`/teams/${await t.id('teams', 'Команда 1')}`, { leadId: lead.id }));
  assert.equal(await has(lead, '/shifts'), true, 'руководитель команды может поставить первую смену');
  assert.ok((ok(await t.admin.get('/menu')) as MenuState).idle.includes('shifts'));
  // Пункт один: название группы над ним ничего не добавляет.
  await saveMenu([page('home'), { id: 'g', kind: 'group', name: 'Команда', flat: true, items: [page('company'), page('shifts')] }, { id: 'k', kind: 'group', name: 'Одна', items: [page('tasks')] }]);
  assert.deepEqual(shape(await menuOf(sales)), ['/', '/company', { Одна: ['/tasks'] }], 'группу, которую администратор собрал сам, показываем как есть');

  ok(await t.admin.put('/choices/menuEmpty', { value: true }));
  assert.equal(await has(sales, '/shifts'), true, 'компания решила показывать всё');
  ok(await t.admin.put('/choices/menuEmpty', { value: false }));
  const day = addDays(ourToday(), 1);
  ok(await t.admin.post('/shifts/edit', { add: [{ userId: sales.id, day, from: '09:00', to: '18:00' }] }));
  assert.equal(await has(sales, '/shifts'), true, 'графиком начали пользоваться');
  ok(await t.admin.del('/menu'));
});

test('меню ролей: группу двигают, переименовывают, прячут от роли и убирают', async () => {
  const both = await t.user({ roles: ['sales', 'lead'], team: 'Команда 1' });
  const group = { id: 'm', kind: 'my_processes', name: 'Что запустить', icon: 'zap', closed: true, hiddenFor: [role.sales] };
  await saveMenu([group, page('home'), page('tasks')]);
  const seen = (await menuOf(lead))[0];
  assert.deepEqual([seen.name, seen.icon, seen.closed, !!seen.items?.length], ['Что запустить', 'zap', true, true]);
  const hidden = JSON.stringify(ok(await sales.get('/me')).menu);
  assert.ok(!hidden.includes('Что запустить') && !hidden.includes('/requests?process='), 'роли, от которой группа спрятана, не приходит ничего');
  assert.ok(await mine(both), 'другая роль человека группу показывает');
  const eyes = ok(await t.admin.post('/data/menu', { roleId: role.sales })).menu as MenuEntry[];
  assert.ok(!eyes.some((e) => e.mine));
  assert.equal((await t.admin.put('/menu', { items: [group, { ...group, id: 'n' }] })).status, 400, 'вторая такая же группа ни к чему');

  await saveMenu([page('home')]);
  assert.equal(await mine(lead), undefined, 'убранная группа сама не возвращается');
});

test('у тех, кто собрал меню раньше, группа появляется в конце, и её видно в редакторе', async () => {
  await saveMenu([page('home'), page('tasks')]);
  ok(await t.admin.put('/choices/menuEmpty', { value: true }));
  // Так меню выглядело до появления группы и двух разделов.
  const old = PAGES.map((p) => p.id).filter((id) => id !== 'company' && id !== 'knowledge');
  await t.sql`update settings set value = ${t.sql.json({ items: [page('home'), page('tasks')].map((x) => ({ ...x, name: '', icon: '', hiddenFor: [] })), homes: [], known: old })} where key = 'menu'`;
  assert.deepEqual((await menuOf(lead)).map((e) => e.path ?? e.name), ['/', '/tasks', '/company', '/knowledge', 'Мои процессы']);
  const { config } = ok(await t.admin.get('/menu')) as { config: MenuConfig };
  assert.deepEqual(config.items.map((x) => (x.kind === 'page' ? x.page : x.kind)), ['home', 'tasks', 'company', 'knowledge', MINE.id]);
  // Сохранили, ничего не меняя: новое не пропало.
  ok(await t.admin.put('/menu', { items: config.items, homes: config.homes }));
  assert.equal((await menuOf(lead)).at(-1)!.name, 'Мои процессы');
});

test('настройка группы переносится документом на пустую систему', async () => {
  const group = { id: 'm', kind: 'my_processes', name: 'Запустить', icon: 'zap', closed: true, hiddenFor: [role.sales] };
  await saveMenu([page('home'), group, page('processes')]);
  const doc: ConfigDoc = ok(await t.admin.post('/config/export', {}));
  const items = (doc.parts as { menu: { items: MenuItem[] } }).menu.items;
  assert.deepEqual(items[1], { ...group, hiddenFor: ['roles.sales'] });
  const other = await testApp({ empty: true });
  try {
    const part = { version: 1, parts: { roles: doc.parts.roles, menu: doc.parts.menu } } as ConfigDoc;
    const plan: Plan = ok(await other.admin.post('/config/plan', { doc: part, publish: true }));
    assert.deepEqual(plan.problems, []);
    ok(await other.admin.post('/config/apply', { doc: part, publish: true, stamp: plan.stamp }));
    const second: ConfigDoc = ok(await other.admin.post('/config/export', {}));
    assert.deepEqual(second.parts.menu, doc.parts.menu);
    assert.ok(JSON.stringify(ok(await other.admin.get('/config/schema'))).includes('Группа «Мои процессы»'), 'ИИ-агент знает о группе');
  } finally {
    await other.close();
  }
});
