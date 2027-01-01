// Прокат и посуточная аренда: бронь по дням без накладок, предоплата, выдача и заезд, возврат и выезд, под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, ok, phone, Stand, type Data } from './business-kit.ts';

const stands: Stand[] = [];
/** Прошлая система закрывается, как только началась следующая: соединения с базой нужны и другим тестам. */
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const keep = async (s: Promise<Stand>): Promise<Stand> => { await clear(); const x = await s; stands.push(x); await ok(x.t.admin.put('/finance/main', { currency: 'USD' })); return x; };
after(clear);
const last = async (s: Stand, base: string): Promise<{ id: string; data: Data }> => (await s.rows(base)).at(-1)!;
const byId = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((x) => x.id === id)!.data;
/** Сегодня по часам компании. */
const has = async (s: Stand, who: Parameters<Stand['tasks']>[0], words: string): Promise<boolean> => (await s.tasks(who)).some((x) => x.title.toLowerCase().includes(words.toLowerCase()));

// ——— Прокат ———

test('прокат: бронь по ссылке с предоплатой, выдача с залогом, продление, возврат с поломкой и ремонт', async () => {
  const s = await keep(Stand.of('rental', ['manager', 'master', 'owner'], { noon: true }));
  const { manager, master, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const bike = await s.add('rent_things', { rth_name: 'Горный велосипед', rth_code: 'В-1', rth_price: 10_00, rth_deposit: 100_00, rth_set: 'Шлем, замок' }, manager);
  await s.add('rent_things', { rth_name: 'Старый велосипед', rth_code: 'В-2', rth_price: 5_00, rth_status: 'repair' }, manager);
  // Вещь выбирают по цене и залогу, потом дни. На сломанную забронировать нельзя, занятые дни второй раз не отдают.
  const send = (from: number, until: number, more: Data = {}) => s.link('rent_link', { rnk_name: 'Тимур', rnk_phone: '+77010000005', rnk_place: [bike], rnk_from: day(from), rnk_until: day(until), ...more });
  const first = await send(3, 5);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.notEqual((await send(5, 6)).status, 200, 'день возврата тоже занят');
  assert.equal((await send(6, 6, { rnk_name: 'Лена', rnk_phone: '+77010000006' })).status, 200, 'на один день');
  const [one, two] = await s.rows('rentals');
  assert.deepEqual([one.data.rnl_name, one.data.rnl_sum, one.data.rnl_status, two.data.rnl_sum], ['Горный велосипед, Тимур', 30_00, 'new', 10_00]);
  await s.done(manager, 'звонит и подтверждает бронь: Горный велосипед, с', { rnk_said: 'none' }).catch(() => undefined);
  const calls = await s.tasks(manager);
  assert.equal(calls.length, 2);
  const mine = calls.find((x) => x.title.includes('Тимур'))!;
  await ok(manager.post(`/tasks/${mine.id}/complete`, { data: { rnk_said: 'yes', rnk_pre: 10_00, rnk_hold: day(1) } }));
  await s.rest();
  // Предоплата: ждёт в «Оплатах», писать некуда, поэтому просит менеджер.
  const [pre] = await s.rows('payments');
  assert.deepEqual([pre.data.pm_what, pre.data.pm_sum, pre.data.pm_until, pre.data.rnl_pay], ['Предоплата: Горный велосипед, Тимур', 10_00, day(1), [one.id]]);
  await s.done(manager, 'просит предоплату');
  // Срок вышел, наступило утро: решили подождать, потом деньги пришли, и бронь подтвердилась сама.
  await s.skip(); await s.skip();
  await s.done(manager, 'предоплата не пришла', { rnh_said: 'more', rnh_day: day(2) });
  assert.deepEqual([(await byId(s, 'payments', pre.id)).pm_until, (await byId(s, 'rentals', one.id)).rnl_hold], [day(2), day(2)]);
  await s.edit('payments', pre.id, { pm_status: 'paid' }, manager);
  assert.equal((await byId(s, 'rentals', one.id)).rnl_status, 'sure');
  assert.deepEqual([await s.money(), await has(s, manager, 'предоплата не пришла')], [[['income', 10_00]], false]);

  // Накануне напоминают, а в сам день бронь встаёт в «Выдать».
  await s.move('rentals', one.id, 'rnl_from', day(1));
  await s.tick();
  await s.done(manager, 'напоминает о брони: Горный велосипед, Тимур', { rns_said: 'yes' });
  await s.move('rentals', one.id, 'rnl_from', day(0));
  await s.skip();
  assert.equal((await byId(s, 'rentals', one.id)).rnl_status, 'give');
  const give = await s.task(manager, 'выдаёт: Горный велосипед, Тимур');
  assert.match(give.title, /Комплект: Шлем, замок\. Залог: .*100/);
  await s.done(manager, 'выдаёт: Горный велосипед, Тимур', { rno_went: 'yes', rno_deposit: 100_00, rnp_paid: 'now', rnp_total: 20_00 });
  const out = await byId(s, 'rentals', one.id);
  assert.deepEqual([out.rnl_status, out.rnl_deposit, out.rnl_kept, Number((await s.rows('rentals', manager)).find((x) => x.id === one.id)!.data.rnl_left), (await byId(s, 'rent_things', bike)).rth_status], ['out', 100_00, 'here', 0, 'rent']);
  assert.deepEqual(await s.money(), [['income', 10_00], ['income', 20_00]], 'залог не доход');
  // Продлить поверх чужой брони нельзя: менеджер видит почему, а бронь Лены цела.
  await s.done(manager, 'принимает: Горный велосипед, Тимур', { rno_said: 'more', rno_day: day(6) });
  assert.match((await s.task(manager, 'принимает: Горный велосипед, Тимур')).title, /уже есть бронь/);
  await s.edit('rentals', two.id, { rnl_status: 'cancel' }, manager);
  assert.deepEqual([(await byId(s, 'rentals', two.id)).rnl_from ?? null, (await byId(s, 'rentals', two.id)).rnl_was], [null, day(6)]);
  await s.done(manager, 'принимает: Горный велосипед, Тимур', { rno_said: 'more', rno_day: day(6) });
  assert.deepEqual([(await byId(s, 'rentals', one.id)).rnl_until, (await byId(s, 'rentals', one.id)).rnl_sum], [day(6), 40_00]);
  // Вернули сломанным: часть залога удержали, доплату взяли, вещь ушла мастеру, а дни после возврата свободны.
  await s.done(manager, 'принимает: Горный велосипед, Тимур', { rno_said: 'back', rno_state: 'broken', rno_broken: 'Погнут руль', rnr_paid: 'now', rnr_total: 10_00, rno_keep: 15_00 });
  const done = await byId(s, 'rentals', one.id);
  assert.deepEqual([done.rnl_status, done.rnl_kept, done.rnl_until ?? null, done.rnl_start, done.rnl_end], ['back', 'part', null, day(0), day(0)]);
  assert.deepEqual(await s.money(), [['income', 10_00], ['income', 20_00], ['income', 10_00], ['income', 15_00]]);
  assert.notEqual((await send(8, 9)).status, 200, 'сломанную вещь не бронируют');
  // Мастер видит вещь и поломку, но не клиента и не деньги.
  const eyes = JSON.stringify([await s.tasks(master), await s.rows('rent_things', master)]);
  assert.ok(eyes.includes('Погнут руль') && !eyes.includes('Тимур') && !/rth_price|rth_earned|rth_deposit/.test(eyes), eyes);
  await s.done(master, 'чинит: Горный велосипед. Погнут руль', { rnf_said: 'ok', rnf_cost: 7_00 });
  const fixed = (await s.rows('rent_things', owner)).find((x) => x.id === bike)!.data;
  assert.deepEqual([fixed.rth_status, fixed.rth_broken ?? null, fixed.rth_spent, Number(fixed.rth_earned)], ['free', null, 7_00, 40_00]);
  assert.deepEqual((await s.money()).at(-1), ['expense', 7_00]);
  assert.equal((await s.rows('clients'))[0].data.cl_last, day(0));
  assert.deepEqual(await s.broken(), []);
});

test('прокат: выдать сразу, просрочка, «не выдавать», снятая бронь, возврат предоплаты и срок проверки', async () => {
  const s = await keep(Stand.of('rental', ['manager', 'master', 'owner'], { noon: true }));
  const { manager, owner } = s.as;
  const car = await s.add('rent_things', { rth_name: 'Kia Rio', rth_code: '777ABC', rth_price: 50_00, rth_deposit: 200_00 }, manager);
  const go = (more: Data) => s.start('rent_desk', { rnd_place: [car], ...more }, manager);
  await go({ rnd_name: 'Игорь', rnd_phone: '+77010000007', rnd_from: day(0), rnd_until: day(0), rnd_now: true });
  const one = await last(s, 'rentals');
  assert.deepEqual([one.data.rnl_status, one.data.rnl_sum], ['give', 50_00]);
  await s.done(manager, 'выдаёт: Kia Rio, Игорь', { rno_went: 'yes', rnp_paid: 'later', rnp_total: 50_00, rnp_pay: day(1) });
  // Срок сегодня: клиенту писать некуда, менеджер знает. Не вернул: на следующий день звонок, молчит: знает управляющий.
  await s.tick();
  assert.ok((await s.notices(manager)).some((x) => x.startsWith('Сегодня должны вернуть: Kia Rio, Игорь')));
  await s.move('rentals', one.id, 'rnl_until', day(-1));
  await s.skip(); await s.skip();
  assert.equal((await byId(s, 'rentals', one.id)).rnl_status, 'late');
  await s.done(manager, 'узнаёт, когда вернут: Kia Rio, Игорь', { rnb_said: 'none' });
  assert.ok((await s.notices(owner)).some((x) => x.startsWith('Не вернули и не отвечают: Kia Rio, Игорь')));
  await s.done(manager, 'принимает: Kia Rio, Игорь', { rno_said: 'back', rno_state: 'good', rnr_paid: 'now', rnr_total: 50_00 });
  assert.deepEqual([(await byId(s, 'rentals', one.id)).rnl_status, (await byId(s, 'rent_things', car)).rth_status, await s.money()], ['back', 'free', [['income', 50_00]]]);

  // Этому клиенту без согласия управляющего больше не выдают.
  const [igor] = await s.rows('clients');
  await s.edit('clients', igor.id, { rcl_ok: 'no', rcl_doc: 'АВ 123' }, manager);
  await go({ rnd_client: [igor.id], rnd_from: day(0), rnd_until: day(1), rnd_now: true });
  assert.equal(await has(s, manager, 'выдаёт: Kia Rio'), false);
  await s.decide(owner, 'решает, выдавать ли: Kia Rio', false);
  const off = await last(s, 'rentals');
  assert.deepEqual([off.data.rnl_status, off.data.rnl_from ?? null, (await s.rows('clients')).length], ['cancel', null, 1]);

  // Предоплаты нет: бронь сняли, дни свободны, ждать денег перестали.
  await go({ rnd_name: 'Света', rnd_phone: '+77010000008', rnd_from: day(4), rnd_until: day(6), rnd_pre: 50_00, rnd_hold: day(1) });
  await s.done(manager, 'просит предоплату');
  await s.skip(); await s.skip();
  await s.done(manager, 'предоплата не пришла', { rnh_said: 'off' });
  assert.deepEqual([(await last(s, 'rentals')).data.rnl_status, (await last(s, 'payments')).data.pm_status], ['cancel', 'cancel']);
  // Внесла и передумала: менеджер решает, сколько вернуть. Расход один.
  await go({ rnd_name: 'Света', rnd_phone: '+77010000008', rnd_from: day(4), rnd_until: day(6), rnd_pre: 60_00, rnd_hold: day(1) });
  await s.edit('payments', (await last(s, 'payments')).id, { pm_status: 'paid' }, manager);
  assert.equal((await last(s, 'rentals')).data.rnl_status, 'sure');
  assert.equal(await has(s, manager, 'просит предоплату'), false, 'деньги уже пришли, просить не нужно');
  await s.edit('rentals', (await last(s, 'rentals')).id, { rnl_status: 'cancel' }, manager);
  await s.done(manager, 'решает, вернуть ли деньги', { rnc_sum: 40_00 });
  assert.deepEqual((await s.money()).slice(-2), [['income', 60_00], ['expense', 40_00]]);
  assert.equal((await s.rows('clients')).length, 2);
  // Страховка кончается: напомнили заранее, поставили новую дату.
  await s.edit('rent_things', car, { rth_check: day(10), rth_todo: 'Страховка' }, manager);
  await s.tick();
  await s.done(manager, 'Kia Rio. Страховка', { rne_said: 'next', rne_day: day(365) });
  assert.equal((await byId(s, 'rent_things', car)).rth_check, day(365));
  // С каналом клиент получает и предоплату, и напоминание, а задач менеджеру нет.
  const line = phone();
  await go({ rnd_name: 'Марк', rnd_phone: '+77010000009', rnd_from: day(1), rnd_until: day(2), rnd_pre: 10_00, rnd_hold: day(1) });
  assert.match(line.sent.at(-1)!.text, /внесите предоплату/);
  assert.equal(await has(s, manager, 'просит предоплату'), false);
  line.off();
  assert.deepEqual(await s.broken(), []);
});

// ——— Посуточная аренда ———

test('жильё: бронь по ссылке, предоплата, заезд, продление без накладки, выезд, уборка и поломка', async () => {
  const s = await keep(Stand.of('stay', ['desk', 'cleaner', 'owner'], { noon: true }));
  const { desk, cleaner, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const flat = await s.add('rooms', { rmm_name: 'Садовая, 5', rmm_price: 100_00, rmm_guests: 4, rmm_how: 'Код домофона 12, ключ у соседей' }, owner);
  await s.add('rooms', { rmm_name: 'Дом у реки', rmm_price: 300_00, rmm_on: 'off' }, owner);
  const send = (from: number, until: number, more: Data = {}) => s.link('stay_link', { syl_name: 'Алия', syl_phone: '+77010000010', syl_guests: 2, syl_place: [flat], syl_from: day(from), syl_until: day(until), ...more });
  assert.equal((await send(2, 5)).status, 200);
  assert.notEqual((await send(4, 6)).status, 200, 'внутри чужой брони');
  assert.equal((await send(5, 7, { syl_name: 'Борис', syl_phone: '+77010000011' })).status, 200, 'в день выезда заезжает следующий');
  const [one, two] = await s.rows('stays');
  assert.deepEqual([one.data.sty_name, one.data.sty_sum, one.data.sty_source, one.data.sty_guests], ['Садовая, 5, Алия', 300_00, 'link', 2]);
  assert.equal(Number((await s.rows('stays', owner)).find((x) => x.id === one.id)!.data.sty_nights), 3);
  const answer = async (name: string, data: Data) => { const t = (await s.tasks(desk)).find((x) => x.title.includes('подтверждает бронь') && x.title.includes(name))!; await ok(desk.post(`/tasks/${t.id}/complete`, { data })); await s.rest(); };
  await answer('Алия', { syl_said: 'yes', syl_pre: 100_00, syl_hold: day(1) });
  await answer('Борис', { syl_said: 'yes' });
  assert.deepEqual([(await byId(s, 'stays', one.id)).sty_status, (await byId(s, 'stays', two.id)).sty_status], ['hold', 'sure']);
  // Предоплату отметили в «Оплатах», просить уже не нужно.
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, desk);
  assert.deepEqual([(await byId(s, 'stays', one.id)).sty_status, await s.money(), await has(s, desk, 'просит у гостя')], ['sure', [['income', 100_00]], false]);

  // Канал подключён: накануне гость получает адрес и код, лишнего звонка нет.
  const line = phone();
  await s.move('stays', one.id, 'sty_from', day(1));
  await s.tick();
  assert.match(line.sent.at(-1)!.text, /Код домофона 12, ключ у соседей/);
  assert.equal(line.sent.at(-1)!.to, '77010000010');
  line.off();
  await s.edit('rooms', flat, { rmm_clean: 'dirty' }, desk);
  await s.move('stays', one.id, 'sty_from', day(0));
  await s.skip();
  assert.equal((await byId(s, 'stays', one.id)).sty_status, 'due');
  assert.ok((await s.notices(cleaner)).some((x) => x.startsWith('Сегодня заезд, а ещё не убрано: Садовая, 5')));
  await s.done(cleaner, 'убирает: Садовая, 5', { syc_said: 'ok' });
  await s.done(desk, 'заселяет: Садовая, 5, Алия', { syi_said: 'in', syi_paid: 'now' });
  assert.deepEqual([(await byId(s, 'stays', one.id)).sty_status, (await byId(s, 'rooms', flat)).rmm_clean, await s.money()], ['in', 'clean', [['income', 100_00], ['income', 200_00]]]);

  // Хотят остаться: на эти дни уже заедет другой гость. Он отменил, и продлить можно.
  await s.move('stays', one.id, 'sty_until', day(0));
  await s.tick();
  await s.move('stays', one.id, 'sty_until', day(5));
  await s.done(desk, 'провожает гостей: Садовая, 5, Алия', { syo_said: 'more', syo_day: day(6) });
  assert.match((await s.task(desk, 'провожает гостей: Садовая, 5, Алия')).title, /уже есть бронь/);
  await s.edit('stays', two.id, { sty_status: 'cancel' }, desk);
  await s.done(desk, 'провожает гостей: Садовая, 5, Алия', { syo_said: 'more', syo_day: day(6) });
  assert.deepEqual([(await byId(s, 'stays', one.id)).sty_until, (await byId(s, 'stays', one.id)).sty_sum], [day(6), 400_00]);
  // Выехали: остаток к сроку, жильё в уборку, а тот, кто убирает, не видит ни имён, ни денег.
  await s.move('stays', one.id, 'sty_until', day(-1));
  await s.tick();
  await s.done(desk, 'провожает гостей: Садовая, 5, Алия', { syo_said: 'out', syo_paid: 'later', syo_total: 120_00, syo_pay: day(3) });
  assert.deepEqual([(await byId(s, 'stays', one.id)).sty_status, (await last(s, 'payments')).data.pm_status, (await byId(s, 'rooms', flat)).rmm_clean], ['out', 'wait', 'dirty']);
  const eyes = JSON.stringify([await s.tasks(cleaner), await s.rows('rooms', cleaner)]);
  assert.ok(eyes.includes('Садовая, 5') && !eyes.includes('Алия') && !eyes.includes('rmm_price'), eyes);
  await assert.rejects(s.rows('stays', cleaner));
  assert.equal((await s.rows('clients'))[0].data.cl_last, day(0));

  // Поломка и забытые вещи: жильё закрыли, забронировать его нельзя, починили, расход записан.
  await s.done(cleaner, 'убирает: Садовая, 5', { syc_said: 'broken', syc_broken: 'Течёт кран', syc_lost: 'Зарядка' });
  assert.ok((await s.notices(desk)).some((x) => x.startsWith('Гости забыли вещи: Садовая, 5, Зарядка')));
  await s.done(desk, 'решает, что с поломкой: Садовая, 5. Течёт кран', { syc_plan: 'close' });
  assert.deepEqual([(await byId(s, 'rooms', flat)).rmm_on, (await send(20, 21)).status === 200], ['fix', false]);
  await s.done(desk, 'отмечает, что починили: Садовая, 5', { syc_cost: 30_00 });
  assert.deepEqual([(await byId(s, 'rooms', flat)).rmm_on, (await byId(s, 'rooms', flat)).rmm_broken ?? null, (await s.money()).at(-1)], ['on', null, ['expense', 30_00]]);
  assert.equal((await send(20, 21)).status, 200);
  assert.deepEqual(await s.broken(), []);
});

test('жильё: гости уже здесь, не приехали, снятая бронь и возврат, звонок вместо сообщения', async () => {
  const s = await keep(Stand.of('stay', ['desk', 'cleaner', 'owner'], { noon: true }));
  const { desk, owner } = s.as;
  const room = await s.add('rooms', { rmm_name: 'Номер 3', rmm_price: 50_00 }, owner);
  const book = (more: Data) => s.start('stay_desk', { syd_place: [room], ...more }, desk);
  await book({ syd_name: 'Вера', syd_phone: '+77010000012', syd_from: day(0), syd_until: day(2), syd_source: 'call', syd_now: true });
  await s.done(desk, 'заселяет: Номер 3, Вера', { syi_said: 'in', syi_paid: 'now', syi_total: 100_00 });
  assert.deepEqual([(await last(s, 'stays')).data.sty_status, await s.money()], ['in', [['income', 100_00]]]);
  // Чужие дни не дают занять и своим людям.
  const busy = await desk.post(`/processes/${await s.process('stay_desk')}/start`, { data: { syd_place: [room], syd_name: 'Глеб', syd_phone: '+77010000013', syd_from: day(1), syd_until: day(3) } });
  assert.notEqual(busy.status, 200);
  // Писать некуда: перед заездом звонят. Не приехали: дни свободны, а за внесённую предоплату решает ресепшен.
  await book({ syd_name: 'Глеб', syd_phone: '+77010000013', syd_from: day(3), syd_until: day(5), syd_pre: 50_00, syd_hold: day(1) });
  const two = await last(s, 'stays');
  await s.edit('payments', (await last(s, 'payments')).id, { pm_status: 'paid' }, desk);
  await s.move('stays', two.id, 'sty_from', day(1));
  await s.tick();
  await s.done(desk, 'звонит гостю перед заездом: Номер 3, Глеб', { sys_said: 'none' });
  await s.move('stays', two.id, 'sty_from', day(0));
  await s.skip();
  await s.done(desk, 'заселяет: Номер 3, Глеб', { syi_said: 'missed' });
  const missed = await byId(s, 'stays', two.id);
  assert.deepEqual([missed.sty_status, missed.sty_from ?? null, missed.sty_was], ['missed', null, day(0)]);
  await s.done(desk, 'решает, вернуть ли деньги гостю: Номер 3, Глеб', {});
  assert.equal((await s.money()).length, 2, 'не вернули, расхода нет');
  // Предоплаты нет: бронь сняли, платёж больше не ждут, напоминать о нём не будут.
  await book({ syd_client: [(await s.rows('clients'))[0].id], syd_from: day(10), syd_until: day(12), syd_pre: 20_00, syd_hold: day(1) });
  await s.done(desk, 'просит у гостя предоплату');
  await s.skip(); await s.skip();
  await s.done(desk, 'гость не внёс предоплату', { syh_said: 'off' });
  assert.deepEqual([(await last(s, 'stays')).data.sty_status, (await last(s, 'payments')).data.pm_status, (await s.rows('clients')).length], ['cancel', 'cancel', 2]);
  assert.deepEqual(await s.broken(), []);
});
