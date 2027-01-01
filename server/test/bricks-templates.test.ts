// Готовые примеры целиком: склад, подписки и рассылка ставятся на пустую систему и делают своё дело.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import type { Plan } from '@crm/shared/config/doc';
import { finished, ok, start, testApp, turn, until, view, type TestApp } from './bricks-kit.ts';
import { ChannelError, registerChannel } from '../src/core/channels.ts';
import { dateTick } from '../src/modules/engine/dates.ts';
import { network } from '../src/modules/engine/http.ts';

async function install(templateId: string): Promise<TestApp> {
  const t = await testApp({ empty: true });
  const body = { templateId, publish: true };
  const plan = await ok<Plan>(t.admin.post('/config/plan', body));
  await ok(t.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
  await turn(t);
  return t;
}
const add = async (t: TestApp, base: string, data: Record<string, unknown>): Promise<string> => (await ok(t.admin.post(`/bases/${await t.id('bases', base)}/rows`, { data }))).row.id;
const read = async (t: TestApp, rowId: string, ...keys: string[]) => {
  const [r] = await t.sql<{ data: Record<string, unknown> }[]>`select data from rows where id = ${rowId}`;
  return keys.map((k) => r.data[k]);
};
const mails: { address: string; text: string }[] = [];
registerChannel({
  id: 'probe', name: 'Проверочный канал', icon: 'mail', address: 'email', first: true, limits: { text: 5000, files: 0, fileSize: 0 },
  send: async (m: { address: string; text: string }) => {
    if (m.address.startsWith('bad')) throw new ChannelError('ящик не существует', { fatal: true });
    mails.push({ address: m.address, text: m.text });
  },
} as never);

test('склад: приход прибавляет, продажа отнимает, лишнего не продать, адрес нужен только для доставки', async () => {
  const t = await install('stock');
  try {
    const lamp = await add(t, 'goods', { gd_name: 'Лампа', gd_price: '1500', gd_min: 5 });
    const [arrival, sale, check] = [await t.id('processes', 'stock_arrival'), await t.id('processes', 'stock_sale'), await t.id('processes', 'stock_check')];
    await start(t.admin, arrival, { data: { in_goods: [lamp], in_count: 10 } });
    const none = await t.admin.post(`/processes/${sale}/start`, { data: { sa_goods: [lamp], sa_count: 1, sa_way: 'ship' } });
    assert.deepEqual([none.status, Object.keys(none.body.error.fields)], [400, ['sa_address']]);
    const ids = await Promise.all([4, 4, 4].map((n) => start(t.admin, sale, { data: { sa_goods: [lamp], sa_count: n, sa_way: 'here', sa_address: 'не нужен' } })));
    const got = await Promise.all(ids.map((id) => view(t, id)));
    assert.deepEqual(got.map((r) => r.status).sort(), ['done', 'done', 'failed']);
    assert.ok(got.every((r) => !r.data.sa_address), 'адрес скрытого поля не сохранился');
    assert.deepEqual(await read(t, lamp, 'gd_left', 'gd_need'), [2, 3]);
    assert.deepEqual((await t.sql`select amount from operations order by id`).map((o) => o.amount), [600_000, 600_000]);
    const wrong = await start(t.admin, arrival, { data: { in_goods: [lamp], in_count: -5 } });
    assert.equal((await view(t, wrong)).result, 'Количество должно быть больше нуля');
    // Расписание по утрам запускает сервер, а проверить можно и кнопкой.
    const morning = await view(t, await start(t.admin, check));
    assert.equal(morning.data.ck_count, 1);
  } finally {
    await t.close();
  }
});

test('подписка: за 3 дня счёт, ответ кассы, перепроверка, дата сдвинулась на месяц; без оплаты статус меняется', async () => {
  const t = await install('subscriptions');
  const bills: { amount: number; callback: string }[] = [];
  const pay = http.createServer((req, res) => {
    let text = '';
    req.on('data', (d) => (text += d));
    req.on('end', () => {
      const no = Number(req.url!.split('/')[2] ?? bills.length + 1);
      if (req.method === 'POST') bills.push(JSON.parse(text));
      res.setHeader('content-type', 'application/json').end(JSON.stringify({ id: String(no), link: `https://pay.test/${no}`, status: 'paid', amount: bills[no - 1].amount }));
    });
  });
  const real = { ...network };
  try {
    await new Promise<void>((done) => pay.listen(0, '127.0.0.1', done));
    Object.assign(network, { isInternal: () => false, resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
    // Так же поступит владелец: впишет в шаги адрес своей кассы и опубликует.
    const id = await t.id('processes', 'renewal');
    const item = await ok(t.admin.get(`/processes/${id}`));
    const def = JSON.parse(JSON.stringify(item.def).replaceAll('https://pay.example.com', `http://pay.test:${(pay.address() as AddressInfo).port}`));
    const { rev } = await ok(t.admin.put(`/processes/${id}/draft`, { rev: item.rev, def }));
    await ok(t.admin.post(`/processes/${id}/publish`, { rev }));
    await turn(t);

    const day = (n: number) => addDays(ourToday(), n);
    const people = [await add(t, 'subscribers', { su_name: 'Анна', su_email: 'anna@mail.test', su_price: '1000', su_until: day(3), su_status: 'active' }), await add(t, 'subscribers', { su_name: 'Борис', su_email: 'boris@mail.test', su_price: '2000', su_until: day(3), su_status: 'active' })];
    await add(t, 'subscribers', { su_name: 'Ушёл', su_email: 'left@mail.test', su_price: '2000', su_until: day(3), su_status: 'off' });
    await t.sql`update date_checks set until = now() - interval '2 days'`;
    await dateTick(t.sql, new Date(Date.now() + 86_400_000));
    await until(t, 'счета выставлены', async () => bills.length === 2 && mails.filter((m) => /pay\.test/.test(m.text)).length === 2);
    const requests = await t.sql<{ id: string; title: string }[]>`select id, title from requests order by title`;
    assert.deepEqual(requests.map((r) => r.title), ['Продление: Анна', 'Продление: Борис']);

    const url = new URL(bills.find((b) => b.amount === 1000)!.callback).pathname;
    const answer = () => t.app.inject({ method: 'POST', url, payload: { status: 'paid' } });
    assert.deepEqual([(await answer()).statusCode, (await answer()).statusCode], [200, 200]);
    await finished(t, requests[0].id);
    const next = new Date(`${day(3)}T00:00:00Z`);
    const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 2, 0)).getUTCDate();
    const expected = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, Math.min(next.getUTCDate(), last))).toISOString().slice(0, 10);
    assert.deepEqual([(await view(t, requests[0].id)).result, await read(t, people[0], 'su_until', 'su_paid')], ['Подписка продлена', [expected, 1]]);
    assert.deepEqual((await t.sql`select amount from operations`).map((o) => o.amount), [100_000]);

    await t.sql`update timers set fire_at = now() where request_id = ${requests[1].id} and kind = 'answer' and done_at is null`;
    await finished(t, requests[1].id);
    assert.deepEqual([(await view(t, requests[1].id)).result, await read(t, people[1], 'su_status', 'su_until')], ['Не продлена', ['late', day(3)]]);
  } finally {
    Object.assign(network, real);
    pay.close();
    await t.close();
  }
});

test('рассылка: только согласившимся и по теме, после отправки отчёт, кому дошло', async () => {
  const t = await install('newsletter');
  try {
    mails.length = 0;
    const [news, sales] = ['news', 'sales'];
    for (const [rd_name, rd_email, rd_agree, rd_topics] of [['Анна', 'anna@mail.test', true, [news]], ['Борис', 'bad@mail.test', true, [news, sales]], ['Вера', 'vera@mail.test', true, [sales]], ['Глеб', 'gleb@mail.test', false, [news]], ['Дина', 'dina@mail.test', true, [news]]] as const) await add(t, 'readers', { rd_name, rd_email, rd_agree, rd_topics });
    const [hidden] = await t.sql<{ data: Record<string, unknown> }[]>`select data from rows where data ->> 'rd_name' = 'Глеб'`;
    assert.equal(hidden.data.rd_topics, undefined, 'темы без согласия не сохраняются');

    const id = await start(t.admin, await t.id('processes', 'newsletter'), { data: { nl_name: 'Весна', nl_topic: news, nl_text: 'Мы открылись' } });
    const [task] = await ok(t.admin.get('/tasks?tab=approvals'));
    assert.match(task.title, /получателей: 3/);
    await ok(t.admin.post(`/tasks/${task.id}/decide`, { data: {}, ok: true }));
    await finished(t, id);
    assert.deepEqual(mails.map((m) => m.address).sort(), ['anna@mail.test', 'dina@mail.test']);
    assert.match(mails[0].text, /^(Анна|Дина), здравствуйте!\n\nМы открылись$/);
    const done = await view(t, id);
    assert.deepEqual([done.loops[0].done, done.loops[0].failed, done.loops[0].errors.map((e) => e.title)], [2, 1, ['Борис']]);
    const [report] = await t.sql<{ id: string }[]>`select id from rows where base_id = ${await t.id('bases', 'mailings')}`;
    assert.deepEqual(await read(t, report.id, 'ml_total', 'ml_done', 'ml_failed', 'ml_share'), [3, 2, 1, 66.7]);
  } finally {
    await t.close();
  }
});
