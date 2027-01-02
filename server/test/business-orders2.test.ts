// Автосервис и сервисный центр: настоящие заявки под людьми нужных ролей, от записи до выдачи, оплаты и процента мастеру.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, test } from 'node:test';
import type { RuleRow } from '@crm/shared/motivation';
import { day, ok, phone, Stand, type Data } from './business-kit.ts';

const stands: Stand[] = [];
/** Прошлая система закрывается, как только началась следующая: соединения с базой нужны и другим тестам. */
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const keep = async (s: Promise<Stand>): Promise<Stand> => { await clear(); const x = await s; stands.push(x); await ok(x.t.admin.put('/finance/main', { currency: 'USD' })); return x; };
after(clear);

/** Клиент отвечает на странице по личной ссылке. */
const answer = async (s: Stand, data: Data): Promise<void> => {
  const [{ token }] = await s.t.sql<{ token: string }[]>`select token from tasks where status = 'open' and token is not null`;
  const r = await s.t.app.inject({ method: 'POST', url: `/api/x/${token}`, payload: { data } });
  assert.equal(r.statusCode, 200, r.body);
  await s.rest();
};
/** Комиссия людям: кому, сколько и что помешало. Её считают в стороне, сразу после закрытия заявки. */
const earned = async (s: Stand): Promise<[string, number][]> => {
  await s.rest();
  const rows = await s.t.sql<{ user_id: string; amount: number; problem: string | null }[]>`select user_id, amount, problem from commissions order by at, id`;
  assert.deepEqual(rows.filter((r) => r.problem), []);
  return rows.map((r) => [r.user_id, Number(r.amount)]);
};
/** Процент назначает хозяин. Пока он этого не сделал, правило выключено, без ставки, и включить его так нельзя. */
const percent = async (s: Stand, name: string, rate: number): Promise<void> => {
  const { owner } = s.as;
  const rule = ((await ok(owner.get('/motivation/rules'))) as RuleRow[]).find((r) => r.name === name)!;
  assert.deepEqual([rule.active, rule.rateless, rule.broken, rule.warn], [false, true, null, null]);
  assert.match(rule.text, /… %/);
  assert.equal((await owner.post(`/motivation/rules/${rule.id}/on`)).status, 400);
  await ok(owner.patch(`/motivation/rules/${rule.id}`, { name, def: { ...rule.def, rate }, ready: true }));
  await ok(owner.post(`/motivation/rules/${rule.id}/on`));
};
const last = async (s: Stand, base: string): Promise<Data> => (await s.rows(base)).at(-1)!.data;
const row = async (s: Stand, base: string, name: string, value: string): Promise<{ id: string; data: Data }> => (await s.rows(base)).find((x) => x.data[name] === value)!;

// ——— Автосервис ———

const GUEST = { crl_name: 'Марат', crl_phone: '+77010000001', crl_car: 'Toyota Camry', crl_plate: '777AAA' };

test('авто: запись по ссылке, осмотр, согласие по ссылке, запчасть, выдача, оплата и процент мастеру', async () => {
  const s = await keep(Stand.of('auto', ['receiver', 'master', 'owner'], { examples: true, noon: true }));
  const { receiver, master, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const [diag, wash] = [await row(s, 'price_list', 'sv_name', 'Диагностика'), await row(s, 'price_list', 'sv_name', 'Мойка кузова')];
  const bays = await s.rows('bays');
  await percent(s, 'Процент мастеру с машины', 30);
  assert.deepEqual([bays.length, diag.data.aus_bay.length, wash.data.aus_bay], [4, 2, [bays.find((x) => x.data.bay_name === 'Мойка')!.id]], 'примеры связаны с постами');

  // Примеры из разных сервисов клиентам не видны, пока хозяин не отметил свои.
  assert.deepEqual((await s.rows('price_list')).filter((x) => x.data.sv_open), []);
  for (const x of [diag, wash]) await s.edit('price_list', x.id, { sv_open: true }, owner);
  // Диагностику делают на двух постах: третий на то же время не встанет, а мойка свободна.
  const times = await s.open('car_link', 'crl_at', { service: diag.id });
  const at = times.at(-1)!;
  for (const n of [1, 2]) assert.equal((await s.link('car_link', { ...GUEST, crl_plate: `00${n}`, crl_phone: `+7702000000${n}`, crl_service: diag.id, crl_at: at })).status, 200);
  assert.notEqual((await s.link('car_link', { ...GUEST, crl_service: diag.id, crl_at: at })).status, 200, 'оба поста заняты');
  assert.equal((await s.link('car_link', { ...GUEST, crl_service: wash.id, crl_at: at })).status, 200, 'на мойке свободно');
  assert.deepEqual([(await s.rows('clients')).length, (await s.rows('cars')).length], [3, 3]);
  assert.equal((await s.notices(receiver)).filter((x) => x.startsWith('Новая запись')).length, 3);

  // Тот же клиент и та же машина: вторых не появилось, хотя номер написан иначе.
  const near = times.at(0)!;
  assert.equal((await s.link('car_link', { ...GUEST, crl_plate: ' 777aaa ', crl_service: diag.id, crl_at: near, crl_need: 'Стучит справа' })).status, 200);
  assert.deepEqual([(await s.rows('clients')).length, (await s.rows('cars')).length], [3, 3]);
  const order = (await s.rows('car_orders')).at(-1)!;
  const car = await row(s, 'cars', 'crs_name', 'Toyota Camry, 777AAA');
  assert.deepEqual([order.data.aor_car, order.data.aor_status, car.data.crs_owner], [[car.id], 'wait', order.data.aor_client]);

  // За сутки: писать некуда, приёмщик звонит.
  await s.move('car_orders', order.id, 'aor_at', 23);
  await s.tick();
  await s.done(receiver, 'напоминает клиенту о заезде: Toyota Camry', { crr_said: 'yes' });
  // Приехал: пробег, фото, цену назовут после осмотра. Мастер не выбран, берёт любой.
  await s.move('car_orders', order.id, 'aor_at', -0.1);
  await s.tick();
  assert.deepEqual(await s.rows('car_orders', master), [], 'пока мастера нет, чужих заказов он не видит');
  await s.done(receiver, 'встречает машину: Toyota Camry', { crm_said: 'yes', crm_how: 'look', crm_miles: 84_000 });
  await s.done(master, 'осматривает машину: Toyota Camry', { cro_todo: 'Заменить стойку справа', cro_need: 'Стойка правая' });
  const own = (await s.rows('car_orders', master))[0];
  assert.deepEqual([own.data.aor_status, own.data.aor_miles, 'aor_cost' in own.data], ['new', 84_000, false]);
  assert.deepEqual((await s.rows('clients', master)).flatMap((x) => Object.keys(x.data)).filter((k) => /phone|email/.test(k)), [], 'телефонов мастер не видит');
  // Цена, и клиент просит сделать только часть: сумму считают заново, отложенное уже записано машине.
  await s.done(receiver, 'считает цену: Toyota Camry', { cro_work: 20_000_00, cro_parts: 40_000_00, cro_until: new Date(Date.now() + 86_400_000).toISOString() });
  assert.equal((await last(s, 'car_orders')).aor_status, 'ask');
  await s.done(receiver, 'узнаёт, согласен ли клиент', { cro_ok_said: 'part', cro_ok_rest: 'Шаровая слева' });
  assert.deepEqual([(await row(s, 'cars', 'crs_name', 'Toyota Camry, 777AAA')).data.crs_plan, (await row(s, 'cars', 'crs_name', 'Toyota Camry, 777AAA')).data.crs_next], ['Шаровая слева', day(30)]);
  assert.match((await s.task(receiver, 'считает цену: Toyota Camry')).title, /Клиент просит пока не делать: Шаровая слева/);
  await s.done(receiver, 'считает цену: Toyota Camry', { cro_work: 15_000_00, cro_parts: 30_000_00 });
  // Второй раз клиент отвечает сам, по ссылке: задача приёмщика закрылась, он узнал ответ.
  await answer(s, { cro_ok_said: 'yes' });
  assert.ok((await s.notices(receiver)).some((x) => x.startsWith('Клиент ответил о цене')));
  assert.ok(!(await s.tasks(receiver)).some((x) => x.title.includes('согласен ли клиент')));
  const agreed = await last(s, 'car_orders');
  assert.deepEqual([agreed.aor_status, agreed.aor_work, agreed.aor_parts, agreed.aor_sum], ['part', 15_000_00, 30_000_00, 45_000_00]);
  // Запчасть: сначала опоздала, клиенту назвали новый срок, потом приехала. Мастер до этого задачи не видит.
  assert.deepEqual(await s.tasks(master), []);
  await s.done(receiver, 'заказывает запчасть: Стойка правая', { crp_said: 'way', crp_until: day(1), crp_cost: 25_000_00, crp_from: 'Склад на Садовой' });
  await s.skip();
  const moved = new Date(Date.now() + 3 * 86_400_000).toISOString();
  await s.done(receiver, 'принимает запчасть: Стойка правая', { crp_came: 'late', crp_day: day(2), crp_new: moved });
  await s.done(receiver, 'предупреждает клиента о новом сроке');
  assert.equal((await last(s, 'car_orders')).aor_until, moved);
  await s.skip();
  assert.deepEqual(await s.money(), [], 'не приехала, расхода нет');
  await s.done(receiver, 'принимает запчасть: Стойка правая', { crp_came: 'yes' });
  assert.deepEqual([(await last(s, 'car_parts')).apt_status, (await last(s, 'car_orders')).aor_status, await s.money()], ['here', 'work', [['expense', 25_000_00]]]);
  assert.ok(!('apt_cost' in (await s.rows('car_parts', master))[0].data));

  // Нашёл ещё работу: клиент не согласился, делают то, о чём договорились.
  await s.done(master, 'делает: Toyota Camry', { cro_said: 'more', cro_extra: 'Поменять рулевую тягу' });
  await s.done(receiver, 'считает цену: Toyota Camry', { cro_work: 25_000_00, cro_parts: 35_000_00 });
  await s.done(receiver, 'узнаёт, согласен ли клиент', { cro_ok_said: 'no', cro_ok_why: 'price' });
  assert.ok((await s.notices(master)).some((x) => x.startsWith('Клиент отказался от дополнительной работы')));
  assert.deepEqual([(await last(s, 'car_orders')).aor_sum, (await last(s, 'car_orders')).aor_status], [45_000_00, 'work']);
  await s.done(master, 'делает: Toyota Camry', { cro_said: 'done', cro_did: 'Стойка заменена' });
  await s.done(receiver, 'звонит клиенту, что машина готова');
  // Дороже, чем согласовали, взять нельзя. Дешевле можно: система спросит, скидка это или долг.
  await s.done(receiver, 'отдаёт машину и берёт оплату', { cro_paid: 'now', cro_total: 50_000_00 });
  assert.match((await s.task(receiver, 'отдаёт машину и берёт оплату')).title, /больше, чем согласовали/);
  await s.done(receiver, 'отдаёт машину и берёт оплату', { cro_paid: 'now', cro_total: 44_000_00, cro_rest: 'off', cro_next: day(180), cro_plan: 'Замена масла' });
  const done = await last(s, 'car_orders');
  assert.deepEqual([done.aor_status, done.aor_sum, done.aor_work, done.aor_master, done.aor_did], ['out', 44_000_00, 14_000_00, master.id, 'Стойка заменена']);
  assert.deepEqual(await s.money(), [['expense', 25_000_00], ['income', 44_000_00]], 'доход ровно один');
  assert.deepEqual(await earned(s), [[master.id, 4_200_00]], '30% от работы, без запчастей');
  const after = (await row(s, 'cars', 'crs_name', 'Toyota Camry, 777AAA')).data;
  assert.deepEqual([after.crs_miles, after.crs_next, after.crs_plan], [84_000, day(180), 'Замена масла']);
  const [seen] = (await s.rows('cars', owner)).filter((x) => x.id === car.id);
  assert.deepEqual([Number(seen.data.crs_times), Number(seen.data.crs_spent), Number(seen.data.crs_open)], [1, 44_000_00, 1]);
  assert.ok(!('crs_spent' in (await s.rows('cars', master)).find((x) => x.id === car.id)!.data));
  assert.equal((await s.rows('clients')).find((x) => x.id === order.data.aor_client[0])!.data.cl_last, day(0));
  assert.deepEqual(await s.broken(), []);
});

test('авто: мойка без записи, неявка, отмена, отказ от ремонта и звонок «пора на обслуживание»', async () => {
  const s = await keep(Stand.of('auto', ['receiver', 'master', 'owner'], { examples: true, noon: true }));
  const { receiver, master, owner } = s.as;
  const [diag, wash] = [await row(s, 'price_list', 'sv_name', 'Диагностика'), await row(s, 'price_list', 'sv_name', 'Мойка кузова')];
  await s.edit('price_list', wash.id, { sv_price: 5_000_00 }, owner);
  await percent(s, 'Процент мастеру с машины', 30);
  // Приехали без записи: цена берётся из услуги, осмотр и согласие не нужны.
  await s.start('car_desk', { crd_name: 'Анна', crd_phone: '+77010000002', crd_car: 'Kia Rio', crd_plate: '123BBB', crd_service: [wash.id], crd_when: 'now', crd_how: 'known', crd_master: master.id }, receiver);
  assert.deepEqual([(await last(s, 'car_orders')).aor_status, (await last(s, 'car_orders')).aor_sum], ['work', 5_000_00]);
  await s.done(master, 'делает: Kia Rio, 123BBB. Мойка кузова', { cro_said: 'done', cro_did: 'Кузов и коврики' });
  await s.done(receiver, 'звонит клиенту');
  // Платит компания, позже: ждём в «Оплатах», и доход появится, когда деньги придут.
  await s.done(receiver, 'отдаёт машину', { cro_paid: 'later', cro_pay: day(5) });
  const [debt] = await s.rows('payments');
  assert.deepEqual([debt.data.pm_what, debt.data.pm_sum, debt.data.pm_status, await s.money()], ['Kia Rio, 123BBB', 5_000_00, 'wait', []]);
  await s.edit('payments', debt.id, { pm_status: 'paid' }, receiver);
  assert.deepEqual([await s.money(), await earned(s)], [[['income', 5_000_00]], [[master.id, 1_500_00]]]);
  const kia = await row(s, 'cars', 'crs_plate', '123BBB');

  // Знакомую машину выбирают из списка, время занято на любом свободном посту.
  const at = (await s.free((await s.names('car_orders')).get('aor_at')!, { service: diag.id })).at(-1)!;
  const book = () => s.start('car_desk', { crd_pick: [kia.id], crd_service: [diag.id], crd_when: 'later', crd_at: at }, receiver);
  await book();
  const second = (await s.rows('car_orders')).at(-1)!;
  assert.deepEqual([second.data.aor_name, second.data.aor_car, second.data.aor_client, second.data.aor_status], ['Kia Rio, 123BBB', [kia.id], kia.data.crs_owner, 'wait']);
  // Отменили в карточке: время свободно, а прежнее видно.
  await s.edit('car_orders', second.id, { aor_status: 'cancel' }, receiver);
  const off = (await s.rows('car_orders')).find((x) => x.id === second.id)!.data;
  assert.deepEqual([off.aor_at ?? null, off.aor_was], [null, at]);
  // Не приехал: ему перезванивают сразу, а план по машине, который там уже лежал, цел.
  await s.edit('cars', kia.id, { crs_next: day(40), crs_plan: 'Замена ремня' }, receiver);
  await book();
  const third = (await s.rows('car_orders')).at(-1)!;
  await s.move('car_orders', third.id, 'aor_at', -0.1);
  await s.tick();
  await s.done(receiver, 'встречает машину: Kia Rio', { crm_said: 'no' });
  const plan = (await row(s, 'cars', 'crs_plate', '123BBB')).data;
  assert.deepEqual([(await last(s, 'car_orders')).aor_status, plan.crs_next, plan.crs_plan], ['missed', day(40), 'Замена ремня']);
  await s.done(receiver, 'перезванивает тому, кто не приехал: Kia Rio, 123BBB, Диагностика');
  // Пора на обслуживание: зовут, а клиент просит позвонить позже.
  await s.move('cars', kia.id, 'crs_next', day(0));
  await s.tick();
  await s.done(receiver, 'зовёт на обслуживание: Kia Rio, 123BBB. Замена ремня', { crn_said: 'later', crn_day: day(9) });
  assert.equal((await row(s, 'cars', 'crs_plate', '123BBB')).data.crs_next, day(9));

  // Отказался от ремонта: машину возвращают, за осмотр берут, а о работе напомнят. Процента мастеру нет.
  await s.start('car_desk', { crd_pick: [kia.id], crd_service: [diag.id], crd_when: 'now', crd_how: 'look' }, receiver);
  await s.done(master, 'осматривает машину: Kia Rio', { cro_todo: 'Поменять сцепление' });
  await s.done(receiver, 'считает цену: Kia Rio', { cro_work: 60_000_00, cro_until: new Date().toISOString() });
  await s.done(receiver, 'узнаёт, согласен ли клиент', { cro_ok_said: 'no', cro_ok_why: 'price' });
  await s.done(receiver, 'возвращает машину без ремонта', { cro_fee: 3_000_00, cro_day: day(20) });
  const no = (await row(s, 'cars', 'crs_plate', '123BBB')).data;
  assert.deepEqual([(await last(s, 'car_orders')).aor_status, (await last(s, 'car_orders')).aor_why, no.crs_plan, no.crs_next], ['refused', 'price', 'Поменять сцепление', day(20)]);
  assert.deepEqual([(await s.money()).at(-1), (await earned(s)).length], [['income', 3_000_00], 1]);

  // Канал подключили: пишут сами, через три дня звонят, а кто уже записался, того не тревожат.
  const line = phone();
  await s.edit('clients', kia.data.crs_owner[0], { cl_agree: true }, receiver);
  await s.move('cars', kia.id, 'crs_next', day(-1));
  await s.tick();
  assert.match(line.sent.at(-1)!.text, /Пора заняться вашей машиной Kia Rio, 123BBB\. Поменять сцепление/);
  assert.ok(!(await s.tasks(receiver)).some((x) => x.title.includes('Зовёт')));
  await book();
  await s.skip();
  assert.ok(!(await s.tasks(receiver)).some((x) => /зовёт/i.test(x.title)));
  assert.equal((await row(s, 'cars', 'crs_plate', '123BBB')).data.crs_next ?? null, null);
  // С каналом «машина готова» уходит сама, лишней задачи нет.
  await s.start('car_desk', { crd_pick: [kia.id], crd_service: [wash.id], crd_when: 'now', crd_how: 'known', crd_master: master.id }, receiver);
  await s.done(master, 'делает: Kia Rio', { cro_said: 'done', cro_did: 'Вымыли' });
  assert.match(line.sent.at(-1)!.text, /Kia Rio, 123BBB готова, можно забирать/);
  assert.ok(!(await s.tasks(receiver)).some((x) => /звонит клиенту/i.test(x.title)));
  line.off();
  assert.deepEqual(await s.broken(), []);
});

// ——— Сервисный центр ———

test('сервисный центр: вопрос по ссылке, приём, согласие, запчасть, выдача с гарантией и бесплатная переделка', async () => {
  const s = await keep(Stand.of('service_center', ['receiver', 'master', 'owner'], { noon: true }));
  const { receiver, master, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  await percent(s, 'Процент мастеру с ремонта', 30);
  assert.equal((await s.link('fix_link', { fxk_name: 'Дана', fxk_phone: '+77010000003', fxk_device: 'iPhone 13', fxk_broken: 'Разбит экран' })).status, 200);
  // Не дозвонились, потом договорились. Перенесла день, потом принесла.
  await s.done(receiver, 'отвечает о ремонте: iPhone 13', { fxk_said: 'none' });
  await s.skip();
  await s.done(receiver, 'отвечает о ремонте: iPhone 13', { fxk_said: 'talk', fxk_day: day(1) });
  assert.deepEqual([(await last(s, 'ws_repairs')).wr_status, (await s.rows('clients')).length], ['wait', 1]);
  await s.done(receiver, 'принимает в ремонт: iPhone 13', { fxk_came: 'later', fxk_moved: day(2) });
  await s.done(receiver, 'принимает в ремонт: iPhone 13', { fxk_came: 'yes', fxi_serial: 'SN-1', fxi_looks: 'Скол справа, с чехлом', fxi_code: 'PIN 4321', fxi_how: 'look', fxi_until: day(3) });
  const one = (await s.rows('ws_repairs'))[0];
  assert.match(one.data.wr_name, /^№ \d+, iPhone 13$/);
  assert.deepEqual([one.data.wr_status, one.data.wr_serial, one.data.wr_until], ['new', 'SN-1', day(3)]);
  // Код для включения не лежит открытым текстом, а телефона клиента мастер не видит. Одних цифр мало: «4321» бывает и внутри случайного номера записи.
  assert.ok(!JSON.stringify(one.data).includes('PIN 4321'));
  assert.deepEqual(await s.rows('ws_repairs', master), []);
  await s.done(master, 'осматривает: № ', { fxo_todo: 'Заменить экран', fxo_need: 'Экран iPhone 13' });
  const eyes = JSON.stringify([await s.rows('ws_repairs', master), await s.rows('clients', master)]);
  assert.ok(eyes.includes('iPhone 13') && !eyes.includes('7010000003') && !eyes.includes('PIN 4321'), eyes);
  await s.done(receiver, 'считает цену ремонта', { fxo_work: 10_000_00, fxo_parts: 30_000_00, fxo_until: day(4) });
  await answer(s, { fxo_ok_said: 'yes' });
  // Запчасть нашлась на месте: ждать нечего.
  await s.done(receiver, 'заказывает запчасть для ремонта: Экран iPhone 13', { fxp_said: 'here' });
  await s.done(master, 'чинит: № ', { fxo_said: 'done', fxo_did: 'Экран заменён, всё работает' });
  await s.done(receiver, 'звонит клиенту, что ремонт готов');
  await s.done(receiver, 'берёт оплату и отдаёт', { fxo_paid: 'now', fxo_warranty: day(90) });
  const out = (await s.rows('ws_repairs'))[0].data;
  assert.deepEqual([out.wr_status, out.wr_price, out.wr_warranty, out.wr_code ?? null, out.wr_master], ['out', 40_000_00, day(90), null, master.id]);
  assert.deepEqual([await s.money(), await earned(s)], [[['income', 40_000_00]], [[master.id, 3_000_00]]]);
  assert.equal((await s.rows('clients'))[0].data.cl_last, day(0));

  // Вернулось по гарантии: клиент, устройство и мастер те же, денег и процента нет, управляющий знает.
  await s.start('fix_back', { fxb_was: [one.id], fxb_broken: 'Экран моргает', fxb_free: 'yes' }, receiver);
  const again = (await s.rows('ws_repairs')).at(-1)!;
  assert.deepEqual([again.data.wr_client, again.data.wr_device, again.data.wr_again, again.data.wr_status], [one.data.wr_client, 'iPhone 13', [one.id], 'work']);
  assert.ok((await s.notices(owner)).some((x) => x.startsWith('Переделываем бесплатно')));
  await s.done(master, 'чинит: № ', { fxo_said: 'done', fxo_did: 'Переподключили шлейф' });
  await s.done(receiver, 'звонит клиенту, что ремонт готов');
  assert.notEqual((await receiver.post(`/tasks/${(await s.task(receiver, 'берёт оплату и отдаёт')).id}/complete`, { data: { fxo_paid: 'later' } })).status, 200, 'позже это к какому дню');
  await s.done(receiver, 'берёт оплату и отдаёт', { fxo_paid: 'none' });
  assert.deepEqual([(await s.money()).length, (await earned(s)).filter(([, n]) => n > 0).length], [1, 1]);
  assert.deepEqual(await s.broken(), []);
});

test('сервисный центр: цена известна сразу, задержка, не забирают, отказ, и мастер без прав на чужое', async () => {
  const s = await keep(Stand.of('service_center', ['receiver', 'master', 'owner'], { noon: true }));
  const { receiver, master, owner } = s.as;
  const take = (device: string, more: Data) => s.start('fix_take', { fxt_name: 'Олег', fxt_phone: '+77010000004', fxt_device: device, fxt_broken: 'Не включается', ...more }, receiver);
  await take('Ноутбук', { fxt_how: 'known', fxt_price: 8_000_00, fxt_until: day(2), fxt_master: master.id });
  const one = (await s.rows('ws_repairs'))[0];
  assert.deepEqual([one.data.wr_status, one.data.wr_price, one.data.wr_master], ['work', 8_000_00, master.id]);
  // День пришёл, не готово: новый срок, и клиент предупреждён.
  await s.move('ws_repairs', one.id, 'wr_until', day(0));
  await s.tick();
  await s.done(receiver, 'узнаёт у мастера, будет ли готово сегодня', { fxl_said: 'later', fxl_day: day(3) });
  assert.equal((await s.rows('ws_repairs'))[0].data.wr_until, day(3));
  await s.done(master, 'чинит: № ', { fxo_said: 'done', fxo_did: 'Заменили разъём' });
  await s.done(receiver, 'звонит клиенту, что ремонт готов');
  // Не забирают: звонок, а через десять дней решает управляющий. Забрали: напоминания сами закончились.
  await s.move('ws_repairs', one.id, 'wr_ready', day(-3));
  await s.tick();
  await s.done(receiver, 'не забирают', { fxw_note: 'Придёт в субботу' });
  await s.skip();
  await s.done(owner, 'решает, что делать: не забирают', { fxw_plan: 'Подождём месяц' });
  await s.done(receiver, 'берёт оплату и отдаёт', { fxo_paid: 'now' });
  assert.deepEqual(await s.money(), [['income', 8_000_00]]);

  // Мастер просит запчасть посреди работы. Не нашли: он узнаёт об этом, а ремонт не завис.
  await take('Планшет', { fxt_how: 'known', fxt_master: master.id });
  assert.equal((await s.rows('clients')).length, 1);
  const two = (await s.rows('ws_repairs')).at(-1)!;
  await s.start('fix_part', { fxp_for: [two.id], fxp_what: 'Аккумулятор' }, master);
  assert.equal((await last(s, 'ws_repairs')).wr_status, 'part');
  await s.done(receiver, 'заказывает запчасть для ремонта: Аккумулятор', { fxp_said: 'way', fxp_until: day(1), fxp_new: day(5) });
  await s.done(receiver, 'предупреждает клиента о новом сроке ремонта');
  await s.skip();
  await s.done(receiver, 'принимает запчасть для ремонта: Аккумулятор', { fxp_came: 'no' });
  assert.ok((await s.notices(master)).some((x) => x.startsWith('Запчасти для ремонта не будет: Аккумулятор')));
  assert.deepEqual([(await last(s, 'fix_parts')).fpt_status, (await last(s, 'ws_repairs')).wr_status, (await last(s, 'ws_repairs')).wr_until], ['off', 'work', day(5)]);
  // Нашёл ещё работу, а клиент отказался: цену не меняют, а сумму при выдаче впишут, раз её не называли.
  await s.done(master, 'чинит: № ', { fxo_said: 'done', fxo_did: 'Почистили' });
  await s.done(receiver, 'звонит клиенту, что ремонт готов');
  await s.done(receiver, 'берёт оплату и отдаёт', { fxo_paid: 'now', fxo_total: 2_000_00 });
  assert.deepEqual([(await last(s, 'ws_repairs')).wr_price, (await s.money()).length], [2_000_00, 2]);

  // Процент никто не назначал: за готовые ремонты мастеру ничего не начислено.
  assert.deepEqual(await earned(s), []);

  // Отказ после осмотра: вещь вернули, код стёрт, осмотр оплачен.
  await take('Кофемашина', { fxt_how: 'look', fxt_code: '99', fxt_master: master.id });
  await s.done(master, 'осматривает: № ', { fxo_todo: 'Менять насос' });
  await s.done(receiver, 'считает цену ремонта', { fxo_work: 5_000_00, fxo_until: day(1) });
  await s.done(receiver, 'узнаёт, согласен ли клиент', { fxo_ok_said: 'no', fxo_ok_why: 'price' });
  await s.done(receiver, 'возвращает без ремонта', { fxo_fee: 1_000_00 });
  const no = await last(s, 'ws_repairs');
  assert.deepEqual([no.wr_status, no.wr_why, no.wr_code ?? null, (await s.money()).at(-1)], ['refused', 'price', null, ['income', 1_000_00]]);
  // Чужих ремонтов второй мастер не видит, денег компании никто из мастеров тоже.
  const other = await s.person('master', 'Второй мастер');
  assert.deepEqual(await s.rows('ws_repairs', other), []);
  assert.notEqual((await other.get('/finance/operations')).status, 200);
  assert.deepEqual(await s.broken(), []);
});

// ——— Компания, у которой уже стоит «Мастерская и прокат» 1.3.0 ———

test('старая «Мастерская» и новые шаблоны: базы, роли и люди те же, прежний процесс работает как работал, новый не вмешивается', async () => {
  const s = await keep(Stand.empty());
  const old = JSON.parse(readFileSync(resolve(import.meta.dirname, 'templates-1.3.0.json'), 'utf8')).workshop;
  await s.install({ doc: old });
  const [desk, master] = [await s.person('ws_desk'), await s.person('ws_master')];
  const bike = await s.add('ws_bikes', { wb_name: 'Городской', wb_price: 15_00 });
  const list = async () => (await ok(s.t.admin.get('/config/templates'))).map((x: { id: string }) => x.id) as string[];
  assert.ok((await list()).includes('workshop'), 'прежний шаблон остался у того, кто его ставил');
  for (const templateId of ['service_center', 'rental']) await s.install({ templateId });
  const doc = await ok(s.t.admin.post('/config/export', {}));
  const names = (part: string) => Object.values(doc.parts[part] as Record<string, { name: string }>).map((x) => x.name);
  for (const part of ['bases', 'roles', 'kinds', 'categories']) assert.deepEqual(names(part).filter((x, i, all) => all.indexOf(x) !== i), [], part);
  assert.deepEqual(['ws_repairs', 'ws_bikes', 'ws_clients'].filter((k) => !(k in doc.parts.bases)), []);
  assert.ok(!('rent_things' in doc.parts.bases) && !('clients' in doc.parts.bases) && !('receiver' in doc.parts.roles), 'вторых баз и второго приёмщика нет');
  // Чего раньше не было, добавилось: статусы ремонта и вещи, серийный номер, залог. Прежние названия остались.
  const fields = (base: string, key: string) => doc.parts.bases[base].fields[key];
  assert.deepEqual(fields('ws_repairs', 'wr_status').options.map((x: { id: string }) => x.id), ['new', 'ask', 'work', 'ready', 'out', 'refused', 'wait', 'part']);
  assert.deepEqual(fields('ws_bikes', 'wb_status').options.map((x: { label: string }) => x.label), ['Свободен', 'В прокате', 'В ремонте', 'Не сдаём']);
  assert.deepEqual([fields('ws_repairs', 'wr_serial').name, fields('ws_bikes', 'rth_deposit').name, fields('ws_bikes', 'wb_name').name], ['Серийный номер', 'Залог', 'Название']);
  assert.deepEqual(await s.issues(), []);
  for (const templateId of ['service_center', 'rental']) assert.deepEqual((await ok(s.t.admin.post('/config/plan', { templateId, publish: true }))).changes, [], templateId);

  // Прежний ремонт идёт по-прежнему: у мастера одна задача, а не две.
  const client = await s.add('ws_clients', { wc_name: 'Анна', wc_phone: '+77010000020' });
  await s.start('ws_repair', { rp_client: [client], rp_broken: 'Не тормозит' }, desk);
  assert.equal((await s.tasks(master)).length, 1);
  // Новый приём пишет в ту же базу, тем же людям, а клиент по телефону узнан.
  await s.start('fix_take', { fxt_name: 'Анна', fxt_phone: '+77010000020', fxt_device: 'Самокат', fxt_broken: 'Не едет', fxt_how: 'look' }, desk);
  await s.done(master, 'осматривает: № ', { fxo_todo: 'Контроллер' });
  assert.deepEqual([(await s.rows('ws_clients')).length, (await s.rows('ws_repairs')).map((x) => x.data.wr_status)], [1, ['new', 'new']]);
  // Велосипед из старой базы бронируется по дням.
  const manager = await s.person('manager');
  await s.start('rent_desk', { rnd_client: [client], rnd_place: [bike], rnd_from: day(1), rnd_until: day(2) }, manager);
  assert.deepEqual([(await last(s, 'rentals')).rnl_name, (await last(s, 'rentals')).rnl_sum], ['Городской, Анна', 30_00]);
  assert.deepEqual(await s.broken(), []);
});
