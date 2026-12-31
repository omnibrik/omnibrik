// Готовые шаблоны: каждый ставится на пустую систему, его процессы публикуются, а заявки идут.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import type { ProcessDef } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { loadUser } from '../src/core/access.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { testApp, type TestApp } from './helpers.ts';

async function install(t: TestApp, templateId: string): Promise<Plan> {
  const body = { templateId, publish: true };
  const p = (await t.admin.post<Plan>('/config/plan', body)).body;
  assert.deepEqual(p.problems, []);
  const r = await t.admin.post('/config/apply', { ...body, stamp: p.stamp });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return p;
}
/** Каналы клиентам подключают потом: на это у процессов есть ветка «Не вышло». */
const later = /подключает администратор/;
const all = async (t: TestApp): Promise<ConfigDoc> => (await t.admin.post('/config/export', {})).body;

for (const { id, name } of BUILTIN) {
  test(`шаблон «${name}» ставится на пустую систему и работает`, async () => {
    const t = await testApp({ empty: true });
    try {
      // Точность основной валюты не должна менять суммы шаблона.
      if (id === 'testing-sales') assert.equal((await t.admin.put('/finance/main', { currency: 'USDT' })).status, 200);
      const p = await install(t, id);
      assert.deepEqual(p.warnings.filter((w) => w.kind === 'note' || w.kind === 'loss' || w.kind === 'code'), []);
      const [{ id: adminId }] = await t.sql`select id from users where login = 'admin'`;
      const { access } = (await loadUser(t.sql, adminId))!;
      const list = await t.sql<{ id: string; name: string; draft: ProcessDef; published: number | null }[]>`select id, name, draft, published from processes`;
      for (const x of list) {
        assert.ok(x.published, `«${x.name}» не опубликован`);
        assert.deepEqual(checkDef(x.draft, await loadWorld(t.sql, access, x.id)).issues.filter((i) => !later.test(i.text)), [], x.name);
      }
      const again = (await t.admin.post<Plan>('/config/plan', { templateId: id, publish: true })).body;
      assert.deepEqual([again.changes, again.problems], [[], []]);

      if (id === 'testing-sales') {
        const [pay] = await t.sql`select draft from processes where key = 'payment'`;
        assert.equal(pay.draft.steps[1].branches[0].rule.items[0].value, 100_000 * 1e6);
        // Мастер ставит ровно то же, что и начальное наполнение без него.
        const seeded = await testApp();
        try {
          const [x, y] = [await all(t), await all(seeded)];
          (x.parts.money as { currency: string | null }).currency = null;
          assert.deepEqual(x, y);
        } finally {
          await seeded.close();
        }
      }
      if (id === 'solo') {
        const spend = await t.id('processes', 'spend');
        const r = await t.admin.post(`/processes/${spend}/start`, { data: { sp_sum: '1500,50', sp_what: 'Обед' } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        await t.settle();
        const [op] = await t.sql`select o.amount, c.name from operations o join categories c on c.id = o.category_id`;
        assert.deepEqual([op.amount, op.name], [150_050, 'Прочие расходы']);
      }
      if (id === 'agency') {
        // Откат шаблона убирает всё, кроме того, на чём держатся кадры и зарплаты, и прямо об этом говорит.
        const [{ id: last }] = (await t.admin.get('/config/history')).body.items;
        const back = (await t.admin.post<Plan>('/config/plan', { undo: last })).body;
        assert.deepEqual(back.problems, []);
        assert.deepEqual(back.warnings.map((w) => w.text.split(':')[0]).sort(), ['База «Сотрудники»', 'Статья «Зарплата»']);
        assert.equal((await t.admin.post('/config/apply', { undo: last, stamp: back.stamp })).status, 200);
        const left = await all(t);
        assert.deepEqual([Object.keys(left.parts.bases as object), Object.keys(left.parts.roles as object), left.parts.processes], [['staff'], ['admin'], {}]);
      }
      if (id === 'shop') {
        const manager = await t.user({ roles: ['manager'] });
        const orders = await t.id('bases', 'orders');
        const made = await manager.post(`/bases/${orders}/rows`, { data: { so_what: 'Две кружки', so_sum: 900_000 } });
        assert.equal(made.status, 200, JSON.stringify(made.body));
        await t.settle();
        assert.ok(((await manager.get('/tasks')).body as { title: string }[]).length, 'новый заказ не дошёл до менеджера');
        const [{ label }] = await t.sql`select o ->> 'label' as label from rows r join fields f on f.base_id = r.base_id and f.name = 'Статус', jsonb_array_elements(f.config -> 'options') o where r.id = ${made.body.row.id} and o ->> 'id' = r.data ->> f.id`;
        assert.equal(label, 'Новый', 'заказ без статуса попадает на доске в «Новый»');
      }
    } finally {
      await t.close();
    }
  });
}
