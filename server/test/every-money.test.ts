// Деньги и мотивация: адреса, которые раньше не вызывала ни одна проверка. Каждый с пяти сторон: дело, без прав, негодное, повтор, чужой номер.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { emptyCommission } from '@crm/shared/motivation';
import { NOWHERE } from './every-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { fails, ok } from './signin-kit.ts';

let t: TestApp;
let a: Client;
let junior: Client;
// Кто раз за разом пробует менять настройку без прав, тому сервер перестаёт отвечать: на каждую проверку свой человек.
beforeEach(async () => void (junior = await t.user({ roles: ['junior'] })));
before(async () => {
  t = await testApp();
  a = t.admin;
  await ok(a.put('/finance/main', { currency: 'EUR' }));
});
after(() => t.close());
const item = async (url: string, id: string) => {
  const r = await ok(a.get(url));
  const list = (Array.isArray(r) ? r : (r.items ?? r.sets ?? r.sources ?? r.lines ?? r.rules ?? r.companies ?? r.currencies)) as { id?: string; code?: string; archived?: boolean }[];
  const x = list.find((i) => i.id === id || i.code === id);
  assert.ok(x, `${url}: нет ${id} в ${JSON.stringify(r).slice(0, 300)}`);
  return x as Record<string, any>;
};
/** В архив и обратно: повтор не ломает, без прав и с чужим номером отказ. */
async function shelf(name: string, id: string, archive: string, restore: string, archived: () => Promise<boolean>): Promise<void> {
  const at = (act: string) => archive.replace(':id', id).replace(/\w+$/, act);
  const [off, on] = [archive.slice(archive.lastIndexOf('/') + 1), restore.slice(restore.lastIndexOf('/') + 1)];
  for (const act of [off, on]) {
    await fails(junior.post(at(act), {}), 403);
    await fails(a.post(archive.replace(':id', NOWHERE).replace(/\w+$/, act), {}), 404);
  }
  await ok(a.post(at(off), {}));
  assert.equal(await archived(), true, `${name}: в архиве`);
  const twice = await a.post(at(off), {});
  assert.ok(twice.status < 500 && (twice.status < 300 || twice.body.error.message), `${name}: второй раз в архив ${twice.status}`);
  assert.equal(await archived(), true, `${name}: всё ещё в архиве`);
  await ok(a.post(at(on), {}));
  assert.equal(await archived(), false, `${name}: вернулось`);
  const again = await a.post(at(on), {});
  assert.ok(again.status < 500, `${name}: второй раз вернуть ${again.status}`);
  assert.equal(await archived(), false);
}

test('статьи и проекты: имя, архив и возврат', async () => {
  const top = (await ok(a.post('/finance/categories', { name: 'Аренда офиса', kind: 'expense' }))).id;
  const sub = (await ok(a.post('/finance/categories', { name: 'Свет', kind: 'expense', parentId: top }))).id;
  await ok(a.patch(`/finance/categories/${sub}`, { name: 'Электричество' }));
  assert.equal((await item('/finance/categories', sub)).name, 'Электричество');
  await fails(junior.patch(`/finance/categories/${sub}`, { name: 'Чужое' }), 403);
  await fails(a.patch(`/finance/categories/${sub}`, { name: '  ' }), 400);
  await fails(a.patch(`/finance/categories/${NOWHERE}`, { name: 'Нет' }), 404);
  await fails(a.patch(`/finance/categories/${top}`, { parentId: top }), 400);
  assert.match((await fails(a.post(`/finance/categories/${top}/archive`, {}), 409)).body.error.message, /есть другие/);
  await shelf('статья', sub, '/finance/categories/:id/archive', '/finance/categories/:id/restore', async () => (await item('/finance/categories', sub)).archived);
  const salary = (await t.sql`select id from categories where key = 'salary'`)[0].id;
  assert.match((await fails(a.post(`/finance/categories/${salary}/archive`, {}), 409)).body.error.message, /зарплата/);
  const p = (await ok(a.post('/finance/projects', { name: 'Ремонт' }))).id;
  await ok(a.patch(`/finance/projects/${p}`, { name: 'Ремонт склада' }));
  assert.equal((await item('/finance/projects', p)).name, 'Ремонт склада');
  await fails(junior.patch(`/finance/projects/${p}`, { name: 'Чужое' }), 403);
  await fails(a.patch(`/finance/projects/${p}`, { name: 1 }), 400);
  await fails(a.patch(`/finance/projects/${NOWHERE}`, { name: 'Нет' }), 404);
  await shelf('проект', p, '/finance/projects/:id/archive', '/finance/projects/:id/restore', async () => (await item('/finance/projects', p)).archived);
});

test('вторая компания, валюта, набор и источник курсов: архив и возврат', async () => {
  const c = (await ok(a.post('/finance/companies', { name: 'Вторая компания' }))).id;
  await shelf('компания', c, '/finance/companies/:id/archive', '/finance/companies/:id/restore', async () => (await t.sql`select archived_at from companies where id = ${c}`)[0].archived_at !== null);
  const gone = async (code: string) => (await t.sql`select archived_at from currencies where code = ${code}`)[0].archived_at !== null;
  for (const act of ['archive', 'restore']) await fails(junior.post(`/finance/currencies/RUB/${act}`, {}), 403);
  await ok(a.post('/finance/currencies/RUB/archive', {}));
  assert.equal(await gone('RUB'), true);
  await ok(a.post('/finance/currencies/RUB/restore', {}));
  assert.equal(await gone('RUB'), false);
  await fails(a.post('/finance/currencies/XXX/restore', {}), 404);
  await fails(a.post('/finance/currencies/EUR/archive', {}), 409);
  await fails(junior.post('/finance/rate-sets', { name: 'Чужой' }), 403);
  await fails(a.post('/finance/rate-sets', {}), 400);
  const set = (await ok(a.post('/finance/rate-sets', { name: 'Оптовый' }))).id;
  await shelf('набор курсов', set, '/finance/rate-sets/:id/archive', '/finance/rate-sets/:id/restore', async () => (await t.sql`select archived_at from rate_sets where id = ${set}`)[0].archived_at !== null);
  const source = (await ok(a.post('/finance/rate-sources', { name: 'Биржа', base: 'USD', quote: 'EUR', url: 'https://rates.example.invalid/v1', path: 'price', everyMinutes: 60 }))).id;
  await shelf('источник', source, '/finance/rate-sources/:id/archive', '/finance/rate-sources/:id/restore', async () => (await t.sql`select archived_at from rate_sources where id = ${source}`)[0].archived_at !== null);
});

test('удержания и схемы оплаты: архив и возврат', async () => {
  const d = (await ok(a.post('/finance/deductions', { name: 'Сбор', kind: 'withhold', percent: 3 }))).id;
  await shelf('удержание', d, '/finance/deductions/:id/archive', '/finance/deductions/:id/restore', async () => (await t.sql`select archived_at from deductions where id = ${d}`)[0].archived_at !== null);
  const s = (await ok(a.post('/finance/pay-schemes', { name: 'Оклад', monthly: true, hourly: false }))).id;
  await shelf('схема', s, '/finance/pay-schemes/:id/archive', '/finance/pay-schemes/:id/restore', async () => (await t.sql`select archived_at from pay_schemes where id = ${s}`)[0].archived_at !== null);
});

test('уровни, комиссии и повышения: правка, выключение, архив и возврат', async () => {
  const lead = await t.id('roles', 'lead');
  const line = (await ok(a.post('/motivation/lines', { name: 'Продавцы', roleId: lead }))).id;
  await ok(a.patch(`/motivation/lines/${line}`, { name: 'Менеджеры', about: 'Кто продаёт' }));
  assert.equal((await t.sql`select name from grade_lines where id = ${line}`)[0].name, 'Менеджеры');
  await fails(junior.patch(`/motivation/lines/${line}`, { name: 'Чужое' }), 403);
  await fails(a.patch(`/motivation/lines/${line}`, { name: '' }), 400);
  await fails(a.patch(`/motivation/lines/${NOWHERE}`, { name: 'Нет' }), 404);
  const grade = async (name: string) => (await ok(a.post('/motivation/grades', { lineId: line, name }))).id as string;
  const [low, high, spare] = [await grade('Первый'), await grade('Второй'), await grade('Третий')];
  const inArchive = (table: string, id: string) => async () => (await t.sql`select archived_at from ${t.sql(table)} where id = ${id}`)[0].archived_at !== null;
  await shelf('уровень', spare, '/motivation/grades/:id/archive', '/motivation/grades/:id/restore', inArchive('grades', spare));
  const process = await t.id('processes', 'promotion').catch(async () => {
    await fails(junior.post('/motivation/process', {}), 403);
    return (await ok(a.post('/motivation/process', {}))).id as string;
  });
  await fails(a.post('/motivation/process', {}), 409);
  const rule = { name: 'Во второй', fromId: low, toId: high, match: 'any', period: 'days90', items: [{ metric: 'days', value: 20 }], waitDays: 60, processId: process };
  const up = (await ok(a.post('/motivation/promotions', rule))).id;
  await ok(a.patch(`/motivation/promotions/${up}`, { ...rule, waitDays: 30 }));
  assert.equal((await t.sql`select wait_days from promotion_rules where id = ${up}`)[0].wait_days, 30);
  await fails(junior.patch(`/motivation/promotions/${up}`, rule), 403);
  await fails(a.patch(`/motivation/promotions/${up}`, { ...rule, items: [{ metric: 'нет такого', value: 1 }] }), 400);
  await fails(a.patch(`/motivation/promotions/${NOWHERE}`, rule), 404);
  await ok(a.post(`/motivation/promotions/${up}/off`, {}));
  await fails(junior.post(`/motivation/promotions/${up}/off`, {}), 403);
  assert.equal((await t.sql`select active from promotion_rules where id = ${up}`)[0].active, false);
  await shelf('условия повышения', up, '/motivation/promotions/:id/archive', '/motivation/promotions/:id/restore', inArchive('promotion_rules', up));
  assert.match((await fails(a.post(`/motivation/lines/${line}/archive`, {}), 409)).body.error.message, /условиях повышения/);
  await ok(a.post(`/motivation/promotions/${up}/archive`, {}));
  await shelf('линейка', line, '/motivation/lines/:id/archive', '/motivation/lines/:id/restore', inArchive('grade_lines', line));
  const commission = (await ok(a.post('/motivation/rules', { name: 'Процент', def: { ...emptyCommission(), processes: [process], who: 'starter', how: 'fixed', rate: 3 } }))).id;
  await ok(a.post(`/motivation/rules/${commission}/off`, {}));
  await shelf('правило комиссии', commission, '/motivation/rules/:id/archive', '/motivation/rules/:id/restore', inArchive('commission_rules', commission));
});
