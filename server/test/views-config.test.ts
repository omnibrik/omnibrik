// Отчёты, разделы и меню в едином документе: туда и обратно без потерь, без людей и без чужих id.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HIDDEN, type ConfigDoc, type Plan } from '@crm/shared/config/doc';
import { emptyReport } from '@crm/shared/report';
import { testApp, type TestApp } from './helpers.ts';

const ok = <T extends { status: number; body: any }>(r: T): any => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const out = async (t: TestApp): Promise<ConfigDoc> => ok(await t.admin.post('/config/export', {}));
const apply = async (t: TestApp, doc: ConfigDoc): Promise<Plan> => {
  const plan: Plan = ok(await t.admin.post('/config/plan', { doc, publish: true }));
  assert.deepEqual(plan.problems, []);
  ok(await t.admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp }));
  return plan;
};

test('документ: выгрузка, пустая система, вторая выгрузка равна первой, повтор без изменений', async () => {
  const [t, other] = await Promise.all([testApp(), testApp({ empty: true })]);
  try {
    const [orders, team, sales, lead, deal] = [await t.id('bases', 'orders'), await t.id('teams', 'Команда 1'), await t.id('roles', 'sales'), await t.id('roles', 'lead'), await t.id('processes', 'digital_sale')];
    const person = await t.user({ roles: ['sales'] });
    const filter = { match: 'all', items: [{ id: 'a', field: 'ord_amount', op: 'gt', value: 150_050 }, { id: 'b', field: '@owner', op: 'eq', value: person.id }, { match: 'any', items: [{ id: 'c', field: '@team', op: 'eq', value: team }, { id: 'd', field: 'ord_type', op: 'in', value: ['key', 'sub'] }] }] };
    const goal = { measure: 'm1', per: 'month', plan: [{ key: '*', from: '2026-01-01', value: 10 }, { key: team, from: '2026-01-01', value: 20 }] };
    const { id: report } = ok(await t.admin.post('/reports', { name: 'Крупные заказы', about: 'Проверка', config: { ...emptyReport('base', orders), filter, view: 'rating', groups: [{ field: '@team' }], goal } }));
    const { id: byPerson } = ok(await t.admin.post('/reports', { name: 'Цели людей', config: { ...emptyReport('requests', deal), view: 'rating', groups: [{ field: 'starter' }], goal: { ...goal, plan: [...goal.plan.slice(0, 1), { key: person.id, from: '2026-01-01', value: 5 }] }, filter: { match: 'all', items: [{ id: 'a', field: 'row.ord_amount', op: 'gt', value: 100 }] } } }));
    ok(await t.admin.put(`/reports/${report}/schedule`, { schedule: { every: 'week', day: 1, time: '10:30', roleIds: [lead] } }));
    const { id: section } = ok(await t.admin.post('/sections', {
      name: 'Стол', icon: 'star', blocks: [
        { id: 'a', kind: 'base', baseId: orders, view: 'board', field: 'ord_type', columns: ['ord_buyer'], filter }, { id: 'b', kind: 'report', reportId: report, width: 'half' }, { id: 'c', kind: 'report', config: emptyReport('requests', deal), width: 'half' },
        { id: 'd', kind: 'start', processIds: [await t.id('processes', 'assignment')] }, { id: 'e', kind: 'form', baseId: orders, fields: ['ord_buyer'] }, { id: 'f', kind: 'text', text: '# Привет' }, { id: 'g', kind: 'requests', processId: deal },
      ],
    }));
    ok(await t.admin.put('/menu', {
      items: [{ id: 'g', kind: 'group', name: 'Продажи', items: [{ id: 's', kind: 'section', sectionId: section, hiddenFor: [lead] }, { id: 'r', kind: 'report', reportId: report }, { id: 'b', kind: 'base', baseId: orders }] }, { id: 'p', kind: 'process', processId: deal }, { id: 'h', kind: 'page', page: 'home' }],
      homes: [{ roleId: sales, sectionId: section }],
    }));
    await t.admin.put('/finance/main', { currency: 'USD' });
    await other.admin.put('/finance/main', { currency: 'USD' });

    const first = await out(t);
    const text = JSON.stringify([first.parts.reports, first.parts.sections, first.parts.menu]);
    assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-/, 'в документе остались id');
    const parts = first.parts as any;
    const item = parts.reports.krupnye_zakazy;
    assert.deepEqual([item.config.of, item.config.filter.items[0].value, item.config.filter.items[1].value, item.config.filter.items[2].items[0].value], ['bases.orders', 1500.5, HIDDEN, 'teams.komanda_1']);
    assert.deepEqual([item.schedule.roleIds, item.config.goal.plan[1].key, parts.reports.tseli_lyudey.config.goal.plan.length], [['roles.lead'], 'teams.komanda_1', 1]);
    assert.deepEqual([parts.sections.stol.blocks[0].baseId, parts.sections.stol.blocks[1].reportId, parts.menu.items[0].items[0].hiddenFor, parts.menu.homes], ['bases.orders', 'reports.krupnye_zakazy', ['roles.lead'], [{ roleId: 'roles.sales', sectionId: 'sections.stol' }]]);

    const plan = await apply(other, first);
    assert.equal(plan.warnings.filter((w) => w.text.includes('по сотруднику')).length, 2, 'о пропавшем условии сказано');
    const second = (await out(other)).parts as any;
    // Условия по человеку в чужой системе нет: остальное совпадает.
    const drop = (list: unknown[]) => list.filter((x: any) => x.value !== HIDDEN);
    item.config.filter.items = drop(item.config.filter.items);
    parts.sections.stol.blocks[0].filter.items = drop(parts.sections.stol.blocks[0].filter.items);
    for (const key of ['reports', 'sections', 'menu', 'rights']) assert.deepEqual(second[key], parts[key], key);
    const again: Plan = ok(await other.admin.post('/config/plan', { doc: { ...first, parts }, publish: true }));
    assert.deepEqual([again.changes, again.problems], [[], []]);

    // Правка документом: личная цель и условие по человеку остаются в системе.
    const doc: ConfigDoc = { version: 1, parts: { reports: { tseli_lyudey: { config: { limit: 5 } }, krupnye_zakazy: { about: 'Новое описание' } } } };
    await apply(t, doc);
    const [a, b] = await Promise.all([byPerson, report].map(async (id) => ok(await t.admin.get(`/reports/${id}`)).config));
    assert.deepEqual([a.limit, a.goal.plan.map((p: { key: string }) => p.key), b.filter.items[1].value], [5, ['*', person.id], person.id]);
    // Просмотр отчёта в историю настройки не попадает.
    const before = (await t.sql`select count(*) as n from config_history`)[0].n;
    ok(await t.admin.post(`/data/reports/${report}/run`));
    assert.equal((await t.sql`select count(*) as n from config_history`)[0].n, before);
    assert.ok(JSON.stringify(ok(await t.admin.get('/config/schema'))).includes('Кнопки запуска процессов'), 'руководство для ИИ-агента знает блоки');
  } finally {
    await Promise.all([t.close(), other.close()]);
  }
});
