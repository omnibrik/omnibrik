// Туристическое агентство: заявка, паспорта, график оплат, туроператор, вылет, возвращение и отмена под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { due, figures, letters, screens } from './business-deals-kit.ts';
import { day, Stand } from './business-kit.ts';
import type { Client } from './helpers.ts';

const stands: Stand[] = [];
const office = async (): Promise<Stand> => { const x = await Stand.of('travel', ['manager', 'accountant', 'owner']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });

const LEAD = { tl_name: 'Анна Ли', tl_phone: '+77010000001', tl_where: 'Море', tl_when: 'Июнь, 10 дней', tl_people: 2, tl_need: 'Отель у воды', tl_from: 'advice', tl_agree: true };
const trip = async (s: Stand, n = 0) => (await s.rows('tours'))[n].data;
const file = async (s: Stand, who: Client): Promise<string> => {
  const body = new FormData();
  body.append('file', new Blob(['билет'], { type: 'text/plain' }), 'ticket.txt');
  const r = await fetch(`${await address(s)}/api/files`, { method: 'POST', headers: { cookie: who.cookie, 'x-crm': '1' }, body });
  assert.equal(r.status, 200, await r.clone().text());
  return ((await r.json()) as { id: string }).id;
};
const address = async (s: Stand): Promise<string> => {
  const a = s.t.app.server.address();
  if (a && typeof a === 'object') return `http://127.0.0.1:${a.port}`;
  return s.t.app.listen({ port: 0, host: '127.0.0.1' });
};

test('от заявки до возвращения: паспорта проверены до брони, деньги в срок, документы у туриста, отзыв записан', async () => {
  const s = await office();
  const { manager, accountant, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  assert.equal((await s.link('trip_lead', LEAD)).status, 200);
  assert.deepEqual([(await trip(s)).tr_name, (await trip(s)).tr_stage, (await trip(s)).tr_need, (await trip(s)).tr_lead], ['Море: Анна Ли', 'new', 'Июнь, 10 дней. Отель у воды', manager.id]);
  await s.done(manager, 'звонит по заявке: Анна Ли', { tl_said: 'talk', tl_day: day(1) });
  const [{ id }] = await s.rows('tours');
  await due(s, 'tours', id, 'tr_day');
  await s.done(manager, 'отправляет варианты или узнаёт, что выбрали: Море: Анна Ли', { tn_said: 'next', tn_day: day(2) });
  assert.deepEqual([(await trip(s)).tr_stage, (await trip(s)).tr_day], ['pick', day(2)]);
  await due(s, 'tours', id, 'tr_day');
  await s.done(manager, 'отправляет варианты', { tn_said: 'book' });
  assert.equal((await trip(s)).tr_stage, 'book');

  // Паспорт мужа кончается раньше, чем нужно, а у Анны срок не вписан: бронь не идёт дальше, пока не решат.
  const [anna] = await s.rows('clients');
  const oleg = await s.add('clients', { cl_name: 'Олег Ли', tv_pass: day(100) }, manager);
  await s.done(manager, 'вписывает, что бронируем', { tb_via: 'firm', tb_check: true, tb_who: [anna.id, oleg], tb_out: day(30), tb_back: day(40), tb_partner: 'Туроператор Волна', tb_price: 900_000_00, tb_cost: 800_000_00, tb_pay: day(10), tb_months: 6 });
  assert.match((await s.task(manager, 'проверяет паспорта')).title, /Срок не вписан: 1, первый кончается/);
  await s.edit('clients', anna.id, { tv_pass: day(1000) }, manager);
  await s.done(manager, 'проверяет паспорта', { tb_fine: 'again' });
  assert.match((await s.task(manager, 'проверяет паспорта')).title, /Срок не вписан: 0/, 'короткий паспорт мужа всё ещё мешает');
  await s.edit('clients', oleg, { tv_pass: day(900) }, manager);
  await s.done(manager, 'проверяет паспорта', { tb_fine: 'again' });
  // Предоплата больше цены: задача возвращается с подсказкой, счетов ещё нет.
  await s.done(manager, 'бронирует и ждёт подтверждения', { tb_yes: 'yes', tb_first: 950_000_00, tb_how: 'paid', tb_rest: day(8) });
  assert.deepEqual([await s.rows('payments'), /Предоплата больше цены/.test((await s.task(manager, 'бронирует и ждёт подтверждения')).title)], [[], true]);
  await s.done(manager, 'бронирует и ждёт подтверждения', { tb_yes: 'yes', tb_first: 300_000_00, tb_how: 'paid', tb_rest: day(8) });
  assert.equal((await trip(s)).tr_stage, 'booked');
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum, r.data.pm_status, r.data.pm_until ?? null]), [['Предоплата: Море: Анна Ли', 300_000_00, 'paid', null], ['Остаток: Море: Анна Ли', 600_000_00, 'wait', day(8)]]);
  assert.deepEqual([(await trip(s)).tr_got, (await trip(s)).tr_gain], [300_000_00, 100_000_00]);
  assert.deepEqual(await s.money(), [['income', 300_000_00]]);

  // Бухгалтер видит, что и когда платить, но не паспорта и не телефоны.
  const [seen] = await s.rows('clients', accountant);
  assert.ok(!['cl_phone', 'tv_pass', 'tv_latin', 'cl_born'].some((k) => k in seen.data), JSON.stringify(seen.data));
  assert.equal((await s.rows('tours', accountant))[0].data.tr_cost, 800_000_00);
  assert.equal((await s.rows('clients', manager)).find((r) => r.id === anna.id)!.data.tv_pass, day(1000));
  const second = await s.t.user({ roles: ['manager'], name: 'Вера' });
  for (const base of ['clients', 'tours', 'payments']) assert.deepEqual(await s.rows(base, second), [], base);

  // Остаток подходит: писать некуда, напоминает менеджер. Туроператору платить через три дня, а турист доплатил не всё.
  const rest = (await s.rows('payments'))[1].id;
  await s.move('payments', rest, 'pm_until', day(2));
  await s.tick();
  await s.done(manager, 'напоминает об оплате', { pn_note: 'Завтра' });
  await s.move('tours', id, 'tr_pay', day(2));
  await s.tick();
  assert.deepEqual(await s.tasks(accountant), []);
  await s.edit('payments', rest, { pm_status: 'paid' }, manager);
  await s.done(manager, 'собирает доплату', { to_said: 'got' });
  await s.done(accountant, 'оплачивает туроператору Туроператор Волна', { to_sum: 790_000_00 });
  assert.deepEqual(await s.money(), [['income', 300_000_00], ['income', 600_000_00], ['expense', 790_000_00]]);
  assert.deepEqual([(await trip(s)).tr_paid, (await trip(s)).tr_gain], [true, 110_000_00]);
  assert.ok((await s.notices(manager)).some((x) => x.startsWith('Туроператору оплачено')));

  // Скоро вылет: файлы уходят туристу.
  await s.move('tours', id, 'tr_out', day(3));
  await s.tick();
  const line = letters();
  await s.done(manager, 'собирает документы к вылету', { td_list: ['tickets', 'cover'], td_files: [await file(s, manager)] });
  assert.deepEqual([line.sent.length, line.sent[0]?.files, /^Здравствуйте! Скоро вылет/.test(line.sent[0]?.text)], [1, 1, true]);
  assert.equal((await trip(s)).tr_stage, 'ready');
  // Вернулись: недовольный у управляющего, а в карточке видно, что он любит.
  await s.edit('clients', anna.id, { tv_love: 'Тихие отели' }, manager);
  await s.move('tours', id, 'tr_back', day(-2));
  await s.tick();
  await s.done(manager, 'спрашивает, как прошла поездка', { te_mark: 'bad', te_text: 'Сменили отель', te_love: 'Прямой рейс' });
  await s.done(owner, 'разбирается, что случилось в поездке', { te_done: 'Вернули разницу' });
  const card = (await s.rows('clients'))[0].data;
  assert.deepEqual([(await trip(s)).tr_stage, card.cl_last, card.tv_love, card.tv_active], ['back', day(0), 'Тихие отели. Прямой рейс', 0]);
  // Через девять месяцев пора предложить следующий отпуск. Анна разрешила писать, поэтому уходит сообщение, а задачи нет.
  await s.move('clients', anna.id, 'cl_last', day(-270));
  await s.tick();
  assert.deepEqual([line.sent.length, /^Здравствуйте! Скоро пора думать о новом отпуске/.test(line.sent[1]?.text), await s.tasks(manager)], [2, true, []]);
  assert.deepEqual(await s.broken(), []);

  assert.deepEqual(Object.keys(await screens(s, manager)), ['Мои поездки']);
  assert.deepEqual(Object.keys(await screens(s, accountant)), ['Счета туроператоров']);
  assert.ok('Турагентство сегодня' in (await screens(s, owner)));
  assert.deepEqual(Object.keys(await figures(manager)), ['Почему отказываются от поездок']);
  assert.deepEqual((await figures(owner))['Поездки по менеджерам'].rows.map((r) => r.cells.map((c) => c[0]?.v ?? 0)), [[1, 0, 110_000]]);
});

test('туроператор не подтвердил, поездку отменили: счета закрыты, возврат один раз', async () => {
  const s = await office();
  const { manager, accountant, owner } = s.as;
  await s.start('trip_new', { tc_name: 'Марат', tc_phone: '+77010000002', tc_where: 'Горы', tc_day: day(3) }, manager);
  assert.equal((await trip(s)).tr_name, 'Горы: Марат');
  const [{ id }] = await s.rows('tours');
  await s.edit('clients', (await s.rows('clients'))[0].id, { tv_pass: day(2000) }, manager);
  const book = async (yes: object) => {
    await s.edit('tours', id, { tr_stage: 'book' }, manager);
    await s.done(manager, 'вписывает, что бронируем', { tb_via: 'firm', tb_check: true, tb_who: [(await s.rows('clients'))[0].id], tb_out: day(30), tb_back: day(35), tb_partner: 'Волна', tb_price: 100_000_00, tb_cost: 90_000_00, tb_pay: day(20), tb_months: 3 });
    await s.done(manager, 'бронирует и ждёт подтверждения', yes);
  };
  await book({ tb_yes: 'no' });
  assert.deepEqual([(await trip(s)).tr_stage, (await trip(s)).tr_day, await s.rows('payments')], ['pick', day(1), []]);
  await book({ tb_yes: 'yes', tb_first: 40_000_00, tb_how: 'wait', tb_soon: day(2), tb_rest: day(15) });
  const [first, rest] = await s.rows('payments');
  await s.edit('payments', first.id, { pm_status: 'paid' }, manager);
  // Отмена: остаток больше никто не просит, предоплату возвращает бухгалтер.
  await s.edit('tours', id, { tr_stage: 'lost', tr_why: 'ill' }, manager);
  await s.move('payments', rest.id, 'pm_until', day(-2));
  await s.tick();
  assert.deepEqual((await s.rows('payments')).map((r) => r.data.pm_status), ['paid', 'cancel']);
  await s.done(manager, 'решает, сколько вернуть клиенту', { tx_sum: 30_000_00, tx_why: 'По договору' });
  await s.done(accountant, 'возвращает клиенту');
  assert.deepEqual([await s.tasks(manager), await s.money()], [[], [['income', 40_000_00], ['expense', 30_000_00]]]);

  // Не доплатил, и туроператору не платим: управляющий узнаёт, расхода нет.
  await s.start('trip_new', { tc_client: [(await s.rows('clients'))[0].id], tc_where: 'Озеро', tc_day: day(3) }, manager);
  const lake = (await s.rows('tours'))[1];
  assert.equal(lake.data.tr_name, 'Озеро: Марат');
  await s.edit('tours', lake.id, { tr_stage: 'booked', tr_cost: 50_000_00, tr_price: 60_000_00, tr_pay: day(1) }, manager);
  await s.tick();
  await s.done(manager, 'собирает доплату', { to_said: 'stop' });
  assert.ok((await s.notices(owner)).some((x) => x.startsWith('Туроператору не платим')));
  assert.equal((await s.money()).length, 2);
  assert.deepEqual(await s.broken(), []);
});

test('поездку отменили: задача оплатить туроператору снята, вернуть можно не больше полученного и один раз, туроператор тоже возвращает', async () => {
  const s = await office();
  const { manager, accountant } = s.as;
  const second = await s.t.user({ roles: ['manager'], name: 'Вера' });
  await s.start('trip_new', { tc_name: 'Марат', tc_phone: '+77010000002', tc_where: 'Горы', tc_day: day(3) }, manager);
  const [{ id }] = await s.rows('tours');
  const book = async (more: object) => {
    await s.edit('tours', id, { tr_stage: 'book' }, manager);
    await s.done(manager, 'вписывает, что бронируем', { tb_via: 'firm', tb_check: false, tb_who: [(await s.rows('clients'))[0].id], tb_out: day(30), tb_back: day(35), tb_partner: 'Волна', tb_price: 60_000_00, tb_cost: 50_000_00, tb_pay: day(-1), ...more });
    await s.done(manager, 'бронирует и ждёт подтверждения', { tb_yes: 'yes', tb_first: 60_000_00, tb_how: 'paid', tb_rest: day(2) });
  };
  // Подтвердили позже дня оплаты: платить нужно сегодня, а не никогда. Паспорта для этой поездки не проверяют.
  await book({});
  assert.equal((await trip(s)).tr_pay, day(0));
  await s.tick();
  await s.task(accountant, 'оплачивает туроператору Волна');
  await s.edit('tours', id, { tr_stage: 'lost', tr_why: 'ill' }, manager);
  assert.deepEqual([await s.tasks(accountant), (await trip(s)).tr_paid ?? null, await s.money()], [[], null, [['income', 60_000_00]]]);
  assert.ok((await s.notices(accountant)).some((x) => x.startsWith('Туроператору не платим, поездку отменили')));
  await s.done(manager, 'решает, сколько вернуть клиенту: Горы: Марат', { tx_sum: 500_000_00 });
  await s.done(manager, 'Вернуть можно не больше этой суммы', { tx_sum: 60_000_00 });
  await s.done(accountant, 'возвращает клиенту');
  // Поездка ожила, её оплатили и снова отменили: за туриста спрашивают только новое, а туроператор возвращает своё.
  await book({ tb_pay: day(2) });
  await s.tick();
  await s.done(accountant, 'оплачивает туроператору Волна', { to_sum: 50_000_00 });
  await s.edit('tours', id, { tr_stage: 'lost', tr_why: 'ill' }, manager);
  assert.match((await s.task(manager, 'решает, сколько вернуть клиенту')).title, /у нас его 60.000/);
  await s.done(manager, 'решает, сколько вернуть клиенту', { tx_sum: 0 });
  await s.done(manager, 'договаривается о возврате с туроператором Волна', { tx_gets: 45_000_00 });
  await s.done(accountant, 'ждёт возврат от туроператора', { tx_came: true });
  assert.deepEqual([(await s.money()).slice(2), (await trip(s)).tr_paid], [[['income', 60_000_00], ['expense', 50_000_00], ['income', 45_000_00]], false]);
  // Чужого туриста второй менеджер не видит ни в задачах, ни в уведомлениях.
  assert.deepEqual([await s.tasks(second), await s.notices(second), await s.broken()], [[], [], []]);
});

test('свой тур: туроператора и паспортов не спрашивают, и платить бухгалтеру некому', async () => {
  const s = await office();
  const { manager, accountant } = s.as;
  await s.start('trip_new', { tc_name: 'Марат', tc_email: 'marat@example.com', tc_where: 'Обзорная экскурсия', tc_day: day(3) }, manager);
  const [{ id }] = await s.rows('tours');
  await s.edit('tours', id, { tr_stage: 'book' }, manager);
  await s.done(manager, 'вписывает, что бронируем', { tb_via: 'own', tb_check: false, tb_who: [(await s.rows('clients'))[0].id], tb_out: day(2), tb_back: day(2), tb_price: 20_000_00 });
  await s.done(manager, 'бронирует и ждёт подтверждения', { tb_yes: 'yes', tb_first: 20_000_00, tb_how: 'paid', tb_rest: day(1) });
  await s.tick();
  assert.deepEqual([(await trip(s)).tr_stage, await s.tasks(accountant), await s.money(), await s.broken()], ['booked', [], [['income', 20_000_00]], []]);
});
