// Опт: своя цена у каждого покупателя, отсрочка, предел долга, повтор прошлого заказа, отгрузка, претензия и долг. Всё под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, ok, phone, Stand, type Data } from './business-kit.ts';
import { due, figures, screens, wake } from './business-deals-kit.ts';

const stands: Stand[] = [];
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const open = async (): Promise<Stand> => { await clear(); const s = await Stand.of('wholesale', ['manager', 'packer', 'owner']); stands.push(s); return s; };
after(clear);

const left = async (s: Stand): Promise<Record<string, number | undefined>> => Object.fromEntries((await s.rows('goods')).map((r) => [r.data.gd_name, r.data.gd_left]));
const last = async (s: Stand) => (await s.rows('trade_orders')).at(-1)!;
const lines = async (s: Stand, order: string) => (await s.rows('trade_items')).filter((r) => r.data.wsi_order[0] === order).map((r) => [r.data.wsi_name, r.data.wsi_count, r.data.wsi_price, r.data.wsi_state]);
const bills = async (s: Stand) => (await s.rows('payments')).map((p) => [p.data.pm_sum, p.data.pm_status, p.data.pm_until]);
/** У риса три цены, у соли только обычная, у муки нет цены для крупного опта. */
const shelf = async (s: Stand) => ({
  rice: await s.add('goods', { gd_name: 'Рис', gd_price: '10', whg_small: '8', whg_large: '7', gd_left: 100, gd_min: 20, gd_cost: '5' }), salt: await s.add('goods', { gd_name: 'Соль', gd_price: '2', gd_left: 50 }), flour: await s.add('goods', { gd_name: 'Мука', gd_price: '6', whg_small: '5', gd_left: 10 }),
});

test('опт: цена покупателя, отсрочка, долг сверх предела, повтор заказа и напоминание заказать снова', async () => {
  const s = await open();
  const { manager, packer, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const g = await shelf(s);
  const cafe = await s.add('clients', { cl_name: 'Кафе «Угол»', cl_phone: '+77010000001', cl_address: 'Садовая 5', whs_price: 'large', whs_days: 14, whs_limit: '1000', whs_every: 7 });
  await s.start('trade_order_new', { whn_client: [cafe], whn_g1: [g.rice], whn_n1: 10, whn_g2: [g.salt], whn_n2: 5, whn_g3: [g.flour], whn_n3: 2, whn_deal: 'after' }, manager);
  const first = await last(s);
  assert.deepEqual([first.data.wso_what, first.data.wso_sum, first.data.wso_status, first.data.wso_address], ['Рис × 10, Соль × 5, Мука × 2', 90_00, 'pack', 'Садовая 5']);
  assert.deepEqual(await lines(s, first.id), [['Рис', 10, 7_00, 'taken'], ['Соль', 5, 2_00, 'taken'], ['Мука', 2, 5_00, 'taken']]);
  assert.deepEqual([await left(s), await bills(s)], [{ Рис: 90, Соль: 45, Мука: 8 }, []], 'товар отложен, счёта до отгрузки нет');
  // Склад видит, что и куда везти, но не цены и не долги.
  const [seen] = await s.rows('trade_orders', packer);
  const [who] = await s.rows('clients', packer);
  const [ware] = await s.rows('goods', packer);
  assert.deepEqual([seen.data.wso_address, ['wso_sum', 'wso_deal'].filter((k) => k in seen.data), ['cl_phone', 'whs_limit', 'whs_debt'].filter((k) => k in who.data), ['whg_small', 'gd_cost'].filter((k) => k in ware.data)], ['Садовая 5', [], [], []]);
  await s.done(packer, 'собирает и отгружает: Кафе', { wor_track: 'Н-1' });
  assert.deepEqual(await bills(s), [[90_00, 'wait', day(14)]]);
  await s.done(manager, 'сообщает покупателю об отгрузке и сроке оплаты', {});
  assert.deepEqual([(await last(s)).data.wso_status, (await s.rows('clients'))[0].data.whs_next, (await s.rows('clients'))[0].data.cl_last, await s.money()], ['sent', day(7), day(0), []]);

  // Через неделю пора заказать снова: менеджеру пришла задача, а заказ повторяется одной отметкой по сегодняшней цене.
  await due(s, 'clients', cafe, 'whs_next');
  await s.done(manager, 'узнаёт, что привезти: Кафе', { whe_said: 'yes' });
  await s.edit('goods', g.rice, { whg_large: '100' });
  await s.start('trade_order_new', { whn_client: [cafe], whn_again: true, whn_deal: 'after' }, manager);
  const second = await last(s);
  assert.deepEqual([second.data.wso_what, await lines(s, second.id), second.data.wso_status, second.data.wso_sum], ['Рис × 10, Соль × 5, Мука × 2', [['Рис', 10, 100_00, 'taken'], ['Соль', 5, 2_00, 'taken'], ['Мука', 2, 5_00, 'taken']], 'ask', 1020_00]);
  // Вместе с прошлым долгом больше предела. Управляющий против: покупатель платит вперёд.
  await s.decide(owner, 'решает, отгружать ли в долг: Кафе', false);
  await s.done(manager, 'говорит покупателю, что в долг не отгрузим', { wcr_said: 'before' });
  assert.equal((await last(s)).data.wso_status, 'pay');
  await s.task(manager, 'отправляет счёт и просит оплату');
  await s.edit('payments', (await s.rows('payments')).at(-1)!.id, { pm_status: 'paid' }, manager);
  await s.done(packer, 'собирает и отгружает', {});
  await s.done(manager, 'сообщает покупателю об отгрузке', {});
  assert.deepEqual([(await last(s)).data.wso_status, await s.money(), (await bills(s)).length], ['done', [['income', 1020_00]], 2], 'второго счёта за оплаченный заказ нет');
  // Первый счёт оплатили: заказ закрылся сам.
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, manager);
  assert.deepEqual([(await s.rows('trade_orders'))[0].data.wso_status, await s.money(), await s.tasks(manager), await s.broken()], ['done', [['income', 1020_00], ['income', 90_00]], [], []]);

  // Просрочка: спросили, а новый заказ в долг без согласия не идёт.
  await s.start('trade_order_new', { whn_client: [cafe], whn_g1: [g.salt], whn_deal: 'after' }, manager);
  await s.done(packer, 'собирает и отгружает', {});
  await s.done(manager, 'сообщает покупателю об отгрузке', {});
  await due(s, 'payments', (await s.rows('payments')).at(-1)!.id, 'pm_until');
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'promise', pl_day: day(5) });
  assert.deepEqual((await bills(s)).at(-1), [2_00, 'wait', day(5)]);
  await s.move('payments', (await s.rows('payments')).at(-1)!.id, 'pm_until', day(-3));
  await s.tick();
  await s.start('trade_order_new', { whn_client: [cafe], whn_g1: [g.salt], whn_deal: 'after' }, manager);
  await s.decide(owner, 'просроченных платежей: 1', true);
  assert.equal((await last(s)).data.wso_status, 'pack');
  // Передумал: товар на полке, задача склада закрыта.
  await s.edit('trade_orders', (await last(s)).id, { wso_status: 'cancel' }, manager);
  assert.deepEqual([(await left(s)).Соль, await s.tasks(packer), await s.broken()], [39, [], []]);

  await s.done(manager, 'узнаёт, когда придёт оплата: Кафе', { pl_said: 'paid' });
  // За три дня до срока покупателю напоминают об оплате.
  await s.start('trade_order_new', { whn_client: [cafe], whn_g1: [g.rice], whn_n1: 70, whn_deal: 'after' }, manager);
  await s.decide(owner, 'решает, отгружать ли в долг', true);
  await s.done(packer, 'собирает и отгружает', {});
  await s.done(manager, 'сообщает покупателю об отгрузке', {});
  const bill = (await s.rows('payments')).at(-1)!;
  await s.move('payments', bill.id, 'pm_until', day(3));
  await s.tick();
  await s.done(manager, 'напоминает об оплате', { pn_note: 'Заплатит завтра' });
  // Рис кончается: управляющему пришёл список, закупку он согласовал, а склад принял товар.
  await s.clock();
  assert.ok((await s.notices(owner)).some((x) => x.startsWith('Пора заказать товаров: 1')), JSON.stringify([await left(s), await s.notices(owner)]));
  const before = (await left(s)).Рис!;
  await s.start('purchase', { pu_what: 'Рис', pu_sum: 500_00, pu_who: 'Мельница' }, packer);
  await s.decide(owner, 'согласует закупку', true);
  await s.done(packer, 'оплачивает и принимает товар', {});
  await s.start('stock_arrival', { in_goods: [g.rice], in_count: 100 }, packer);
  assert.deepEqual([(await left(s)).Рис, (await s.money()).at(-1), await s.tasks(manager), await s.broken()], [before + 100, ['expense', 500_00], [], []]);
});

test('опт: новый покупатель, длинный заказ, оплата вперёд, претензии и что видит каждый', async () => {
  const s = await open();
  const { manager, packer, owner } = s.as;
  const tel = phone();
  const g = await shelf(s);
  // Нового покупателя заводит сама форма, цена у него оптовая. Товаров больше пяти: остальные вписывают руками, цена берётся из прайса.
  await s.start('trade_order_new', { whn_name: 'Пекарня', whn_phone: '+77010000002', whn_g1: [g.flour], whn_n1: 4, whn_more: true, whn_address: 'Лесная 1' }, manager);
  const order = await last(s);
  await s.add('trade_items', { wsi_order: [order.id], wsi_goods: [g.rice], wsi_count: 3 }, manager);
  await s.done(manager, 'дополняет заказ и подтверждает условия: Пекарня', { wor_name: 'Мука × 4, Рис × 3', wor_deal: 'after', wor_term: 10 });
  assert.deepEqual([await lines(s, order.id), (await last(s)).data.wso_sum, (await s.rows('clients'))[0].data.whs_price], [[['Мука', 4, 5_00, 'taken'], ['Рис', 3, 8_00, 'taken']], 44_00, 'small']);
  await s.done(packer, 'собирает и отгружает', { wor_track: 'Н-7' });
  assert.ok(tel.sent.at(-1)!.text.includes('Н-7') && tel.sent.at(-1)!.text.includes('Мука × 4'), JSON.stringify(tel.sent));
  assert.deepEqual([await s.tasks(manager), await bills(s)], [[], [[44_00, 'wait', day(10)]]], 'сообщение ушло, звонить не нужно');

  const [flour, rice] = await s.rows('trade_items');
  const complain = (more: Data) => s.start('trade_claim', { wcl_order: [order.id], wcl_line: [flour.id], wcl_why: 'less', wcl_count: 1, wcl_want: 'less', ...more }, manager);
  await complain({ wcl_count: 9 });
  assert.equal((await s.requests()).at(-1)!.result, 'Больше, чем отгрузили. Проверьте количество');
  // Отгрузили верно: ничего не меняется.
  await complain({});
  await s.done(packer, 'проверяет претензию: Мука', { wcl_right: 'no', wcl_note: 'Есть подпись' });
  await s.done(manager, 'объясняет покупателю, что отгрузили верно', {});
  // Недовезли одну пачку, она осталась на складе. Счёт меньше на её цену только с согласия.
  await complain({});
  await s.done(packer, 'проверяет претензию: Мука', { wcl_right: 'yes', wcl_back: 1 });
  const { id } = await s.task(owner, 'решает, насколько уменьшить счёт');
  await ok(owner.post(`/tasks/${id}/decide`, { ok: true, data: { wcl_minus: 5_00 } }));
  await s.rest();
  assert.deepEqual([await bills(s), (await left(s)).Мука, (await s.rows('trade_items'))[0].data.wsi_back], [[[39_00, 'wait', day(10)]], 7, 1]);
  // Брак меняют: на полку он не вернулся, а новый уехал.
  await complain({ wcl_line: [rice.id], wcl_why: 'bad', wcl_want: 'more' });
  await s.done(packer, 'проверяет претензию: Рис', { wcl_right: 'yes' });
  await s.done(packer, 'довозит товар: Рис', {});
  assert.deepEqual([(await left(s)).Рис, await s.tasks(packer), await s.tasks(manager)], [96, [], []]);
  // Оплатили, а потом нашли ещё одну недостачу: деньги возвращают, и это один расход.
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, manager);
  await complain({ wcl_count: 1 });
  await s.done(packer, 'проверяет претензию: Мука', { wcl_right: 'yes', wcl_back: 0 });
  const next = await s.task(owner, 'решает, насколько уменьшить счёт');
  await ok(owner.post(`/tasks/${next.id}/decide`, { ok: true, data: { wcl_minus: 5_00 } }));
  await s.rest();
  await s.done(manager, 'возвращает деньги покупателю', {});
  assert.deepEqual([await s.money(), (await last(s)).data.wso_status], [[['income', 39_00], ['expense', 5_00]], 'done']);

  // Вперёд: просят сообщением, срок вышел, заказ отменяют, а товар снова на полке.
  const buyer = (await s.rows('clients'))[0].id;
  await s.start('trade_order_new', { whn_client: [buyer], whn_g1: [g.salt], whn_n1: 50, whn_deal: 'before' }, manager);
  assert.deepEqual([(await left(s)).Соль, (await last(s)).data.wso_status], [0, 'pay']);
  await wake(s); await wake(s);
  assert.deepEqual([(await s.tasks(manager)).length, (await s.rows('payments')).at(-1)!.data.pm_until], [1, undefined], 'без срока счёт не попадёт и в общую просрочку: дважды не спросят');
  await s.done(manager, 'решает, что с заказом без оплаты', { wop_said: 'off' });
  assert.deepEqual([(await left(s)).Соль, (await last(s)).data.wso_status, (await bills(s)).at(-1)![1], await s.tasks(manager)], [50, 'cancel', 'cancel', []]);
  // Повторять нечего: у нового покупателя заказов не было.
  const fresh = await s.add('clients', { cl_name: 'Столовая', cl_phone: '+77010000003' });
  await s.start('trade_order_new', { whn_client: [fresh], whn_again: true, whn_deal: 'after' }, manager);
  assert.match((await s.requests()).at(-1)!.result!, /^У этого покупателя ещё не было заказов/);

  assert.deepEqual([Object.keys(await screens(s, manager)), Object.keys(await screens(s, packer))], [['Оптовые заказы'], ['Отгрузки']]);
  assert.ok((await screens(s, owner))['Опт в цифрах']);
  const numbers = await figures(owner);
  assert.ok(numbers['Кто сколько покупает оптом'].rows.length && numbers['Претензии по отгрузкам'].rows.length && numbers['Продажи по товарам'].rows.length);
  // Предел долга меняет только управляющий.
  assert.notEqual((await manager.patch(`/rows/${fresh}`, { version: 1, data: await s.keyed('clients', { whs_limit: '999999' }) })).status, 200);
  tel.off();
  assert.deepEqual(await s.broken(), []);
});

test('опт рядом с магазином: клиенты, товары и склад одни, заказы разные, а остаток общий', async () => {
  const s = await open();
  await s.install({ templateId: 'shop' });
  assert.deepEqual(await s.issues(), []);
  const { manager, packer } = s.as;
  const g = await shelf(s);
  const cafe = await s.add('clients', { cl_name: 'Кафе', cl_phone: '+77010000001', whs_price: 'usual' });
  await s.start('trade_order_new', { whn_client: [cafe], whn_g1: [g.rice], whn_n1: 90, whn_deal: 'after' }, manager);
  await s.start('order_new', { onw_client: [cafe], onw_g1: [g.rice], onw_n1: 20, onw_way: 'here', onw_deal: 'after' }, manager);
  assert.deepEqual([(await left(s)).Рис, (await last(s)).data.wso_sum, (await s.rows('order_items'))[0].data.oit_state], [10, 900_00, 'none']);
  assert.deepEqual([(await s.tasks(packer)).length, (await s.rows('clients')).length, await s.broken()], [1, 1, []]);
});
