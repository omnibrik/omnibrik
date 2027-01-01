// Магазин и опт, когда платят не всё, просят добавить товар после подтверждения, возвращают одно и то же дважды и берут в долг несколько заказов подряд.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, Stand, type Data } from './business-kit.ts';
import { due } from './business-deals-kit.ts';
import type { Client } from './helpers.ts';

const stands: Stand[] = [];
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const open = async (id: string): Promise<Stand> => { await clear(); const s = await Stand.of(id, ['manager', 'packer', 'owner']); stands.push(s); return s; };
after(clear);
const titles = async (s: Stand, who: Client): Promise<string[]> => (await s.tasks(who)).map((x) => x.title);
const left = async (s: Stand): Promise<Record<string, number>> => Object.fromEntries((await s.rows('goods')).map((r) => [r.data.gd_name, r.data.gd_left]));
const bills = async (s: Stand): Promise<[number, string][]> => (await s.rows('payments')).map((p) => [p.data.pm_sum, p.data.pm_status]);

test('магазин: остаток не теряется, в подтверждённый заказ не добавить, а одну вещь дважды не вернуть', async () => {
  const s = await open('shop');
  const { manager, packer, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const mug = await s.add('goods', { gd_name: 'Кружка', gd_price: 10_00, gd_left: 10 });
  const order = async (more: Data = {}) => {
    await s.start('order_new', { onw_name: 'Анна', onw_phone: '+77010000001', onw_g1: [mug], onw_n1: 1, onw_way: 'here', onw_deal: 'after', ...more }, manager);
    return (await s.rows('orders')).at(-1)!.id;
  };
  const one = await order({ onw_n1: 2 });
  // Заказ уже собирают: форма такой заказ не примет, и обещанное клиенту не потеряется молча.
  const late = await manager.post(`/bases/${await s.base('order_items')}/rows`, { data: await s.keyed('order_items', { oit_order: [one], oit_goods: [mug], oit_count: 1 }) });
  assert.equal(late.status, 400, JSON.stringify(late.body));
  // А поправить прежнюю позицию можно.
  await s.edit('order_items', (await s.rows('order_items'))[0].id, { oit_name: 'Кружка белая' }, manager);
  await s.done(packer, 'собирает заказ');
  await s.done(manager, 'сообщает клиенту, что заказ можно забрать');
  await due(s, 'orders', one, 'so_check');
  // Из 20 отдали 5: остальное ждут к сроку, и о нём напомнят.
  await s.done(manager, 'узнаёт, получил ли клиент заказ', { ogt_got: 'yes', ogp_paid: 'now', ogp_total: 5_00, ogp_rest: 'wait', ogp_pay: day(1) });
  assert.deepEqual([(await s.rows('orders'))[0].data.so_status, (await s.rows('orders'))[0].data.so_sum, await bills(s), await s.money()], ['done', 20_00, [[5_00, 'paid'], [15_00, 'wait']], [['income', 5_00]]]);
  await s.move('payments', (await s.rows('payments'))[1].id, 'pm_until', day(-2));
  await s.tick();
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'paid' });
  assert.deepEqual(await s.money(), [['income', 5_00], ['income', 15_00]]);

  // Кружка одна, а заявок на возврат две: вторую не приняли, деньги ушли один раз, лишнего на полке нет.
  const two = await order();
  await s.done(packer, 'собирает заказ');
  await s.done(manager, 'сообщает клиенту, что заказ можно забрать');
  await due(s, 'orders', two, 'so_check');
  await s.done(manager, 'узнаёт, получил ли клиент заказ', { ogt_got: 'yes', ogp_paid: 'now' });
  const item = (await s.rows('order_items')).at(-1)!.id;
  const back = () => s.start('order_return', { rt_order: [two], rt_line: [item], rt_count: 1, rt_why: 'size', rt_want: 'money' }, manager);
  await back(); await back();
  assert.match((await s.requests()).at(-1)!.result!, /этот возврат уже оформлен/);
  assert.equal((await titles(s, packer)).filter((x) => /принимает возврат/i.test(x)).length, 1);
  // Клиент ничего не принёс: вернуть эту вещь снова можно.
  await s.done(packer, 'принимает возврат', { rt_state: 'none' });
  assert.deepEqual([(await s.rows('order_items')).at(-1)!.data.oit_back, (await left(s)).Кружка], [0, 7]);
  await back();
  await s.done(packer, 'принимает возврат', { rt_state: 'good' });
  const ask = await s.task(owner, 'решает о возврате денег');
  assert.equal((await owner.post(`/tasks/${ask.id}/decide`, { ok: true, data: { rt_give: 10_00 } })).status, 200);
  await s.rest();
  await s.done(manager, 'возвращает деньги');
  assert.deepEqual([(await left(s)).Кружка, (await s.rows('order_items')).at(-1)!.data.oit_state, (await s.money()).filter(([k]) => k === 'expense')], [8, 'back', [['expense', 10_00]]]);
  assert.deepEqual(await s.broken(), []);
});

test('опт: предел долга видит заказы в сборке, оплату вперёд долгом не считает, часть счёта и «не заплатят»', async () => {
  const s = await open('wholesale');
  const { manager, packer, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const rice = await s.add('goods', { gd_name: 'Рис', gd_price: 8_00, gd_left: 1000 });
  const cafe = await s.add('clients', { cl_name: 'Кафе', cl_phone: '+77010000001', whs_price: 'usual', whs_limit: 1_000_00, whs_days: 7 });
  const order = async (deal: string, n = 100) => { await s.start('trade_order_new', { whn_client: [cafe], whn_g1: [rice], whn_n1: n, whn_deal: deal }, manager); return (await s.rows('trade_orders')).at(-1)!; };
  const state = async () => (await s.rows('trade_orders')).map((r) => r.data.wso_status);
  // Ждём оплату вперёд: товар ещё у нас, это не долг.
  await order('before');
  await order('after');
  assert.deepEqual(await state(), ['pay', 'pack']);
  // Первый заказ в долг ещё собирают, счёта нет, а второй вместе с ним уже больше предела.
  await order('after');
  assert.deepEqual(await state(), ['pay', 'pack', 'ask']);
  assert.match((await s.task(owner, 'решает, отгружать ли в долг: Кафе')).title, /800/);
  await s.decide(owner, 'решает, отгружать ли в долг: Кафе', false);
  await s.done(manager, 'говорит покупателю, что в долг не отгрузим', { wcr_said: 'off' });

  await s.done(packer, 'собирает и отгружает');
  await s.done(manager, 'сообщает покупателю об отгрузке');
  const bill = (await s.rows('payments')).at(-1)!;
  // Заплатили часть: она в доходе, счёт стал меньше, а заказ ждёт остатка.
  await s.start('payment_some', { ps_bill: [bill.id], ps_sum: 300_00, ps_until: day(5) }, manager);
  assert.deepEqual([(await bills(s)).slice(1).sort(), await s.money(), (await state())[1]], [[[300_00, 'paid'], [500_00, 'wait']], [['income', 300_00]], 'sent']);
  await s.move('payments', bill.id, 'pm_until', day(-2));
  await s.tick();
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
  await s.done(owner, 'решает, что с долгом', { pl_plan: 'off' });
  assert.equal((await state())[1], 'done', 'заказ не ждёт денег, которых не будет');

  // Две претензии на одни и те же штуки: вторую не приняли.
  const shipped = (await s.rows('trade_orders'))[1].id;
  const item = (await s.rows('trade_items')).find((x) => x.data.wsi_order[0] === shipped)!.id;
  const claim = (n: number) => s.start('trade_claim', { wcl_order: [shipped], wcl_line: [item], wcl_why: 'less', wcl_count: n, wcl_want: 'more' }, manager);
  await claim(60); await claim(60);
  assert.match((await s.requests()).at(-1)!.result!, /возможно, эта претензия уже есть/);
  await s.done(packer, 'проверяет претензию', { wcl_right: 'no', wcl_note: 'Есть подпись' });
  await s.done(manager, 'объясняет покупателю, что отгрузили верно');
  assert.equal((await s.rows('trade_items')).find((x) => x.id === item)!.data.wsi_back, 0);
  assert.deepEqual(await s.broken(), []);
});
