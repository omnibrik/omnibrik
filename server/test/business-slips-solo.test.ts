// Праздники, съёмки, подписки, договоры и склад, когда деньги отдают заранее, не отвечают или возвращают покупку.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, Stand, type Data } from './business-kit.ts';
import { due } from './business-deals-kit.ts';
import type { Client } from './helpers.ts';
import { papersIdle } from './papers-kit.ts';
import { fakeSender } from './signin-kit.ts';

const stands: Stand[] = [];
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const open = async (id: string, ...roles: string[]): Promise<Stand> => { await clear(); const s = await Stand.of(id, roles); stands.push(s); return s; };
after(clear);
const titles = async (s: Stand, who: Client): Promise<string[]> => (await s.tasks(who)).map((x) => x.title);
const at = (n: number, h = 12): string => { const d = new Date(Date.now() + n * 86_400_000); d.setUTCHours(h, 0, 0, 0); return d.toISOString(); };

test('праздник: подрядчику дали аванс, после праздника отдают остаток, а ноль не ломает заявку', async () => {
  const s = await open('events', 'manager', 'party_host', 'owner');
  const { manager, party_host: host } = s.as;
  const party = async (name: string): Promise<string> => {
    const id = await s.add('parties', { pty_name: name, pty_day: day(5), pty_status: 'sure', pty_sum: 1000_00 }, manager);
    await s.add('party_lines', { ptl_name: `Ведущий, ${name}`, ptl_party: [id], ptl_count: 1, ptl_cost: 300_00, ptl_state: 'sure' }, manager);
    return id;
  };
  const line = async (n: number) => (await s.rows('party_lines'))[n];
  const one = await party('Свадьба');
  const pay = (id: string, sum: number) => s.start('party_paid', { pyp_line: [id], pyp_sum: sum }, manager);
  await pay((await line(0)).id, 100_00);
  assert.deepEqual([(await line(0)).data.ptl_paid, (await line(0)).data.ptl_state, await s.money()], [100_00, 'sure', [['expense', 100_00]]]);
  assert.ok(!('ptl_paid' in (await s.rows('party_lines', host))[0].data), 'координатор расходов не видит');
  const end = async (id: string) => { await s.edit('parties', id, { pty_status: 'done' }, manager); await s.move('parties', id, 'pty_day', day(-1)); await s.tick(); };
  await end(one);
  assert.match((await s.task(manager, 'рассчитывается с подрядчиками: Свадьба')).title, /осталось 200/);
  await s.done(manager, 'рассчитывается с подрядчиками: Свадьба');
  assert.deepEqual([(await line(0)).data.ptl_state, (await s.money()).at(-1)], ['paid', ['expense', 200_00]]);
  // Отдали всё в сам день, мимо системы: честный ноль, и просьба об отзыве всё равно уходит.
  const two = await party('Юбилей');
  await end(two);
  await s.done(manager, 'рассчитывается с подрядчиками: Юбилей', { pya_sum: 0 });
  assert.deepEqual([(await line(1)).data.ptl_state, (await s.money()).length, (await titles(s, manager)).some((x) => /просит отзыв.*Юбилей/.test(x)), await s.broken()], ['paid', 2, true, []]);
  // Заплатили всё сразу: строка закрылась сама.
  await party('Бал');
  await pay((await line(2)).id, 300_00);
  assert.equal((await line(2)).data.ptl_state, 'paid');
});

test('съёмка: клиент уже перевёл деньги, и это отмечают прямо в задаче', async () => {
  const s = await open('photo', 'photographer');
  const { photographer: me } = s.as;
  const client = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' }, me);
  const shoot = await s.add('shoots', { sht_name: 'Портрет: Анна', sht_client: [client], sht_at: at(-1), sht_sum: 100_00, sht_status: 'sure' }, me);
  await s.edit('shoots', shoot, { sht_status: 'edit' }, me);
  await s.done(me, 'обрабатывает снимки: Портрет: Анна', { she_link: 'https://example.com/a' });
  await s.done(me, 'говорит клиенту, что снимки готовы', { sher_came: true });
  assert.deepEqual([await s.money(), (await s.rows('payments'))[0].data.pm_status, (await titles(s, me)).some((x) => /отправляет готовые снимки/i.test(x))], [[['income', 100_00]], 'paid', true]);
  assert.deepEqual(await s.broken(), []);
});

test('подписка: платить не будут, и решение за менеджером, а не за вечным ожиданием', async () => {
  const s = await open('client_subs', 'manager', 'owner');
  const { manager, owner } = s.as;
  const sub = async (n = -1) => (await s.rows('client_subs')).at(n)!.data;
  const refused = async (name: string) => {
    await s.start('sub_new', { sbn_name: name, sbn_phone: `+7701000000${name.length}`, sbn_what: 'Клуб', sbn_price: 30_00, sbn_months: 1, sbn_day: day(0), sbn_paid: 'no' }, manager);
    await s.tick();
    await s.done(manager, `просит оплатить следующий период: ${name}`);
    await due(s, 'payments', (await s.rows('payments')).at(-1)!.id, 'pm_until');
    await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
    await s.done(owner, 'решает, что с долгом', { pl_plan: 'off' });
  };
  await refused('Анна');
  await s.done(manager, 'решает, что с подпиской: счёт отменили, денег не будет. Анна', { sbw_plan: 'off', sbw_why: 'price' });
  assert.deepEqual([(await sub()).sbs_status, (await sub()).sbs_why], ['off', 'price']);
  await refused('Борис');
  await s.done(manager, 'решает, что с подпиской: счёт отменили, денег не будет. Борис', { sbw_plan: 'free' });
  assert.equal((await sub()).sbs_status, 'active');
  assert.ok((await sub()).sbs_until > day(20));
  assert.deepEqual([await s.money(), await titles(s, manager), await titles(s, owner), await s.broken()], [[], [], [], []]);
});

test('договор: клиент молчит пять дней, и это не отказ, а повод позвонить', async () => {
  fakeSender('email', 'email');
  const s = await open('documents', 'doc_manager', 'doc_lead');
  const { doc_manager: me } = s.as;
  assert.deepEqual(await s.issues(), []);
  const client = await s.add('clients', { cl_name: 'Анна', cl_email: 'anna@example.com' });
  const names = [...(await s.names('doc_orders')).keys()];
  const order = await s.add('doc_orders', { [names.find((x) => /name|what/.test(x))!]: 'Стол', [names.find((x) => /client/.test(x))!]: [client], do_status: 'new' } as Data);
  await s.start('doc_contract', { dk_order: [order], dk_email: 'anna@example.com' }, me);
  await papersIdle(); await s.rest();
  const before = (await s.rows('doc_orders'))[0].data.do_status;
  await s.skip();
  assert.equal((await s.rows('doc_orders'))[0].data.do_status, before, 'заказ остался в силе');
  await s.done(me, 'звонит клиенту: ответа на договор', { dk_talk: 'Прочитает вечером' });
  assert.deepEqual(await s.broken(), []);
  await papersIdle();
});

test('склад: покупатель вернул товар, а то, что не считают, продаётся без остатка', async () => {
  const s = await open('stock', 'seller', 'keeper');
  const { seller, keeper } = s.as;
  assert.deepEqual(await s.issues(), []);
  const mug = await s.add('goods', { gd_name: 'Кружка', gd_price: 10_00, gd_left: 5 });
  const cake = await s.add('goods', { gd_name: 'Торт', gd_price: 50_00 });
  const left = async () => Object.fromEntries((await s.rows('goods')).map((r) => [r.data.gd_name, r.data.gd_left ?? null]));
  await s.start('stock_sale', { sa_goods: [mug], sa_count: 3, sa_way: 'here' }, seller);
  await s.start('stock_sale', { sa_goods: [cake], sa_count: 1, sa_way: 'here' }, seller);
  assert.deepEqual([await left(), await s.money()], [{ Кружка: 2, Торт: null }, [['income', 30_00], ['income', 50_00]]]);
  const back = (more: Data) => s.start('stock_back', { sb_goods: [mug], sb_count: 1, sb_state: 'good', ...more }, seller);
  await back({ sb_sum: 10_00 });
  await back({ sb_state: 'bad', sb_sum: 10_00, sb_why: 'Трещина' });
  await back({ sb_goods: [cake] });
  assert.deepEqual([await left(), (await s.money()).slice(2)], [{ Кружка: 3, Торт: null }, [['expense', 10_00], ['expense', 10_00]]]);
  assert.deepEqual((await s.rows('stock_moves')).map((x) => x.data.mv_kind), ['out', 'out', 'back', 'back', 'off', 'back']);
  assert.ok((await s.notices(keeper)).some((x) => /Вернули деньги за товар: Кружка.*Трещина/.test(x)));
  assert.deepEqual(await s.broken(), []);
});
