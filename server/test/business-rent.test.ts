// Сдача в аренду: заселение, счёт каждый месяц до последнего дня, депозит на своём счёте, показания, ремонт, выплаты собственникам и выезд под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { figures, letters, screens, wake } from './business-deals-kit.ts';
import { day, ok, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const house = async (): Promise<Stand> => { const x = await Stand.of('rent', ['manager', 'master', 'owner']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });
const one = async (s: Stand, base: string, n = 0) => (await s.rows(base))[n].data;
const pays = async (s: Stand) => (await s.rows('payments')).map((r) => r.data);
/** Месяцы вперёд, как их считает календарь: 31 января и месяц вперёд это последний день февраля. */
const plus = (from: string, months: number, days = 0): string => {
  const [y, m, d] = from.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last) + days)).toISOString().slice(0, 10);
};
const month = (at: string): string => new Date(at).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(' г.', '');
/** Операции по счетам: депозит не должен попасть на основной. */
const books = async (s: Stand): Promise<string[]> => (await s.t.sql`select o.kind, o.amount, a.name as account, c.name as category from operations o left join accounts a on a.id = o.account_id left join categories c on c.id = o.category_id where o.cancelled_at is null order by o.no`)
  .map((r) => `${r.kind === 'income' ? '+' : '-'}${Number(r.amount) / 100} ${r.account}: ${r.category}`);
const FLAT = { flt_name: 'Абая 1, кв. 5', flt_kind: 'flat', flt_price: 200_000_00, flt_owner: 'Ахметов', flt_phone: '+77010000090', flt_share: 10 };

test('заселение: депозит на своём счёте, счёт за месяц, оплата, выплата собственнику и показания', async () => {
  const s = await house();
  const { manager, master, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const flat = await s.add('rent_places', FLAT, manager);
  const until = plus(day(0), 6, -1);
  await s.start('lease_in', { tin_place: [flat], tin_name: 'Ким', tin_phone: '+77010000001', tin_from: day(0), tin_until: until, tin_sum: 200_000_00, tin_day: day(0), tin_deposit: 150_000_00 }, manager);
  // Вторая заявка на тот же объект: он уже сдан, и форма его не примет.
  assert.ok((await manager.post(`/processes/${await s.process('lease_in')}/start`, { data: { tin_place: [flat], tin_name: 'Пак', tin_phone: '+77010000002', tin_from: day(0), tin_sum: 1, tin_day: day(0) } })).status >= 400);
  await s.done(manager, 'Подпишите договор', { tin_held: 'wait', tin_meter: 'Свет 100, вода 20' });
  const lease = async () => one(s, 'leases');
  assert.deepEqual([(await lease()).lea_name, (await lease()).lea_status, (await lease()).lea_held, (await lease()).lea_who, (await lease()).lea_meter], ['Абая 1, кв. 5: Ким', 'on', 'wait', manager.id, 'Свет 100, вода 20']);
  await s.done(manager, 'получает депозит', { tin_sure: true });
  assert.deepEqual([(await lease()).lea_held, (await one(s, 'rent_places')).flt_status], ['got', 'on']);
  assert.deepEqual(await books(s), ['+150000 Депозиты арендаторов: Депозиты получены']);
  assert.deepEqual(await pays(s), [], 'депозит это не оплата');

  // Первый счёт сразу, второй такой же не появляется, сколько бы раз система ни проверяла даты.
  await s.tick();
  await s.tick();
  assert.deepEqual((await pays(s)).map((p) => [p.pm_what, p.pm_sum, p.pm_until, p.rnt_month, p.rnt_give, p.rnt_kind]), [[`Аренда, ${month(day(0))}: Абая 1, кв. 5`, 200_000_00, day(0), day(0), 180_000_00, 'rent']]);
  assert.deepEqual((await pays(s))[0].rnt_lease, [(await s.rows('leases'))[0].id]);
  assert.equal((await lease()).lea_day, plus(day(0), 1));
  // Писать арендатору пока некуда: менеджер звонит.
  await s.done(manager, 'напоминает об аренде: Абая 1, кв. 5: Ким');
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, manager);
  assert.deepEqual((await books(s)).slice(1), ['+200000 Основной: Аренда']);
  assert.ok('Сколько отдать собственникам' in (await figures(owner)));
  assert.equal((await figures(owner))['Сколько отдать собственникам'].rows[0].label, 'Ахметов');
  // Отметку «Отдали» ставит управляющий, расход записан один раз.
  const pay = (await s.rows('payments'))[0].id;
  assert.ok((await manager.patch(`/rows/${pay}`, { version: (await s.rows('payments'))[0].version, data: await s.keyed('payments', { rnt_gave: true }) })).status >= 400);
  await s.edit('payments', pay, { rnt_gave: true }, owner);
  await s.edit('payments', pay, { pm_promise: day(9) }, owner);
  assert.deepEqual((await books(s)).slice(2), ['-180000 Основной: Выплаты собственникам']);

  // Показания по ссылке: прежние видны рядом, сумму вписывает менеджер.
  assert.equal((await s.link('lease_meter', { tme_phone: '+77019999999', tme_text: 'Свет 1' })).status, 200);
  assert.match((await s.requests()).at(-1)!.result!, /Не нашли договор/);
  await s.link('lease_meter', { tme_phone: '+77010000001', tme_text: 'Свет 180, вода 25' });
  await s.done(manager, 'Новые показания: Свет 180, вода 25. Прежние: Свет 100, вода 20', { tme_cost: 9_000_00, tme_until: day(7) });
  await s.done(manager, 'сообщает арендатору сумму за коммунальные');
  assert.deepEqual([(await lease()).lea_meter, (await pays(s))[1].pm_what, (await pays(s))[1].pm_sum, (await pays(s))[1].rnt_kind], ['Свет 180, вода 25', `Коммунальные, ${month(day(0))}: Абая 1, кв. 5: Ким`, 9_000_00, 'bills']);

  // Мастер не видит ни аренды, ни арендаторов.
  for (const base of ['clients', 'leases', 'payments']) assert.ok((await master.get(`/bases/${await s.base(base)}`)).status >= 400, base);
  const place = (await s.rows('rent_places', master))[0].data;
  assert.deepEqual([place.flt_name, place.flt_price, place.flt_owner, place.flt_phone], ['Абая 1, кв. 5', undefined, undefined, undefined]);
  assert.deepEqual(Object.keys(await screens(s, manager)), ['Аренда сегодня']);
  assert.deepEqual(Object.keys(await screens(s, master)), ['Мои ремонты']);
  assert.ok('Аренда в цифрах' in (await screens(s, owner)));
  assert.deepEqual(await s.broken(), []);
});

test('счета идут до последнего дня: каждый месяц один раз, неполный последний по дням, и «Заканчивается» им не мешает', async () => {
  const s = await house();
  const { manager } = s.as;
  const line = letters();
  const flat = await s.add('rent_places', { ...FLAT, flt_owner: null, flt_share: null, flt_status: 'on' }, manager);
  const who = await s.add('clients', { cl_name: 'Ким', cl_phone: '+77010000001' }, manager);
  const from = day(-100);
  const until = plus(from, 3, 14);
  const id = await s.add('leases', { lea_name: 'Абая 1: Ким', lea_client: [who], lea_place: [flat], lea_from: from, lea_until: until, lea_sum: 300_000_00, lea_day: from, lea_first: from }, manager);
  await s.tick();
  await s.done(manager, 'спрашивает, остаётся ли арендатор', { ten_said: 'later', ten_day: day(2) });
  assert.equal((await one(s, 'leases')).lea_status, 'end');
  for (let i = 0; i < 6; i++) await s.tick();
  const rent = async () => (await pays(s)).filter((p) => p.rnt_kind === 'rent').map((p) => [p.rnt_month, p.pm_sum]);
  assert.deepEqual(await rent(), [0, 1, 2].map((n) => [plus(from, n), 300_000_00]));
  // В последнем месяце пятнадцать дней: сумма посчитана по дням, а человек её проверяет.
  const whole = Math.round((Date.parse(plus(from, 4)) - Date.parse(plus(from, 3))) / 86_400_000);
  const part = Math.round((300_000_00 * 15) / whole);
  await s.done(manager, 'проверяет сумму за неполный последний месяц', { tmo_sum: part });
  assert.deepEqual((await rent()).at(-1), [plus(from, 3), part]);
  assert.equal((await one(s, 'leases')).lea_day ?? null, null, 'счетов больше не будет');
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal((await rent()).length, 4);
  assert.equal(new Set((await pays(s)).map((p) => p.pm_what)).size, 4, 'у каждого счёта свой месяц в названии');
  assert.equal(line.sent.filter((x) => x.text.includes('нужно оплатить аренду')).length, 4);
  assert.ok((await pays(s)).every((p) => p.rnt_give === 0), 'свой объект: отдавать некому');

  // Подумал и остаётся: новый срок и цена, счета продолжаются со следующего дня.
  await wake(s);
  const next = plus(until, 6);
  await s.done(manager, 'спрашивает, остаётся ли арендатор', { ten_said: 'stay', ten_until: next, ten_sum: 320_000_00 });
  const x = await one(s, 'leases');
  assert.deepEqual([x.lea_status, x.lea_until, x.lea_sum, x.lea_day, x.lea_first], ['on', next, 320_000_00, plus(until, 0, 1), plus(until, 0, 1)]);
  // Договор без срока: счета идут, пока его не закрыли.
  await s.edit('leases', id, { lea_until: null, lea_day: day(3), lea_first: day(3) }, manager);
  await s.tick();
  assert.deepEqual([(await rent()).at(-1), (await one(s, 'leases')).lea_day], [[day(3), 320_000_00], plus(day(3), 1)]);
  line.off();
  assert.deepEqual(await s.broken(), []);
});

test('съезжает: объект освободится, удержание согласует управляющий, депозит закрыт, лишний счёт отменён', async () => {
  const s = await house();
  const { manager, owner } = s.as;
  // За собственником ремонт на 12 000: он вычтется из доли по первому же счёту.
  const flat = await s.add('rent_places', { ...FLAT, flt_minus: 12_000_00 }, manager);
  const share = async () => [(await one(s, 'rent_places')).flt_minus, (await pays(s))[0].rnt_less, (await pays(s))[0].rnt_give];
  await s.start('lease_in', { tin_place: [flat], tin_name: 'Ким', tin_phone: '+77010000001', tin_from: day(0), tin_until: day(40), tin_sum: 200_000_00, tin_day: day(3), tin_deposit: 150_000_00 }, manager);
  await s.done(manager, 'Подпишите договор', { tin_held: 'got' });
  await s.tick();
  // Договор на сорок дней: в день въезда о продлении не спрашивают, спросят ближе к концу.
  assert.deepEqual([(await one(s, 'leases')).lea_ask, (await s.tasks(manager)).filter((x) => x.title.includes('остаётся ли'))], [day(30), []]);
  await s.move('leases', (await s.rows('leases'))[0].id, 'lea_ask', day(0));
  await s.tick();
  await s.done(manager, 'спрашивает, остаётся ли арендатор', { ten_said: 'go', ten_why: 'move' });
  const lease = async () => one(s, 'leases');
  assert.deepEqual([(await lease()).lea_status, (await lease()).lea_why, (await one(s, 'rent_places')).flt_status], ['end', 'move', 'soon']);
  assert.equal((await pays(s)).length, 1, 'счёт за последний месяц есть');
  assert.deepEqual(await share(), [0, 12_000_00, 168_000_00]);
  await s.done(manager, 'напоминает об аренде');
  await wake(s);
  await s.done(manager, 'принимает объект');

  // Уехал сегодня, хотя платить должен был через три дня.
  await s.start('lease_out', { tou_lease: [(await s.rows('leases'))[0].id], tou_day: day(0) }, manager);
  await s.done(manager, 'осматривает объект', { tou_state: 'fix', tou_keep: 160_000_00, tou_why: 'Дверь' });
  await s.done(manager, 'Удержать можно не больше депозита', { tou_state: 'fix', tou_keep: 40_000_00, tou_why: 'Дверь', tou_meter: 'Свет 300' });
  await s.decide(owner, 'согласует удержание', false, 'Дверь стоит меньше');
  await s.done(manager, 'осматривает объект', { tou_state: 'fix', tou_keep: 30_000_00, tou_why: 'Дверь', tou_meter: 'Свет 300' });
  await s.decide(owner, 'согласует удержание', true);
  await s.done(manager, 'возвращает арендатору депозит');
  assert.deepEqual(await books(s), ['+150000 Депозиты арендаторов: Депозиты получены', '-150000 Депозиты арендаторов: Депозиты возвращены', '+30000 Основной: Аренда']);
  const x = await lease();
  assert.deepEqual([x.lea_status, x.lea_held, x.lea_until, x.lea_day ?? null, x.lea_meter, (await one(s, 'rent_places')).flt_status, (await one(s, 'clients')).cl_last], ['off', 'back', day(0), null, 'Свет 300', 'fix', day(0)]);
  assert.deepEqual((await pays(s)).map((p) => p.pm_status), ['cancel']);
  // Счёт отменился, и вычет вернулся: ремонт собственник всё ещё должен.
  assert.deepEqual(await share(), [12_000_00, 0, 180_000_00]);
  await s.tick();
  assert.equal((await pays(s)).length, 1);
  // Счёт оживили и снова отменили руками: второй раз вычет не прибавился.
  const [bill] = await s.rows('payments');
  for (const pm_status of ['wait', 'cancel']) await s.edit('payments', bill.id, { pm_status }, manager);
  assert.deepEqual(await share(), [12_000_00, 0, 180_000_00]);
  assert.deepEqual((await figures(owner))['Почему съезжают'].rows.map((r) => r.label), ['Переезд']);

  // Без депозита и без спора: выезд в одну задачу, объект снова свободен, и его можно сдать.
  await s.edit('rent_places', flat, { flt_status: 'free' }, manager);
  await s.start('lease_in', { tin_place: [flat], tin_client: (await s.rows('clients')).map((r) => r.id), tin_from: day(0), tin_sum: 200_000_00, tin_day: day(30) }, manager);
  await s.done(manager, 'Подпишите договор', { tin_held: 'none' });
  await s.start('lease_out', { tou_lease: [(await s.rows('leases'))[1].id], tou_day: day(0) }, manager);
  await s.done(manager, 'осматривает объект', { tou_state: 'free', tou_keep: 0 });
  assert.deepEqual([(await one(s, 'leases', 1)).lea_name, (await one(s, 'leases', 1)).lea_status, (await one(s, 'rent_places')).flt_status, (await books(s)).length, (await s.rows('clients')).length], ['Абая 1, кв. 5: Ким', 'off', 'free', 3, 1]);
  assert.deepEqual([...await s.broken(), ...(await s.requests()).filter((r) => r.status === 'active').map((r) => r.title)], []);
});

test('поломка: ссылка, авария, деталь, другой мастер и три плательщика', async () => {
  const s = await house();
  const { manager, master, owner } = s.as;
  const flat = await s.add('rent_places', { ...FLAT, flt_status: 'on' }, manager);
  const who = await s.add('clients', { cl_name: 'Ким', cl_phone: '+77010000001' }, manager);
  const lease = await s.add('leases', { lea_name: 'Абая 1: Ким', lea_client: [who], lea_place: [flat], lea_from: day(-60), lea_sum: 200_000_00 }, manager);
  await s.link('fault_link', { tfl_name: 'Ким', tfl_phone: '+77010000001', tfl_what: 'Течёт кран', tfl_rush: 'now' });
  assert.ok((await s.notices(manager)).some((x) => x.includes('АВАРИЯ: Течёт кран, Абая 1, кв. 5')));
  const last = async () => (await s.rows('rent_fixes')).at(-1)!;
  assert.deepEqual([(await last()).data.fix_place, (await last()).data.fix_client, (await last()).data.fix_status], [[flat], [who], 'new']);
  assert.deepEqual(await s.rows('rent_fixes', master), [], 'чужой заявки мастер не видит');
  const give = (more = {}) => ({ tfx_do: 'fix', tfx_place: [flat], tfx_who: master.id, tfx_pay: 'owner', tfx_until: day(0), ...more });
  await s.done(manager, 'назначает мастера: Течёт кран', give());
  assert.equal((await s.rows('rent_fixes', master)).length, 1);
  await s.done(master, 'чинит: Течёт кран', { tfx_said: 'part', tfx_next: day(2) });
  assert.equal((await last()).data.fix_status, 'part');
  await wake(s);
  await s.done(master, 'чинит: Течёт кран', { tfx_said: 'cant', tfx_cant: 'Нужен сварщик' });
  const second = await s.t.user({ roles: ['master'], name: 'Вера' });
  await s.done(manager, 'Нужен сварщик', give({ tfx_who: second.id }));
  assert.deepEqual([(await s.rows('rent_fixes', master)).length, (await s.rows('rent_fixes', second)).length], [0, 1]);
  await s.done(second, 'чинит: Течёт кран', { tfx_said: 'done', tfx_note: 'Заменили кран.', tfx_sum: 12_000_00 });
  await s.done(manager, 'спрашивает арендатора, всё ли починили');
  assert.deepEqual([(await last()).data.fix_status, (await last()).data.fix_sum, (await last()).data.fix_done, (await one(s, 'rent_places')).flt_minus], ['done', 12_000_00, day(0), 12_000_00]);
  assert.deepEqual(await books(s), ['-12000 Основной: Ремонт и содержание']);
  // Расход собственника вычтен из его выплаты сам и один раз.
  await s.edit('leases', lease, { lea_day: day(1), lea_first: day(1) }, manager);
  await s.tick();
  assert.deepEqual([(await one(s, 'payments')).rnt_give, (await one(s, 'payments')).rnt_less, (await one(s, 'rent_places')).flt_minus], [168_000_00, 12_000_00, 0]);

  // Счёт выставили зря и отменили руками: вычет снова ждёт следующего.
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'cancel' }, manager);
  assert.deepEqual([(await one(s, 'payments')).rnt_less, (await one(s, 'payments')).rnt_give, (await one(s, 'rent_places')).flt_minus], [0, 180_000_00, 12_000_00]);

  // Записал сам менеджер: разбил арендатор, счёт выставлен ему.
  await s.add('rent_fixes', { fix_what: 'Разбито окно', fix_place: [flat], fix_client: [who], fix_rush: 'later' }, manager);
  await s.done(manager, 'назначает мастера: Разбито окно', give({ tfx_pay: 'tenant' }));
  await s.done(master, 'чинит: Разбито окно', { tfx_said: 'done', tfx_note: 'Новое стекло.', tfx_sum: 20_000_00 });
  assert.deepEqual((await pays(s)).at(-1)!.pm_what, 'Ремонт: Разбито окно');
  assert.deepEqual([(await pays(s)).at(-1)!.pm_sum, (await pays(s)).at(-1)!.pm_client], [20_000_00, [who]]);
  // Телефон незнакомый и чинить не нужно: заявка всё равно не потерялась.
  await s.link('fault_link', { tfl_name: 'Сосед', tfl_phone: '+77010000055', tfl_what: 'Шумят', tfl_rush: 'later' });
  await s.done(manager, 'назначает мастера: Шумят', { tfx_do: 'no' });
  assert.equal((await last()).data.fix_status, 'off');
  assert.deepEqual((await figures(owner))['Расходы на ремонт по объектам'].rows.map((r) => r.label), ['Абая 1, кв. 5']);
  await ok(manager.get(`/bases/${await s.base('rent_fixes')}`));
  assert.deepEqual(await s.broken(), []);
});

test('долг удержали из депозита: счета оплачены, доход один раз, ремонт тоже в долге, собственнику своя доля', async () => {
  const s = await house();
  const { manager, master, owner } = s.as;
  const flat = await s.add('rent_places', FLAT, manager);
  const until = day(300);
  await s.start('lease_in', { tin_place: [flat], tin_name: 'Ким', tin_email: 'kim@example.com', tin_from: day(0), tin_until: until, tin_sum: 200_000_00, tin_day: day(1), tin_deposit: 220_000_00 }, manager);
  await s.done(manager, 'Подпишите договор', { tin_held: 'got' });
  await s.tick();
  await s.done(manager, 'напоминает об аренде');
  const [lease] = await s.rows('leases');
  await s.add('rent_fixes', { fix_what: 'Разбито окно', fix_place: [flat], fix_client: lease.data.lea_client, fix_status: 'new' }, manager);
  await s.done(manager, 'назначает мастера', { tfx_do: 'fix', tfx_place: [flat], tfx_who: master.id, tfx_pay: 'tenant', tfx_until: day(0) });
  await s.done(master, 'чинит: Разбито окно', { tfx_said: 'done', tfx_note: 'Вставили', tfx_sum: 30_000_00 });
  await s.done(manager, 'спрашивает арендатора, всё ли починили');
  const [rentBill] = await s.rows('payments');
  await s.move('payments', rentBill.id, 'pm_until', day(-2));
  await s.move('payments', rentBill.id, 'rnt_month', day(-2));
  await s.tick();
  await s.task(manager, 'узнаёт, когда придёт оплата: Ким');
  await s.start('lease_out', { tou_lease: [lease.id], tou_day: day(0) }, manager);
  assert.match((await s.task(manager, 'осматривает объект')).title, /Депозит 220.000, не оплачено 230.000/);
  await s.done(manager, 'осматривает объект', { tou_state: 'free', tou_debt: 210_000_00, tou_keep: 20_000_00, tou_why: 'Дверь' });
  await s.done(manager, 'Удержать можно не больше депозита', { tou_state: 'free', tou_debt: 210_000_00, tou_keep: 10_000_00, tou_why: 'Дверь' });
  await s.decide(owner, 'За долг 210', true);
  // Прежний вопрос о двухстах тысячах снят: ждать осталось только остаток.
  assert.deepEqual((await s.tasks(manager)).filter((x) => x.title.includes('придёт оплата')), []);
  const bills = (await pays(s)).map((r) => [r.rnt_kind, r.pm_sum, r.pm_status, r.rnt_lease?.[0] === lease.id]).sort();
  assert.deepEqual(bills.reduce((n, [, sum, status]) => n + (status === 'paid' ? sum : 0), 0), 210_000_00);
  assert.deepEqual(bills.filter(([, , status]) => status !== 'paid').reduce((n, [, sum]) => n + sum, 0), 20_000_00);
  assert.ok(bills.every(([, , , ours]) => ours));
  const book = await books(s);
  const income = book.filter((x) => x.startsWith('+') && x.includes('Основной')).map((x) => Number(x.split(' ')[0]));
  assert.deepEqual([income.reduce((a, b) => a + b, 0), book.filter((x) => x.startsWith('-') && x.includes('Депозиты'))], [220_000, ['-220000 Депозиты арендаторов: Депозиты возвращены']]);
  // Доля собственника считается от оплаченной аренды и при частичной оплате.
  const rent = (await pays(s)).filter((r) => r.rnt_kind === 'rent');
  assert.equal(rent.reduce((n, r) => n + r.rnt_give, 0), 180_000_00);
  assert.ok(rent.every((r) => Math.abs(r.rnt_give - r.pm_sum * 0.9) < 2), JSON.stringify(rent));
  assert.deepEqual(await s.broken(), []);
});

test('счёт с ошибкой отменили и вернули день: он выставлен заново, а договор, который уже кончился, не лежит молча', async () => {
  const s = await house();
  const { manager } = s.as;
  const flat = await s.add('rent_places', { ...FLAT, flt_status: 'on' }, manager);
  const who = await s.add('clients', { cl_name: 'Ким', cl_phone: '+77010000001' }, manager);
  await s.tick();
  const id = await s.add('leases', { lea_name: 'Абая 1: Ким', lea_client: [who], lea_place: [flat], lea_from: day(-60), lea_sum: 200_000_00, lea_day: day(2), lea_first: day(2) }, manager);
  await s.tick();
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'cancel' }, manager);
  await s.edit('leases', id, { lea_sum: 210_000_00, lea_day: day(2) }, manager);
  await s.tick();
  assert.deepEqual((await pays(s)).map((r) => [r.pm_sum, r.pm_status, r.rnt_month]), [[200_000_00, 'cancel', day(2)], [210_000_00, 'wait', day(2)]]);
  await s.edit('leases', id, { lea_until: day(-5) }, manager);
  await s.tick();
  await s.task(manager, 'спрашивает, остаётся ли арендатор');
  assert.deepEqual(await s.broken(), []);
});
