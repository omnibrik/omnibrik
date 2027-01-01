// Автосервис, сервисный центр, прокат и жильё, когда платят частями, передумали посреди работы или не берут трубку. Один долг не стоит дважды, а остаток не пропадает.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, ok, phone, Stand, type Data } from './business-kit.ts';
import type { Client } from './helpers.ts';

const stands: Stand[] = [];
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const keep = async (s: Promise<Stand>): Promise<Stand> => { await clear(); const x = await s; stands.push(x); await ok(x.t.admin.put('/finance/main', { currency: 'USD' })); return x; };
after(clear);
const last = async (s: Stand, base: string): Promise<{ id: string; data: Data }> => (await s.rows(base)).at(-1)!;
const byId = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((x) => x.id === id)!.data;
const titles = async (s: Stand, who: Client): Promise<string[]> => (await s.tasks(who)).map((x) => x.title);
/** Оплаты: сумма и статус. */
const bills = async (s: Stand): Promise<[number, string][]> => (await s.rows('payments')).map((x) => [x.data.pm_sum, x.data.pm_status]);
const wake = async (s: Stand) => { await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null and isfinite(fire_at) and kind = 'time'`; await s.rest(); await s.rest(); };

test('авто: предоплата, оплата частями, отказ посреди работы и сообщение без пустой суммы', async () => {
  const s = await keep(Stand.of('auto', ['receiver', 'master', 'owner'], { examples: true, noon: true }));
  const { receiver, master } = s.as;
  const wash = (await s.rows('price_list')).find((x) => x.data.sv_name === 'Мойка кузова')!;
  const car = async (plate: string, more: Data = {}) => {
    await s.start('car_desk', { crd_name: 'Анна', crd_phone: '+77010000002', crd_car: 'Kia Rio', crd_plate: plate, crd_service: [wash.id], crd_when: 'now', crd_how: 'known', crd_master: master.id, ...more }, receiver);
    return (await last(s, 'car_orders')).id;
  };
  // Предоплата сразу в доходе, а при выдаче предлагают остаток. Взяли меньше: цена прежняя, остальное ждут к сроку.
  const one = await car('111AAA', { crd_price: 1_000_00 });
  const before = (sum: number) => s.start('car_advance', { cra_for: [one], cra_sum: sum }, receiver);
  await before(5_000_00);
  assert.deepEqual(await bills(s), [], 'больше цены вперёд не берут');
  await before(300_00);
  await s.done(master, 'делает: Kia Rio, 111AAA', { cro_said: 'done', cro_did: 'Готово' });
  await s.done(receiver, 'звонит клиенту');
  assert.match((await s.task(receiver, 'отдаёт машину и берёт оплату: Kia Rio, 111AAA')).title, /К оплате: 700/);
  await s.done(receiver, 'отдаёт машину и берёт оплату: Kia Rio, 111AAA', { cro_paid: 'now', cro_total: 400_00, cro_rest: 'wait', cro_pay: day(3) });
  const out = await byId(s, 'car_orders', one);
  assert.deepEqual([out.aor_sum, out.aor_work, out.aor_status, await bills(s), await s.money()], [1_000_00, 1_000_00, 'out', [[300_00, 'paid'], [400_00, 'paid'], [300_00, 'wait']], [['income', 300_00], ['income', 400_00]]]);

  // Передумали, пока мастер работает: его задача снята, он об этом знает, машину возвращают, а «готова» клиенту не уходит.
  const line = phone();
  const two = await car('222BBB', { crd_price: 2_000_00 });
  await s.start('car_advance', { cra_for: [two], cra_sum: 500_00 }, receiver);
  await s.edit('car_orders', two, { aor_status: 'cancel' }, receiver);
  assert.deepEqual([(await titles(s, master)).filter((x) => x.includes('222BBB')), (await s.notices(master)).some((x) => x.startsWith('Не делаем, клиент передумал: Kia Rio, 222BBB'))], [[], true]);
  await s.done(receiver, 'возвращает машину без ремонта: Kia Rio, 222BBB', {});
  await s.done(receiver, 'решает, вернуть ли предоплату за машину: Kia Rio, 222BBB', { crod_sum: 500_00 });
  assert.deepEqual([(await byId(s, 'car_orders', two)).aor_status, (await s.money()).at(-1), line.sent.filter((x) => /222BBB готова/.test(x.text))], ['cancel', ['expense', 500_00], []]);

  // Цену не вписали: в сообщении нет пустого «К оплате».
  await car('333CCC');
  await s.done(master, 'делает: Kia Rio, 333CCC', { cro_said: 'done', cro_did: 'Готово' });
  const text = line.sent.at(-1)!.text;
  assert.match(text, /333CCC готова, можно забирать/);
  assert.doesNotMatch(text, /К оплате/);
  line.off();
  assert.deepEqual(await s.broken(), []);
});

test('сервисный центр: отказ в карточке снимает задачу мастера, а бесплатный ремонт не просит денег', async () => {
  const s = await keep(Stand.of('service_center', ['receiver', 'master', 'owner'], { noon: true }));
  const { receiver, master } = s.as;
  const take = async (device: string, more: Data = {}) => {
    await s.start('fix_take', { fxt_name: 'Олег', fxt_phone: '+77010000004', fxt_device: device, fxt_broken: 'Не включается', fxt_how: 'known', fxt_master: master.id, ...more }, receiver);
    return (await last(s, 'ws_repairs')).id;
  };
  const one = await take('Ноутбук', { fxt_price: 1_000_00 });
  await s.start('fix_advance', { fxa_for: [one], fxa_sum: 400_00 }, receiver);
  await s.edit('ws_repairs', one, { wr_status: 'refused' }, receiver);
  assert.deepEqual([await titles(s, master), (await s.notices(master)).some((x) => x.startsWith('Не чиним, клиент передумал') && x.includes('Ноутбук'))], [[], true]);
  await s.done(receiver, 'возвращает без ремонта');
  await s.done(receiver, 'решает, вернуть ли предоплату за ремонт', { fxod_sum: 400_00 });
  assert.deepEqual([(await byId(s, 'ws_repairs', one)).wr_status, await s.money()], ['refused', [['income', 400_00], ['expense', 400_00]]]);
  // Переделка по гарантии бесплатна: о деньгах в задаче ни слова.
  const two = await take('Телефон');
  await s.done(master, 'чинит:', { fxo_said: 'done', fxo_did: 'Готово' });
  await s.done(receiver, 'звонит клиенту, что ремонт готов');
  const hand = await s.task(receiver, 'берёт оплату и отдаёт');
  assert.doesNotMatch(hand.title, /К оплате/);
  await s.done(receiver, 'берёт оплату и отдаёт', { fxo_paid: 'none' });
  assert.deepEqual([(await byId(s, 'ws_repairs', two)).wr_status, (await bills(s)).length, await s.broken()], ['out', 1, []]);
});

test('жильё: счёт не задваивается, подтвердили без предоплаты, и её больше не ждут', async () => {
  const s = await keep(Stand.of('stay', ['desk', 'cleaner', 'owner'], { noon: true }));
  const { desk, owner } = s.as;
  const room = await s.add('rooms', { rmm_name: 'Номер 3', rmm_price: 50_00, rmm_guests: 2, rmm_has: 'Кухня' }, owner);
  const book = (more: Data) => s.start('stay_desk', { syd_place: [room], ...more }, desk);
  await book({ syd_name: 'Вера', syd_phone: '+77010000012', syd_from: day(0), syd_until: day(2), syd_now: true });
  const one = (await last(s, 'stays')).id;
  await s.done(desk, 'заселяет: Номер 3, Вера', { syi_said: 'in', syi_paid: 'later', syi_pay: day(2) });
  assert.deepEqual([await bills(s), await s.money()], [[[100_00, 'wait']], []]);
  // Рукой завели ещё один счёт. При выезде заплатили всё: оплачен один, второй снят, и доход один.
  await s.add('payments', { pm_what: 'Доплата', pm_sum: 30_00, pm_status: 'wait', pm_until: day(2), sty_pay: [one] }, owner);
  await s.move('stays', one, 'sty_until', day(0));
  await s.tick();
  await s.done(desk, 'провожает гостей: Номер 3, Вера', { syo_said: 'out', syo_paid: 'now', syo_total: 120_00 });
  assert.deepEqual([await bills(s), await s.money(), (await byId(s, 'stays', one)).sty_sum], [[[100_00, 'cancel'], [120_00, 'paid']], [['income', 120_00]], 120_00]);
  await s.tick();
  assert.equal((await titles(s, desk)).some((x) => /когда придёт оплата/i.test(x)), false);

  // Ждали предоплату, а бронь подтвердили рукой: её счёт снят, на заезде берут всё одной суммой.
  await book({ syd_name: 'Глеб', syd_phone: '+77010000013', syd_from: day(4), syd_until: day(6), syd_pre: 30_00, syd_hold: day(1) });
  const two = (await last(s, 'stays')).id;
  await s.edit('stays', two, { sty_status: 'sure' }, desk);
  assert.deepEqual([(await bills(s)).at(-1), await titles(s, desk)], [[30_00, 'cancel'], []]);
  await s.edit('stays', two, { sty_status: 'due' }, desk);
  await s.done(desk, 'заселяет: Номер 3, Глеб', { syi_said: 'in', syi_paid: 'now', syi_total: 60_00, syi_rest: 'wait', syi_pay: day(1) });
  assert.deepEqual([(await bills(s)).slice(3), (await byId(s, 'stays', two)).sty_sum], [[[60_00, 'paid'], [40_00, 'wait']], 100_00]);
  // Деньги пришли раньше, чем о них попросили: это отмечают прямо в задаче.
  await book({ syd_name: 'Ира', syd_phone: '+77010000014', syd_from: day(8), syd_until: day(9), syd_pre: 20_00, syd_hold: day(1) });
  await s.done(desk, 'просит у гостя предоплату', { syh_came: true });
  assert.deepEqual([(await last(s, 'stays')).data.sty_status, (await bills(s)).at(-1)], ['sure', [20_00, 'paid']]);
  assert.deepEqual(await s.broken(), []);
});

test('жильё и прокат: цена видна до брони, а занятые дни не держат для того, кто не отвечает', async () => {
  const s = await keep(Stand.of('stay', ['desk', 'owner'], { noon: true }));
  const { desk, owner } = s.as;
  const room = await s.add('rooms', { rmm_name: 'Номер 3', rmm_price: 50_00, rmm_guests: 2, rmm_has: 'Кухня', rmm_how: 'Код 12' }, owner);
  const [{ token }] = await s.t.sql`select token from process_links where process_id = ${await s.process('stay_link')}`;
  const r = await s.t.app.inject({ method: 'POST', url: `/api/start/${token}/pick`, payload: { field: 'syl_place' }, remoteAddress: '10.0.7.1' });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(r.body.includes('Кухня') && /50/.test(r.body) && !r.body.includes('Код 12'), r.body);
  await s.link('stay_link', { syl_name: 'Шутник', syl_phone: '+77010000099', syl_place: [room], syl_from: day(3), syl_until: day(5) });
  for (let n = 1; n <= 3; n++) { await s.done(desk, 'подтверждает бронь: Номер 3', { syl_said: 'none' }); if (n < 3) await wake(s); }
  await s.done(desk, 'решает, держать ли дни: гость не отвечает. Номер 3', { syl_plan: 'off' });
  const off = (await last(s, 'stays')).data;
  assert.deepEqual([off.sty_status, off.sty_from ?? null, await titles(s, desk), await s.broken()], ['cancel', null, [], []]);
});

test('прокат: пустых «Залог» и «Комплект» в задаче нет, остаток при возврате не теряется', async () => {
  const s = await keep(Stand.of('rental', ['manager', 'master', 'owner'], { noon: true }));
  const { manager } = s.as;
  const sled = await s.add('rent_things', { rth_name: 'Санки', rth_price: 60_00 }, manager);
  await s.start('rent_desk', { rnd_place: [sled], rnd_name: 'Игорь', rnd_phone: '+77010000007', rnd_from: day(0), rnd_until: day(0), rnd_now: true }, manager);
  const give = await s.task(manager, 'выдаёт: Санки, Игорь');
  assert.doesNotMatch(give.title, /Комплект|Залог/);
  await s.done(manager, 'выдаёт: Санки, Игорь', { rno_went: 'yes', rnp_paid: 'later', rnp_pay: day(1) });
  const back = await s.task(manager, 'принимает: Санки, Игорь');
  assert.match(back.title, /К оплате: 60/);
  assert.doesNotMatch(back.title, /Комплект|Залог/);
  // Вернули, заплатили часть: оплачен тот же счёт, а остаток ждут к сроку.
  await s.done(manager, 'принимает: Санки, Игорь', { rno_said: 'back', rno_state: 'good', rnr_paid: 'now', rnr_total: 10_00, rnr_rest: 'wait', rnr_pay: day(2) });
  assert.deepEqual([await bills(s), (await last(s, 'rentals')).data.rnl_sum, await s.money()], [[[10_00, 'paid'], [50_00, 'wait']], 60_00, [['income', 10_00]]]);
  assert.deepEqual(await s.broken(), []);
});
