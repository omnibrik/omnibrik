// Магазин и склад: настоящие заказы под людьми нужных ролей, от сайта до денег и возврата. Остаток один на оба шаблона.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, test } from 'node:test';
import { phone, Stand, day, ok, type Data } from './business-kit.ts';
import { due, figures, screens, wake } from './business-deals-kit.ts';

const stands: Stand[] = [];
/** Прошлая система закрывается, как только началась следующая: соединения с базой нужны и другим тестам. */
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const keep = async (s: Promise<Stand>): Promise<Stand> => { await clear(); const x = await s; stands.push(x); return x; };
after(clear);

const shop = () => keep(Stand.of('shop', ['manager', 'packer', 'owner']));
const left = async (s: Stand): Promise<Record<string, number | undefined>> => Object.fromEntries((await s.rows('goods')).map((r) => [r.data.gd_name, r.data.gd_left]));
const state = async (s: Stand): Promise<string[]> => (await s.rows('orders')).map((r) => r.data.so_status);
const lines = async (s: Stand) => (await s.rows('order_items')).map((r) => [r.data.oit_name, r.data.oit_count, r.data.oit_price, r.data.oit_state]);
/** Товары на полке: кружек десять, чая две пачки, торт пекут на заказ и остатка у него нет. */
const shelf = async (s: Stand): Promise<Record<string, string>> => ({
  mug: await s.add('goods', { gd_name: 'Кружка', gd_price: '10', gd_left: 10, gd_min: 3 }), tea: await s.add('goods', { gd_name: 'Чай', gd_price: '5', gd_left: 2 }), cake: await s.add('goods', { gd_name: 'Торт', gd_price: '100', gd_status: 'order' }),
  old: await s.add('goods', { gd_name: 'Старое', gd_price: '1', gd_left: 5, gd_status: 'off' }),
});
const NEW = { onw_name: 'Анна', onw_phone: '+77010000001', onw_way: 'ship', onw_address: 'Садовая 5', onw_from: 'social' };

test('заказ с сайта: клиент выбирает товары, товар откладывается, оплату ждут, доход один', async () => {
  const s = await shop();
  const { manager, packer, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const g = await shelf(s);
  const form = { olk_name: 'Анна', olk_phone: '+77010000001', olk_g1: [g.mug], olk_n1: 3, olk_g2: [g.tea], olk_way: 'ship', olk_address: 'Садовая 5', olk_agree: true };
  // Снятый с продажи товар по ссылке не купить, а отрицательное количество превращается в одну штуку.
  assert.notEqual((await s.link('order_link', { ...form, olk_g1: [g.old] })).status, 200);
  const sent = await s.link('order_link', form);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const [first] = await s.rows('orders');
  assert.deepEqual([first.data.so_what, first.data.so_sum, first.data.so_status, first.data.so_from], ['Кружка × 3, Чай × 1', 35_00, 'new', 'site']);
  assert.deepEqual([(await s.rows('clients')).map((c) => [c.data.cl_name, c.data.cl_address, c.data.cl_from, c.data.cl_agree]), first.data.so_client?.length], [[['Анна', 'Садовая 5', 'site', true]], 1]);
  assert.deepEqual(await left(s), { Кружка: 10, Чай: 2, Торт: undefined, Старое: 5 }, 'пока не подтвердили, товар на полке');

  await s.done(manager, 'подтверждает заказ с клиентом: Кружка × 3', { or_said: 'none' });
  assert.deepEqual(await s.tasks(manager), []);
  await wake(s);
  await s.done(manager, 'подтверждает заказ', { or_said: 'talk', or_deal: 'before', or_hold: day(1), or_way: 'ship', or_address: 'Садовая 5', or_ship: 2_00 });
  assert.deepEqual([await state(s), await left(s), (await s.rows('orders'))[0].data.so_sum], [['pay'], { Кружка: 7, Чай: 1, Торт: undefined, Старое: 5 }, 37_00]);
  assert.deepEqual(await s.tasks(packer), [], 'без оплаты не собирают');
  const [bill] = await s.rows('payments');
  assert.deepEqual([bill.data.pm_what, bill.data.pm_sum, bill.data.pm_status, bill.data.pm_until], ['Заказ: Кружка × 3, Чай × 1', 37_00, 'wait', day(1)]);
  // Писать некуда: менеджер просит сам. Деньги пришли раньше, и его задача закрылась.
  await s.task(manager, 'просит оплату');
  await s.edit('payments', bill.id, { pm_status: 'paid' }, manager);
  assert.deepEqual([await s.tasks(manager), await s.money(), await state(s)], [[], [['income', 37_00]], ['pack']]);
  // Склад видит, что и куда, но не сумму и не телефон.
  const seen = (await s.rows('orders', packer))[0].data;
  assert.deepEqual([seen.so_address, 'so_sum' in seen, 'so_paid' in seen], ['Садовая 5', false, false]);
  const who = (await s.rows('clients', packer))[0].data;
  assert.deepEqual(['cl_phone', 'cl_address', 'shc_sum'].filter((k) => k in who), []);
  await s.done(packer, 'собирает заказ: Кружка × 3', { or_track: 'RR123' });
  await s.done(manager, 'сообщает клиенту, что заказ отправлен', {});
  const [order] = await s.rows('orders');
  assert.deepEqual([order.data.so_status, order.data.so_track, order.data.so_check], ['sent', 'RR123', day(3)]);
  assert.deepEqual(await s.tasks(manager), []);
  await due(s, 'orders', order.id, 'so_check');
  await s.done(manager, 'узнаёт, получил ли клиент заказ', { ogt_got: 'wait', ogt_day: day(1) });
  await due(s, 'orders', order.id, 'so_check');
  await s.done(manager, 'узнаёт, получил ли клиент заказ', { ogt_got: 'yes' });
  assert.deepEqual([await state(s), await s.money(), (await s.rows('clients'))[0].data.cl_last], [['done'], [['income', 37_00]], day(0)]);
  assert.deepEqual((await s.rows('stock_moves')).map((m) => [m.data.mv_what, m.data.mv_kind, m.data.mv_count, m.data.mv_sum]).sort(), [['Заказ: Кружка', 'out', 3, 30_00], ['Заказ: Чай', 'out', 1, 5_00]]);
  assert.deepEqual([await s.broken(), await s.tasks(manager), await s.tasks(packer), await s.tasks(owner)], [[], [], [], []]);

  // Постоянный клиент вторым не становится. Отрицательное количество и пустая корзина с описанием.
  assert.equal((await s.link('order_link', { ...form, olk_g2: undefined, olk_n1: -5 })).status, 200);
  assert.equal((await s.link('order_link', { olk_name: 'Анна', olk_phone: '+77010000001', olk_way: 'here', olk_wish: 'Набор на десять человек' })).status, 200);
  assert.deepEqual(await s.broken(), []);
  const all = await s.rows('orders');
  assert.deepEqual([(await s.rows('clients')).length, all.slice(1).map((o) => [o.data.so_what, o.data.so_sum])], [1, [['Кружка × 1', 10_00], ['По описанию клиента', 0]]]);
});

test('заказ по телефону: новый клиент, самовывоз, оплата при получении; товара не хватило', async () => {
  const s = await shop();
  const { manager, packer, owner } = s.as;
  const g = await shelf(s);
  const [client] = [await s.add('clients', { cl_name: 'Борис', cl_phone: '+77010000002' }, manager)];
  // Договорились сразу: подтверждать второй раз не просят.
  await s.start('order_new', { onw_client: [client], onw_g1: [g.mug], onw_n1: 2, onw_g2: [g.cake], onw_way: 'here', onw_deal: 'after', onw_from: 'phone', onw_until: day(2) }, manager);
  assert.deepEqual([await state(s), (await s.rows('orders'))[0].data.so_sum, await left(s)], [['pack'], 120_00, { Кружка: 8, Чай: 2, Торт: undefined, Старое: 5 }]);
  assert.deepEqual(await lines(s), [['Кружка', 2, 10_00, 'taken'], ['Торт', 1, 100_00, 'taken']]);
  await s.done(packer, 'собирает заказ: Кружка × 2, Торт × 1');
  assert.deepEqual(await state(s), ['ready']);
  await s.done(manager, 'сообщает клиенту, что заказ можно забрать', {});
  await s.tick();
  await s.done(manager, 'узнаёт, получил ли клиент заказ', { ogt_got: 'yes', ogp_paid: 'now' });
  assert.deepEqual([await state(s), await s.money(), (await s.rows('payments')).map((p) => p.data.pm_status)], [['done'], [['income', 120_00]], ['paid']]);
  assert.deepEqual([(await s.rows('clients'))[0].data.shc_count, Number((await s.rows('clients'))[0].data.shc_sum), 'gd_cost' in (await s.rows('goods', manager))[0].data], [1, 120_00, false]);

  // Не хватило чая: сначала ждут поставку, потом отправляют без него.
  await s.start('order_new', { ...NEW, onw_g1: [g.tea], onw_n1: 5, onw_g2: [g.mug], onw_n2: 1, onw_deal: 'paid' }, manager);
  assert.deepEqual([(await state(s))[1], (await lines(s)).slice(2).map((l) => l[3]), (await left(s)).Чай], ['new', ['none', 'taken'], 2]);
  await s.done(manager, 'не хватает товара «Чай», всего позиций: 1', { ort_said: 'wait', ort_day: day(1) });
  await s.start('stock_arrival', { in_goods: [g.tea], in_count: 1 }, packer);
  await wake(s);
  await s.done(manager, 'не хватает товара «Чай»', { ort_said: 'cut', ort_left: 'Кружка × 1' });
  const [, second] = await s.rows('orders');
  assert.deepEqual([second.data.so_what, second.data.so_sum, second.data.so_status, (await left(s)).Чай, await s.money()], ['Кружка × 1', 10_00, 'pack', 3, [['income', 120_00], ['income', 10_00]]]);
  assert.equal((await s.rows('clients')).length, 2);

  // Клиент передумал: статус поменяли на доске, задача склада закрылась, кружка на полке, деньги вернули.
  await s.edit('orders', second.id, { so_status: 'cancel', so_why: 'mind' }, manager);
  assert.deepEqual([await s.tasks(packer), await left(s)], [[], { Кружка: 8, Чай: 3, Торт: undefined, Старое: 5 }]);
  await s.done(manager, 'решает, вернуть ли деньги за отменённый заказ', { orf_sum: 10_00 });
  assert.deepEqual((await s.money()).at(-1), ['expense', 10_00]);

  // Больше пяти товаров: остальные вписывают руками, цена и название берутся у товара.
  await s.start('order_new', { ...NEW, onw_g1: [g.mug], onw_more: true }, manager);
  const third = (await s.rows('orders'))[2];
  await s.add('order_items', { oit_order: [third.id], oit_goods: [g.tea], oit_count: 2 }, manager);
  await s.done(manager, 'подтверждает заказ', { or_said: 'talk', or_deal: 'after', or_way: 'here' });
  assert.deepEqual([(await lines(s)).at(-1), (await s.rows('orders'))[2].data.so_sum, (await left(s)).Чай], [['Чай', 2, 5_00, 'taken'], 20_00, 1]);
  // Отказ до сборки: товар снова на полке, ждать нечего.
  await s.edit('orders', third.id, { so_status: 'cancel' }, manager);
  assert.deepEqual([await left(s), await s.tasks(manager), await s.tasks(packer), await s.broken()], [{ Кружка: 8, Чай: 3, Торт: undefined, Старое: 5 }, [], [], []]);

  // Заказ без товаров из базы: сумму вписывает менеджер. Не дождались оплаты: заказ отменён.
  await s.start('order_new', { ...NEW, onw_what: 'Гравировка', onw_way: 'here', onw_deal: 'before' }, manager);
  await s.done(manager, 'сколько стоит заказ: Гравировка', { ort_total: 7_00 });
  await s.done(manager, 'просит оплату', {});
  await wake(s); await wake(s);
  await s.done(manager, 'что с заказом без оплаты', { orp_said: 'more', orp_day: day(3) });
  assert.equal((await s.rows('payments')).at(-1)!.data.pm_until, day(3));
  await s.done(manager, 'просит оплату', {});
  await wake(s); await wake(s);
  await s.done(manager, 'что с заказом без оплаты', { orp_said: 'off' });
  assert.deepEqual([(await state(s)).at(-1), (await s.rows('payments')).at(-1)!.data.pm_status, await s.tasks(manager), await s.tasks(owner)], ['cancel', 'cancel', [], []]);
  // Отказ при подтверждении.
  await s.link('order_link', { olk_name: 'Вера', olk_phone: '+77010000009', olk_g1: [g.mug], olk_way: 'here' });
  await s.done(manager, 'подтверждает заказ', { or_said: 'no', or_why: 'price' });
  assert.deepEqual([(await state(s)).at(-1), (await s.rows('orders')).at(-1)!.data.so_why, (await left(s)).Кружка], ['cancel', 'price', 8]);
  assert.deepEqual(await s.broken(), []);
});

test('возврат: деньги с согласия, часть товара, обмен и посылка, которую не забрали', async () => {
  const s = await shop();
  const { manager, packer, owner } = s.as;
  const tel = phone();
  const g = await shelf(s);
  const deliver = async (more: Data): Promise<string> => {
    await s.start('order_new', { ...NEW, onw_deal: 'paid', ...more }, manager);
    await s.done(packer, 'собирает заказ', { or_track: 'RR1' });
    return (await s.rows('orders')).at(-1)!.id;
  };
  const got = async (id: string, data: Data) => { await due(s, 'orders', id, 'so_check'); await s.done(manager, 'узнаёт, получил ли клиент заказ', data); };
  const first = await deliver({ onw_g1: [g.mug], onw_n1: 3 });
  assert.ok(tel.sent.some((m) => m.to === '77010000001' && /Номер отправления: RR1/.test(m.text)), JSON.stringify(tel.sent));
  await got(first, { ogt_got: 'yes' });
  const [mug] = await s.rows('order_items');
  const back = (more: Data = {}) => s.start('order_return', { rt_order: [first], rt_line: [mug.id], rt_count: 1, rt_why: 'size', rt_want: 'money', ...more }, manager);
  await back({ rt_count: 9 });
  assert.match((await s.requests()).at(-1)!.result!, /^Вернуть можно не больше, чем купили/);
  // Управляющий не согласен: денег и остатка это не меняет.
  await back();
  await s.done(packer, 'принимает возврат: Кружка', { rt_state: 'good' });
  await s.decide(owner, 'решает о возврате денег', false);
  await s.done(manager, 'объясняет клиенту, почему отказали', {});
  assert.deepEqual([(await left(s)).Кружка, await s.money()], [7, [['income', 30_00]]]);
  // Согласен: одна кружка снова на полке, расход один, клиент знает.
  await back();
  await s.done(packer, 'принимает возврат: Кружка', { rt_state: 'good' });
  const { id: ask } = await s.task(owner, 'решает о возврате денег');
  await ok(owner.post(`/tasks/${ask}/decide`, { ok: true, data: { rt_give: 10_00 } }));
  await s.rest();
  await s.done(manager, 'возвращает деньги', {});
  assert.deepEqual([(await left(s)).Кружка, await s.money(), (await s.rows('order_items'))[0].data.oit_back], [8, [['income', 30_00], ['expense', 10_00]], 1]);
  assert.ok(tel.sent.at(-1)!.text.startsWith('Здравствуйте! Мы вернули вам'));
  // Брак меняют на такой же: на полку он не возвращается, а новый уходит с неё. Вернули всё, что купили: больше вернуть нечего.
  await back({ rt_count: 2, rt_why: 'bad', rt_want: 'swap' });
  await s.done(packer, 'принимает возврат: Кружка', { rt_state: 'bad' });
  await s.done(packer, 'отправляет замену', { rt_track: 'RR9' });
  const [line] = await s.rows('order_items');
  assert.deepEqual([(await left(s)).Кружка, line.data.oit_back, line.data.oit_state, await s.money()], [6, 3, 'back', [['income', 30_00], ['expense', 10_00]]]);
  // Клиент ничего не принёс.
  const second = await deliver({ onw_g1: [g.tea], onw_n1: 2 });
  await got(second, { ogt_got: 'back' });
  await s.done(packer, 'принимает посылку обратно', { ogt_state: 'good' });
  assert.deepEqual([(await left(s)).Чай, (await state(s)).at(-1), (await s.rows('orders')).at(-1)!.data.so_why], [2, 'cancel', 'left']);
  await s.done(manager, 'решает, вернуть ли деньги', {});
  const third = await deliver({ onw_g1: [g.tea], onw_n1: 1, onw_deal: 'after' });
  await got(third, { ogt_got: 'back' });
  await s.done(packer, 'принимает посылку обратно', { ogt_state: 'bad' });
  assert.deepEqual([(await left(s)).Чай, await s.tasks(manager), await s.broken()], [1, [], []], 'испорченное на полку не вернулось');
  // Экраны и отчёты открываются каждому, кому они обещаны.
  assert.deepEqual([Object.keys(await screens(s, manager)), Object.keys(await screens(s, packer))], [['Работа с заказами'], ['Сборка заказов']]);
  assert.ok((await screens(s, owner))['Магазин в цифрах']);
  const numbers = await figures(owner);
  assert.ok(numbers['Что и почему возвращают'].rows.length && numbers['Продажи по товарам'].rows.length, JSON.stringify(numbers).slice(0, 500));
  // Покупателя зовут снова через два месяца.
  const [anna] = await s.rows('clients');
  await s.edit('clients', anna.id, { cl_agree: true });
  await s.move('clients', anna.id, 'cl_last', day(-61));
  await s.tick();
  assert.ok(tel.sent.at(-1)!.text.startsWith('Здравствуйте! Давно вас не было'), tel.sent.at(-1)!.text);
  tel.off();
  assert.deepEqual(await s.broken(), []);
});

test('магазин и «Склад» рядом: товары и история движения одни, списание с причиной, продажа за прилавком', async () => {
  const s = await shop();
  await s.install({ templateId: 'stock' });
  await s.person('seller');
  // За запасом в магазине уже следит управляющий: второй такой роли установка не заводит.
  assert.deepEqual((await s.t.sql`select key from roles where key <> 'admin' order by key`).map((r) => r.key), ['manager', 'owner', 'packer', 'seller']);
  const { manager, seller, packer: keeper } = s.as;
  assert.deepEqual(await s.issues(), []);
  assert.deepEqual((await s.t.sql`select key from config_keys where scope = 'bases' and key in ('goods', 'stock_moves', 'stock_goods') order by key`).map((r) => r.key), ['goods', 'stock_moves']);
  const g = await shelf(s);
  await s.start('stock_sale', { sa_goods: [g.mug], sa_count: 8, sa_way: 'here' }, seller);
  await s.start('order_new', { ...NEW, onw_g1: [g.mug], onw_n1: 3, onw_deal: 'after' }, manager);
  assert.deepEqual([(await left(s)).Кружка, (await lines(s))[0][3]], [2, 'none'], 'заказ видит то, что продали за прилавком');
  await s.start('stock_off', { wof_goods: [g.mug], wof_count: 5, wof_why: 'broken' }, keeper);
  assert.equal((await s.requests()).at(-1)!.result, 'В остатке меньше, чем списывают. Проверьте количество');
  await s.start('stock_off', { wof_goods: [g.mug], wof_count: 1, wof_why: 'broken' }, keeper);
  assert.deepEqual([(await left(s)).Кружка, (await s.rows('stock_moves')).at(-1)!.data.mv_what, await s.money()], [1, 'Списание: Кружка, Разбили или испортили', [['income', 80_00]]]);
  await s.clock();
  assert.ok((await s.notices(s.as.owner)).some((x) => x.startsWith('Пора заказать товаров: 1')));
  // Закупили: управляющий согласился, расход один, а пришедшее склад вписал приходом.
  await s.start('purchase', { pu_what: 'Кружки', pu_sum: 40_00, pu_who: 'Гончар' }, keeper);
  assert.deepEqual(await s.tasks(keeper).then((x) => x.length), 0, 'без согласия не покупают');
  await s.decide(s.as.owner, 'согласует закупку', true);
  await s.done(keeper, 'оплачивает и принимает товар', {});
  await s.start('stock_arrival', { in_goods: [g.mug], in_count: 12 }, keeper);
  assert.deepEqual([(await left(s)).Кружка, await s.money()], [13, [['income', 80_00], ['expense', 40_00]]]);
  assert.deepEqual(await s.broken(), []);
});

test('магазин 1.3.0 обновили: прежний путь заказа тот же, доход один, новое работает рядом', async () => {
  await clear();
  const old = JSON.parse(readFileSync(resolve(import.meta.dirname, 'templates-1.3.0.json'), 'utf8')).shop;
  const s = await keep(Stand.empty());
  await s.install({ doc: old });
  const tea = await s.add('goods', { sg_name: 'Чай', sg_price: '5', sg_stock: 4 });
  for (const r of ['manager', 'packer']) await s.person(r);
  const { manager, packer } = s.as;
  const was = await s.add('orders', { so_what: 'Чай', so_sum: '5' });
  await s.install({ templateId: 'shop' });
  await s.person('owner');
  assert.deepEqual(await s.issues(), []);
  // Заказ, который начали до обновления, и новый с сайта идут прежним путём: подтвердить, собрать, получить. Второго дохода нет.
  for (const go of [async () => was, async () => { await s.link('order_link', { olk_name: 'Анна', olk_phone: '+77010000001', olk_g1: [tea], olk_way: 'here' }); return (await s.rows('orders')).at(-1)!.id; }]) {
    await s.edit('goods', tea, { gd_status: 'sale' }).catch(() => s.edit('goods', tea, { sg_status: 'sale' }));
    const id = await go();
    const [task] = (await s.tasks(manager)).filter((x) => /подтверждает заказ/i.test(x.title));
    await ok(manager.post(`/tasks/${task.id}/complete`, { data: { or_answer: 'yes' } }));
    await s.rest();
    await s.done(packer, 'собирает и отправляет заказ');
    await s.done(manager, 'убеждается, что заказ получен', {});
    assert.equal((await s.rows('orders')).find((r) => r.id === id)!.data.so_status, 'done');
  }
  assert.deepEqual([await s.money(), await s.tasks(manager), await s.broken()], [[['income', 5_00], ['income', 5_00]], [], []]);
});
