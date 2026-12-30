// Рабочий день в шаблоне «Мастерская и прокат»: от пустой системы до выданного велосипеда, чужими руками ничего не поправлено.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Plan } from '@crm/shared/config/doc';
import { ok, testApp, turn, until, type Client } from './bricks-kit.ts';
import { papersIdle } from '../src/modules/papers/queue.ts';

test('день в мастерской: свободный велосипед достаётся одному, чинит тот, кто осматривал, отказ идёт своей веткой', async () => {
  const t = await testApp({ empty: true });
  try {
    const body = { templateId: 'workshop', publish: true };
    const plan = await ok<Plan>(t.admin.post('/config/plan', body));
    assert.deepEqual([plan.problems, plan.warnings.filter((w) => w.kind === 'note')], [[], []]);
    await ok(t.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
    const [desk, first, second] = [await t.user({ roles: ['ws_desk'] }), await t.user({ roles: ['ws_master'] }), await t.user({ roles: ['ws_master'] })];
    const id = async (table: 'bases' | 'processes', key: string) => t.id(table, key);
    const [bikes, clients, repairs] = [await id('bases', 'ws_bikes'), await id('bases', 'ws_clients'), await id('bases', 'ws_repairs')];
    const row = async (base: string, data: object): Promise<string> => (await ok(t.admin.post(`/bases/${base}/rows`, { data }))).row.id;
    const client = await row(clients, { wc_name: 'Анна', wc_phone: '+1 202 555 01 23' });
    const cell = async (rowId: string, field: string) => (await t.sql<{ v: string }[]>`select data ->> ${field} as v from rows where id = ${rowId}`)[0].v;
    const go = async (who: Client, process: string, data: object) => who.post(`/processes/${await id('processes', process)}/start`, { data });
    /** Берёт задачу по словам из названия и сдаёт её. */
    const work = async (who: Client, words: string, data: object = {}) => {
      await t.settle();
      const task = (await ok<{ id: string; title: string }[]>(who.get('/tasks'))).find((x) => x.title.toLowerCase().includes(words));
      assert.ok(task, `нет задачи «${words}»: ${JSON.stringify(await t.sql`select status, result, error from requests order by no`)}`);
      await ok(who.post(`/tasks/${task.id}/take`, {}));
      await ok(who.post(`/tasks/${task.id}/complete`, { data }));
      await t.settle();
    };
    const cash = async () => Number((await t.sql`select coalesce(sum(amount), 0) as n from operations`)[0].n);

    // Прокат. Новый велосипед свободен сам, занятый второй раз не выдать, даже если выбирали одновременно.
    const bike = await row(bikes, { wb_name: 'Городской', wb_price: 1500 });
    assert.equal(await cell(bike, 'wb_status'), 'free');
    const rent = { rn_client: client, rn_bike: bike, rn_days: 2 };
    const both = await Promise.all([go(desk, 'ws_rent', rent), go(desk, 'ws_rent', rent)]);
    await t.settle();
    const taken = await go(desk, 'ws_rent', rent);
    assert.notEqual(taken.status, 200, 'занятый велосипед выдали ещё раз');
    const running = await t.sql`select 1 from requests where status = 'active'`;
    assert.equal(running.length, 1, JSON.stringify(both.map((r) => r.body)));
    assert.equal(await cell(bike, 'wb_status'), 'rent');
    assert.ok((await cell(bike, 'wb_client'))?.includes(client) && (await cell(bike, 'wb_back')), 'видно, у кого велосипед и до какого дня');
    await work(desk, 'выдаёт велосипед', { rn_deposit: '50' });
    await work(desk, 'принимает велосипед', { rn_state: 'good' });
    assert.equal(await cell(bike, 'wb_status'), 'free');
    assert.deepEqual([await cell(bike, 'wb_client'), await cell(bike, 'wb_back')], [null, null], 'вернули: велосипед ни у кого, и срока нет');
    const rented = await cash();
    assert.ok(rented > 0, 'деньги за прокат не записаны');

    // Ремонт. Осматривал второй мастер, и чинить достаётся ему, а не первому.
    const answer = async (yes: boolean) => {
      await t.settle();
      const [{ token }] = await t.sql<{ token: string }[]>`select token from tasks where status = 'open' and token is not null`;
      const r = await t.app.inject({ method: 'POST', url: `/api/x/${token}`, payload: { ok: yes, comment: yes ? '' : 'Дорого', data: {} } });
      assert.equal(r.statusCode, 200, r.body);
      await t.settle();
    };
    await ok(go(desk, 'ws_repair', { rp_client: client, rp_broken: 'Не тормозит' }));
    await work(second, 'осматривает', { rp_price: '40', rp_todo: 'Колодки' });
    const [card] = await t.sql<{ id: string }[]>`select id from rows where base_id = ${repairs}`;
    assert.equal(await cell(card.id, 'wr_status'), 'ask');
    await answer(true);
    assert.equal(await cell(card.id, 'wr_status'), 'work');
    assert.ok(!(await ok<{ title: string }[]>(first.get('/tasks'))).some((x) => x.title.toLowerCase().includes('чинит')), 'чужой ремонт');
    await work(second, 'чинит');
    assert.equal(await cell(card.id, 'wr_status'), 'ready');
    // Счёт печатается в стороне, заявка идёт дальше, когда он готов.
    const invoice = async () => (await t.sql`select 1 from requests where data ->> 'rp_invoice_file' is not null`).length > 0;
    await until(t, 'счёт готов', async () => { await papersIdle(); return invoice(); });
    await turn(t);
    await work(desk, 'отдаёт велосипед');
    assert.equal(await cell(card.id, 'wr_status'), 'out');
    assert.ok((await cash()) > rented, 'деньги за ремонт не записаны');

    // Отказ: статус меняется сам, приёмщик узнаёт, денег нет, чинить никого не просят.
    const before = await cash();
    await ok(go(desk, 'ws_repair', { rp_client: client, rp_broken: 'Скрипит' }));
    await work(first, 'осматривает', { rp_price: '90', rp_todo: 'Каретка' });
    await answer(false);
    const [last] = await t.sql<{ status: string }[]>`select status from requests order by no desc limit 1`;
    const [no] = await t.sql<{ s: string }[]>`select data ->> 'wr_status' as s from rows where base_id = ${repairs} and id <> ${card.id}`;
    assert.deepEqual([last.status, no.s, await cash()], ['failed', 'refused', before]);
    assert.ok((await t.sql`select 1 from notifications where text like '%отказал%'`).length, 'приёмщик не узнал об отказе');
  } finally {
    await t.close();
  }
});
