// Процессы каталога про уходящие деньги, поставщиков и пересчёт склада: настоящие заявки под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { CatalogPlan } from '@crm/shared/config/catalog';
import { day, ok, Stand } from './business-kit.ts';

const stands: Stand[] = [];
after(async () => { for (const s of stands) await s.close(); });
const shelf = async (...a: Parameters<typeof Stand.shelf>): Promise<Stand> => { const s = await Stand.shelf(...a); stands.push(s); return s; };
const results = async (s: Stand) => (await s.requests()).map((r) => [r.status, r.result]);

test('возмещение: крупное согласует управляющий, мелкое сразу платит бухгалтер, расход один', async () => {
  const s = await shelf(['expense_back'], ['owner', 'accountant'], { numbers: { expense_back: { limit: 1000 } } });
  const { owner, accountant, author } = s.as;
  const file = await s.file(author);
  const ask = (sum: number) => s.start('expense_back', { exb_what: 'Такси', exb_sum: sum, exb_day: day(0), exb_file: [file] }, author);
  await ask(999_00);
  assert.deepEqual(await s.tasks(owner), []);
  await s.done(accountant, 'возвращает', {});
  await ask(1000_00);
  await s.decide(owner, 'согласует возмещение', false, 'Это личная поездка');
  assert.deepEqual(await s.money(), [['expense', 999_00]]);
  assert.deepEqual((await results(s)).map((x) => x[0]), ['done', 'failed']);
  assert.ok((await s.notices(author)).some((x) => x.startsWith('Вам вернули')));
  // Чужие заявки сотруднику не видны, а бухгалтер к чужому согласию не допущен.
  assert.deepEqual(await s.broken(), []);
});

test('под отчёт: остаток вернулся, перерасход доплатили, в финансах ровно потраченное', async () => {
  const s = await shelf(['cash_out'], ['owner', 'accountant']);
  const { owner, accountant, author } = s.as;
  const file = await s.file(author);
  const go = async (sum: number, spent: number) => {
    await s.start('cash_out', { csh_what: 'Поездка на выставку', csh_sum: sum, csh_until: day(3) }, author);
    await s.decide(owner, 'разрешает выдать', true);
    await s.done(accountant, 'выдаёт');
    assert.equal((await s.rows('cash_given')).at(-1)!.data.csg_status, 'out');
    await s.done(author, 'отчитывается', { csh_spent: spent + 100, csh_files: [file] });
    // Чеков не хватает: бухгалтер вернул, сотрудник поправил.
    await s.decide(accountant, 'проверяет чеки', false, 'Нет чека за гостиницу');
    await s.done(author, 'отчитывается', { csh_spent: spent, csh_files: [file] });
    await s.decide(accountant, 'проверяет чеки', true);
  };
  await go(500_00, 420_00);
  await s.done(accountant, 'принимает остаток');
  await go(500_00, 610_00);
  await s.done(accountant, 'доплачивает');
  await go(500_00, 500_00);
  assert.deepEqual(await s.money(), [['expense', 500_00], ['income', 80_00], ['expense', 500_00], ['expense', 110_00], ['expense', 500_00]]);
  assert.deepEqual((await s.rows('cash_given')).map((r) => [r.data.csg_spent, r.data.csg_status]), [[420_00, 'done'], [610_00, 'done'], [500_00, 'done']]);
  assert.deepEqual((await results(s)).map((x) => x[0]), ['done', 'done', 'done']);
});

test('поставщик и его счёт: повтор не заведут и дважды не оплатят', async () => {
  const s = await shelf(['new_supplier', 'supplier_bill'], ['owner', 'accountant'], { numbers: { supplier_bill: { limit: 500 } }, bases: ['suppliers'] });
  const { owner, accountant, author } = s.as;
  const add = (name: string, more = {}) => s.start('new_supplier', { spn_name: name, spn_what: 'Бумага', ...more }, author);
  await add('Бумага и ко', { spn_phone: '+77010000001' });
  await s.done(author, 'проверяет поставщика', { spn_papers: true, spn_said: true, spn_call: true, spn_note: 'Работают пять лет' });
  await s.decide(owner, 'разрешает работать', true);
  await add('Другое название', { spn_phone: '+77010000001' });
  await add('Сомнительный');
  await s.done(author, 'проверяет поставщика', { spn_note: 'Отзывов нет' });
  await s.decide(owner, 'разрешает работать', false);
  const list = await s.rows('suppliers');
  assert.deepEqual(list.map((r) => [r.data.spl_name, r.data.spl_status]), [['Бумага и ко', 'ok'], ['Сомнительный', 'no']]);
  assert.match((await results(s))[1][1]!, /Такой поставщик уже есть/);

  const bill = (supplier: string, no: string, sum: number) => s.start('supplier_bill', { sbp_supplier: [supplier], sbp_no: no, sbp_what: 'Бумага А4', sbp_sum: sum, sbp_until: day(2) }, author);
  // С кем не работаем, того и не выбрать.
  await assert.rejects(bill(list[1].id, '1', 100_00));
  await bill(list[0].id, 'А-17', 499_00);
  await s.done(accountant, 'оплачивает счёт А-17');
  await bill(list[0].id, 'а-17', 499_00);
  assert.match((await results(s)).at(-1)![1]!, /уже есть/);
  await bill(list[0].id, 'А-18', 500_00);
  await s.decide(owner, 'согласует счёт', false);
  // От отказанного счёта исправленный с тем же номером принимается.
  await bill(list[0].id, 'А-18', 450_00);
  await s.done(accountant, 'оплачивает счёт А-18');
  assert.deepEqual((await s.rows('supplier_bills')).map((r) => r.data.sbl_status), ['paid', 'no', 'paid']);
  assert.deepEqual(await s.money(), [['expense', 499_00], ['expense', 450_00]]);
  assert.deepEqual(await s.broken(), []);
});

test('регулярный платёж: заранее спросили, оплатили, следующая дата встала сама; ненужное отключили', async () => {
  const s = await shelf(['regular_payment'], ['owner', 'accountant']);
  const { owner, accountant, author } = s.as;
  await s.add('regular_payments', { rgl_what: 'Аренда', rgl_who: 'Дом быта', rgl_sum: 900_00, rgl_next: day(4), rgl_days: 5, rgl_months: 1, rgl_boss: author.id });
  const phone = await s.add('regular_payments', { rgl_what: 'Старый номер', rgl_sum: 20_00, rgl_next: day(3), rgl_months: 12 });
  await s.add('regular_payments', { rgl_what: 'Домен', rgl_sum: 10_00, rgl_next: day(9), rgl_months: 12 });
  await s.tick();
  await s.done(author, 'решает, платить ли дальше: Аренда', { rgp_said: 'yes', rgp_sum: 950_00 });
  await s.done(owner, 'решает, платить ли дальше: Старый номер', { rgp_said: 'no' });
  await s.done(accountant, 'оплачивает');
  assert.deepEqual(await s.money(), [['expense', 950_00]]);
  const [rent, old, domain] = await s.rows('regular_payments');
  const next = new Date(`${day(4)}T00:00:00Z`);
  assert.equal(rent.data.rgl_next.slice(0, 7), new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 1)).toISOString().slice(0, 7));
  assert.deepEqual([old.id, old.data.rgl_status, domain.data.rgl_status], [phone, 'off', 'on']);
  assert.deepEqual((await s.requests()).length, 2, 'о платеже через девять дней ещё рано');
  assert.deepEqual(await s.broken(), []);
});

test('регулярный платёж: прошедшая дата не останавливает напоминания, а 31 число не становится 28-м', async () => {
  const s = await shelf(['regular_payment'], ['owner', 'accountant']);
  const { owner, accountant } = s.as;
  // Последнее 31 января: до сегодня набралось несколько неоплаченных месяцев, и спросят про каждый по очереди.
  const now = new Date();
  const year = now.getUTCMonth() < 4 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
  await s.add('regular_payments', { rgl_what: 'Аренда', rgl_sum: 900_00, rgl_next: `${year}-01-31`, rgl_months: 1 });
  const dates: string[] = [];
  for (let i = 0; i < 3; i++) {
    await s.tick();
    await s.done(owner, 'решает, платить ли дальше: Аренда', { rgp_said: 'yes', rgp_sum: 900_00 });
    await s.done(accountant, 'оплачивает');
    dates.push((await s.rows('regular_payments'))[0].data.rgl_next);
  }
  const last = new Date(Date.UTC(year, 2, 0)).getUTCDate();
  assert.deepEqual(dates, [`${year}-02-${last}`, `${year}-03-31`, `${year}-04-30`]);
  await s.tick();
  assert.equal((await s.tasks(owner)).length, 1, 'следующий месяц уже спрашивают');
  assert.deepEqual(await s.broken(), []);
});

test('инвентаризация: посчитать нужно всё, остаток поправит только согласие', async () => {
  const s = await shelf(['stock_count'], ['owner', 'packer']);
  const { owner, packer, author } = s.as;
  const goods = [];
  for (const [name, left] of [['Чай', 10], ['Кофе', 5], ['Сахар', 7]] as const) goods.push(await s.add('goods', { gd_name: name, gd_left: left }));
  await s.start('stock_count', { sto_day: day(0) }, author);
  const rows = await s.rows('stock_counts');
  assert.deepEqual(rows.map((r) => [r.data.stc_name, r.data.stc_was]), [['Чай', 10], ['Кофе', 5], ['Сахар', 7]]);
  // Склад вписывает сам: право на базу ему дал каталог.
  await s.edit('stock_counts', rows[0].id, { stc_fact: 8, stc_why: 'Разбили' }, packer);
  await s.edit('stock_counts', rows[1].id, { stc_fact: 5 }, packer);
  await s.done(packer, 'Осталось товаров: 3');
  await s.edit('stock_counts', rows[2].id, { stc_fact: 0 }, packer);
  await s.done(packer, 'Осталось товаров: 1');
  // Пока управляющий решает, чай продали: это не ошибка пересчёта.
  await s.edit('goods', goods[0], { gd_left: 9 });
  await s.decide(owner, 'Не сошлось товаров: 2', true);
  assert.deepEqual((await s.rows('goods')).map((r) => r.data.gd_left), [7, 5, 0]);
  await s.start('stock_count', { sto_day: day(0) }, author);
  for (const r of (await s.rows('stock_counts')).slice(3)) await s.edit('stock_counts', r.id, { stc_fact: r.data.stc_was }, packer);
  await s.done(packer, 'считает товар');
  assert.deepEqual((await results(s)).at(-1), ['done', 'Всё сошлось']);
  assert.deepEqual(await s.broken(), []);
});

test('каталог спрашивает числа: своё стоит в процессе и в рассказе о нём, странное не проходит', async () => {
  const s = await Stand.empty();
  stands.push(s);
  const plan = (id: string, numbers?: object) => s.t.admin.post<CatalogPlan>(`/catalog/${id}/plan`, { ...(numbers ? { numbers } : {}) });
  const usual = await ok(plan('payment_remind'));
  assert.deepEqual(usual.asks.map((x) => [x.key, x.value, x.kind]), [['days', 3, 'number']]);
  const mine = await ok(plan('payment_remind', { days: 10 }));
  assert.ok(usual.item.start.includes('3') && mine.item.start.includes('10') && mine.plan.stamp !== usual.plan.stamp, mine.item.start);
  const made = await s.take('payment_ok', { numbers: { limit: 700 } });
  const [{ draft }] = await s.t.sql`select draft from processes where id = ${made.id}`;
  assert.ok(JSON.stringify(draft).includes(':70000}'), 'сумма хранится в мелких единицах валюты');
  for (const [id, numbers] of [['payment_remind', { days: -1 }], ['payment_remind', { days: 1.5 }], ['payment_remind', { days: '3' }], ['payment_remind', { days: 1000 }], ['payment_ok', { limit: -5 }], ['payment_ok', { days: 3 }], ['errand', { limit: 1 }]] as const) assert.equal((await plan(id, numbers)).status, 400, JSON.stringify(numbers));
  // Новой роли каталог даёт правку базы сам, а о своей говорит, чего ей не хватит.
  assert.deepEqual((await ok(plan('stock_count'))).notes, []);
  await ok(s.t.admin.post('/roles', { name: 'Склад' }));
  assert.deepEqual((await ok(plan('stock_count'))).notes, ['Роли «Склад» откройте правку базы «Пересчёт»: в этом процессе она вписывает туда сама']);
});
