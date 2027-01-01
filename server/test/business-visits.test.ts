// Салон, стоматология и медицинский центр: настоящие записи под людьми нужных ролей, от ссылки для клиента до процента и повторного визита.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Client } from './helpers.ts';
import { day, ok, phone, Stand, type Data, type Row } from './business-kit.ts';

const stands: Stand[] = [];
const stand = async (id: string, roles: string[]): Promise<Stand> => { const s = await Stand.of(id, roles, { examples: true }); stands.push(s); return s; };
after(async () => { for (const s of stands) await s.close(); });

const closed = async (who: Client, s: Stand, base: string): Promise<boolean> => (await who.post(`/bases/${await s.base(base)}/query`, {})).status !== 200;
const row = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((r) => r.id === id)!.data;
const named = async (s: Stand, name: string): Promise<string> => (await s.rows('price_list')).find((r) => r.data.sv_name === name)!.id;
/** Начислено сотрудникам: кому и сколько. */
const accrued = async (s: Stand): Promise<[string, number][]> => (await s.t.sql`select u.name, a.amount from accruals a join users u on u.id = a.user_id order by a.created_at`).map((r) => [r.name, Number(r.amount)]);
/** Карточка сотрудника: из неё услуга узнаёт, кто её делает. */
const card = async (s: Stand, who: Client): Promise<string> => (await ok(s.t.admin.post(`/users/${who.id}/card`, {}))).id;
/** Визит прошёл: ресепшен отмечает, как. */
const held = async (s: Stand, id: string, data: Data, who = s.as.desk): Promise<void> => { await s.move('visits', id, 'vi_at', -2); await s.tick(); await s.done(who, 'отмечает, как прошёл визит', data); };
const ANNA = { bk_name: 'Анна', bk_phone: '+77010000001', bk_rule: true };

test('салон: запись по длине услуги и только к тому, кто её делает, потом оплата и процент ровно один раз', async () => {
  const s = await stand('salon', ['desk', 'owner']);
  assert.deepEqual(await s.issues(), []);
  const { desk, owner } = s.as;
  const [vera, oleg] = [await s.person('master', 'Вера'), await s.person('master', 'Олег')];
  const [nails, cut, color] = [await named(s, 'Маникюр с покрытием'), await named(s, 'Мужская стрижка'), await named(s, 'Окрашивание')];
  // Управляющий вписывает цены, проценты и кто что делает.
  await s.edit('price_list', nails, { sv_price: 9_000_00, sv_share: 40, sv_who: [await card(s, vera)] }, owner);
  await s.edit('price_list', cut, { sv_price: 5_000_00, sv_share: 50, sv_who: [await card(s, oleg)] }, owner);
  const spots = async (service: string) => { const [{ token }] = await s.t.sql`select token from process_links where process_id = ${await s.process('visit_link')}`; return (await s.t.app.inject(`/api/start/${token}/slots?field=bk_at&service=${service}`)).json(); };
  const free = await spots(nails);
  assert.deepEqual([free.minutes, free.spots.map((x: { name: string }) => x.name)], [90, ['Вера']]);
  assert.deepEqual([(await spots(cut)).minutes, (await spots(color)).minutes, (await spots(color)).spots.length], [45, 150, 2]);

  // Маникюр только у Веры. Полтора часа заняты целиком, а у Олега в это время свободно.
  const at = (await s.open('visit_link', 'bk_at', { service: nails })).at(-1)!;
  assert.notEqual((await s.link('visit_link', { ...ANNA, bk_service: [nails], bk_at: `${at}|${oleg.id}` })).status, 200, 'к тому, кто не делает, не записаться');
  assert.equal((await s.link('visit_link', { ...ANNA, bk_service: [nails], bk_at: at, bk_note: 'Френч' })).status, 200);
  const [first] = await s.rows('visits');
  assert.equal(first.data.vi_master, vera.id);
  const later = new Date(Date.parse(at) + 60 * 60_000).toISOString();
  assert.ok(!(await s.open('visit_link', 'bk_at', { service: nails })).some((x) => x >= at && x < later));
  assert.equal((await s.notices(vera)).filter((x) => /запис/i.test(x)).length, 1, 'об одной записи одно уведомление');
  assert.ok((await s.notices(vera)).some((x) => x.startsWith('Новая запись: Маникюр')));
  assert.ok(!(await s.notices(oleg)).some((x) => x.startsWith('Новая запись')));

  // Мастер видит только своих, телефонов и чужих денег не видит, а аллергию видит и дописывает.
  const [client] = await s.rows('clients');
  assert.deepEqual([(await s.rows('visits', vera)).length, (await s.rows('visits', oleg)).length], [1, 0]);
  const guest = (await s.rows('clients', vera))[0].data;
  assert.deepEqual([guest.cl_name, 'cl_phone' in guest, await closed(vera, s, 'payments')], ['Анна', false, true]);
  await s.edit('clients', client.id, { cl_health: 'Акрил' }, vera);
  await s.edit('visits', first.id, { vi_done: 'Френч, форма миндаль' }, vera);
  const names = await s.names('visits');
  const rigged = await vera.patch(`/rows/${first.id}`, { version: (await s.rows('visits'))[0].version, data: { [names.get('vi_sum')!]: 1_000_000_00 } });
  assert.ok(rigged.status >= 400 || !(await row(s, 'visits', first.id)).vi_sum, 'сумму себе мастер не поставит');
  const [seen] = await s.rows('clients', desk);
  assert.deepEqual([seen.data.cl_phone, 'cl_health' in seen.data], ['+77010000001', false]);

  // Без связи напоминает ресепшен. Пришла и заплатила: один доход, сорок процентов Вере, а звать снова через 25 дней.
  await s.move('visits', first.id, 'vi_at', 23);
  await s.tick();
  await s.done(desk, 'напоминает клиенту о записи: Анна', { br_said: 'yes' });
  await s.move('visits', first.id, 'vi_at', -2);
  await s.tick();
  const mark = await s.task(desk, 'отмечает, как прошёл визит');
  const form = await ok(desk.get(`/tasks/${mark.id}`));
  assert.ok(JSON.stringify(form).includes('900000') && JSON.stringify(form).includes(day(25)), 'цена и следующий визит уже подставлены');
  await s.done(desk, 'отмечает, как прошёл визит', { bf_said: 'came', bf_paid: 'now', bf_sum: 9_000_00, bf_next: day(25) });
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 9_000_00]], [['Вера', 3_600_00]]]);
  assert.deepEqual([(await row(s, 'visits', first.id)).vi_earned, (await row(s, 'clients', client.id)).cl_next], [3_600_00, day(25)]);
  assert.ok(!(await s.notices(desk)).some((x) => /Процент|Оплата:/.test(x)), 'о том, что система сделала сама, ресепшен не пишут');
  // Запись потом правят, статус переключают: доля второй раз не начисляется, и доход второй раз не пишется.
  await s.edit('visits', first.id, { vi_sum: 9_500_00 });
  await s.edit('visits', first.id, { vi_status: 'sure' });
  await s.edit('visits', first.id, { vi_status: 'came' });
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 9_000_00]], [['Вера', 3_600_00]]]);
  // Свою долю мастер видит, ресепшен нет.
  assert.deepEqual([(await s.rows('visits', vera))[0].data.vi_earned, 'vi_earned' in (await s.rows('visits', desk))[0].data, 'sv_share' in (await s.rows('price_list', desk))[0].data], [3_600_00, false, false]);

  // Звонок: ресепшен записывает Петра к Олегу. Заплатит позже: доля начислена за работу один раз, доход придёт с оплатой.
  const next = (await s.open('visit_link', 'bk_at', { service: cut })).at(-1)!;
  await s.start('visit_desk', { bd_name: 'Пётр', bd_phone: '+77010000002', bd_service: [cut], bd_master: oleg.id, bd_at: next }, desk);
  const second = (await s.rows('visits'))[1];
  await held(s, second.id, { bf_said: 'came', bf_paid: 'later', bf_sum: 5_000_00, bf_until: day(1) });
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 9_000_00]], [['Вера', 3_600_00], ['Олег', 2_500_00]]]);
  const debt = (await s.rows('payments')).find((r) => r.data.pm_status === 'wait')!;
  await s.move('payments', debt.id, 'pm_until', day(-2));
  await s.tick();
  await s.done(desk, 'узнаёт, когда придёт оплата', { pl_said: 'paid' });
  assert.deepEqual([await s.money(), (await accrued(s)).length], [[['income', 9_000_00], ['income', 5_000_00]], 2]);

  // Пора снова: разрешения писать нет, значит звонят. Кто уже записался, того не зовут.
  await s.move('clients', client.id, 'cl_next', day(-1));
  await s.tick();
  await s.done(desk, 'зовёт на следующий визит: Анна. Маникюр', { bac_said: 'no' });
  assert.deepEqual(await s.broken(), []);
});

test('салон: не пришёл, отменил и услуга без процента', async () => {
  const s = await stand('salon', ['desk', 'master', 'owner']);
  const { desk, master } = s.as;
  const brows = await named(s, 'Коррекция бровей');
  const times = await s.open('visit_link', 'bk_at', { service: brows });
  const [at, old] = [times.at(-9)!, times.at(-1)!];
  assert.equal((await s.link('visit_link', { ...ANNA, bk_service: [brows], bk_at: old })).status, 200);
  const [visit] = await s.rows('visits');
  const [client] = await s.rows('clients');
  await held(s, visit.id, { bf_said: 'missed' });
  assert.equal((await row(s, 'visits', visit.id)).vi_status, 'missed');
  // Назавтра её зовут снова, и видно почему. С разрешением и связью уходит сообщение, которое подходит и тому, кто не пришёл.
  const lost = await row(s, 'clients', client.id);
  assert.deepEqual([lost.cl_next, lost.cl_why, lost.cl_last ?? null], [day(1), 'Не пришёл: Коррекция бровей', null]);
  const line = phone();
  await s.edit('clients', client.id, { cl_agree: true });
  await s.move('clients', client.id, 'cl_next', day(-1));
  await s.tick();
  assert.match(line.sent.at(-1)!.text, /подберём удобное время/);
  assert.equal((await row(s, 'clients', client.id)).cl_next ?? null, null);
  line.off();
  // Записалась снова и отменила: время свободно, мастер знает.
  await s.start('visit_desk', { bd_client: [client.id], bd_service: [brows], bd_master: master.id, bd_at: at }, master);
  const again = (await s.rows('visits'))[1];
  assert.ok(!(await s.open('visit_link', 'bk_at', { service: brows, who: master.id })).includes(at));
  await s.edit('visits', again.id, { vi_status: 'cancel' }, desk);
  assert.ok((await s.open('visit_link', 'bk_at', { service: brows, who: master.id })).includes(at));
  assert.ok((await s.notices(master)).some((x) => x.startsWith('Запись отменили')));
  // Первых людей заводят в мастере настройки: у нового мастера сразу есть карточка, и его видно в «Кто делает».
  const [{ id: roleId }] = await s.t.sql`select id from roles where key = 'master'`;
  const { id: newcomer } = await ok(s.t.admin.post('/users', { name: 'Новая', roleIds: [roleId], card: true }));
  const [mine] = await s.rows('staff');
  assert.deepEqual([mine.data.st_name, mine.data.st_user], ['Новая', newcomer]);
  await s.edit('price_list', await named(s, 'Педикюр'), { sv_who: [mine.id] }, s.as.owner);
  // Процент у услуги не указан: визит закрыт, начислений нет.
  await s.start('visit_desk', { bd_client: [client.id], bd_service: [brows], bd_master: master.id, bd_at: at }, desk);
  await held(s, (await s.rows('visits'))[2].id, { bf_said: 'came', bf_paid: 'now', bf_sum: 2_000_00 });
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 2_000_00]], []]);
  // У услуги не сказано, когда звать снова: день остаётся пустым, и клиента зря не зовут.
  const plain = await s.add('price_list', { sv_name: 'Укладка', sv_open: true }, s.as.owner);
  await s.start('visit_desk', { bd_client: [client.id], bd_service: [plain], bd_master: master.id, bd_at: times.at(-20)! }, desk);
  const last = (await s.rows('visits'))[3];
  await s.move('visits', last.id, 'vi_at', -2);
  await s.tick();
  const { id } = await s.task(desk, 'отмечает, как прошёл визит');
  await ok(desk.get(`/tasks/${id}`));
  await s.done(desk, 'отмечает, как прошёл визит', { bf_said: 'came', bf_paid: 'none' });
  assert.equal((await row(s, 'clients', client.id)).cl_next ?? null, null);
  assert.deepEqual(await s.broken(), []);
});

/** Ожидание закончилось: наступил день, когда заявка продолжается сама. */
const wake = async (s: Stand) => { await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null and isfinite(fire_at) and kind = 'time'`; await s.t.settle(); await s.t.settle(); };

test('стоматология: приём, план лечения, оплата частями и этапы до конца', async () => {
  const s = await stand('dentistry', ['desk', 'owner']);
  assert.deepEqual(await s.issues(), []);
  const { desk, owner } = s.as;
  const doctor = await s.person('doctor', 'Врач Мария');
  const other = await s.person('doctor', 'Врач Иван');
  const [first, ache] = [await named(s, 'Первая консультация'), await named(s, 'Лечение кариеса')];
  await s.edit('price_list', first, { sv_price: 3_000_00, sv_share: 50, sv_who: [await card(s, doctor)] }, owner);
  await s.edit('price_list', ache, { sv_price: 20_000_00, sv_share: 30, sv_who: [await card(s, doctor)] }, owner);
  // Мать записывает двух детей с одного телефона: это два пациента.
  const times = await s.open('visit_link', 'bk_at', { service: first });
  for (const [i, name] of ['Анна', 'Борис'].entries()) assert.equal((await s.link('visit_link', { bk_name: name, bk_phone: '+77010000001', bk_rule: true, bk_service: [first], bk_at: times.at(-1 - i * 6)! })).status, 200);
  assert.deepEqual((await s.rows('clients')).map((r) => r.data.cl_name), ['Анна', 'Борис']);
  const said = await s.notices(doctor);
  assert.deepEqual(said.map((x) => x.split(':')[0]), ['Новая запись', 'Новая запись'], 'об одной записи одно уведомление, и в нём нет ни имени, ни повода');
  assert.ok(!/Анна|Борис|консультация/.test(said.join()));
  assert.ok((await s.requests()).every((r) => !/Анна|Борис/.test(r.title)));
  const [anna, boris] = await s.rows('clients');
  const [visit] = await s.rows('visits');

  // Ресепшен берёт деньги, врач пишет, что сделал, и просит план.
  await held(s, visit.id, { bf_said: 'came', bf_paid: 'now', bf_sum: 3_000_00 });
  await s.done(doctor, 'записывает, что сделано на приёме', { tq_done: 'Осмотр, кариес двух зубов', tq_plan: true, tq_what: 'Лечение двух зубов и коронка', tq_next: day(180) });
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 3_000_00]], [['Врач Мария', 1_500_00]]]);
  const card1 = await row(s, 'clients', anna.id);
  assert.deepEqual([card1.cl_last, card1.cl_next, card1.cl_why], [day(0), day(180), 'Профилактический осмотр']);
  // Что написал врач, видит только он: ни ресепшен, ни управляющий, ни другой врач.
  assert.equal((await s.rows('visits', doctor)).find((r) => r.id === visit.id)!.data.vi_done, 'Осмотр, кариес двух зубов');
  assert.ok(![...(await s.rows('visits', desk)), ...(await s.rows('visits', owner))].some((r) => 'vi_done' in r.data));
  assert.deepEqual(await s.rows('visits', other), []);
  await s.edit('clients', anna.id, { cl_health: 'Лидокаин' }, doctor);
  assert.ok(![...(await s.rows('clients', desk)), ...(await s.rows('clients', owner))].some((r) => 'cl_health' in r.data));
  assert.ok(!(await s.rows('clients', doctor)).some((r) => 'cl_phone' in r.data));
  assert.ok(await closed(doctor, s, 'payments'));

  // План: этапы в одной форме, стоимость складывается, решение узнаёт ресепшен.
  const parts = (n: number, name: string, sum: number) => ({ [`tk_what${n}`]: name, [`tk_zone${n}`]: `Зуб ${n}`, [`tk_sum${n}`]: sum });
  await s.done(doctor, 'составляет план лечения', { ...parts(1, 'Кариес, верх', 20_000_00), ...parts(2, 'Кариес, низ', 20_000_00), ...parts(3, 'Коронка', 60_000_00) });
  const plan = async () => (await s.rows('treatment_plans'))[0].data;
  assert.deepEqual([(await plan()).tp_status, (await plan()).tp_sum, (await plan()).tp_left, (await plan()).tp_client], ['offer', 100_000_00, 3, [anna.id]]);
  assert.deepEqual((await s.rows('treatment_stages')).map((r) => [r.data.ts_no, r.data.ts_name, r.data.ts_zone]), [[1, 'Кариес, верх', 'Зуб 1'], [2, 'Кариес, низ', 'Зуб 2'], [3, 'Коронка', 'Зуб 3']]);
  const talk = 'рассказывает о плане лечения';
  assert.ok(/100.000/.test(JSON.stringify((await s.task(desk, talk)).title ?? '')), 'видно, на какую сумму');
  await s.done(desk, talk, { tk_said: 'think', tk_day: day(3), tk_why: 'price' });
  assert.deepEqual([(await plan()).tp_status, (await plan()).tp_why, await s.tasks(desk)], ['think', 'price', []]);
  await wake(s);
  // Первый взнос больше всей суммы: график не создан, а в задаче сказано, что исправить.
  await s.done(desk, talk, { tk_said: 'yes', tk_pay: 'parts', tk_first: 200_000_00, tk_count: 2, tk_from: day(30) });
  assert.equal((await s.rows('payments')).length, 1);
  await s.done(desk, 'исправляет график оплаты: первый взнос должен быть меньше', { tk_first: 40_000_00, tk_count: 2, tk_from: day(30) });
  assert.deepEqual((await s.rows('payments')).slice(1).map((r) => [r.data.pm_sum, r.data.pm_status, r.data.pm_client]), [[40_000_00, 'paid', [anna.id]], [30_000_00, 'wait', [anna.id]], [30_000_00, 'wait', [anna.id]]]);
  assert.deepEqual(await s.money(), [['income', 3_000_00], ['income', 40_000_00]]);
  assert.deepEqual([(await plan()).tp_status, (await plan()).tp_next, (await plan()).tp_why ?? null], ['go', day(3), null]);

  // Три дня прошли, этап не назначен: ресепшен записывает. Предлагают только её этапы, а оплата идёт по графику.
  /** День проверки настал. На одну и ту же дату система второй раз не смотрит, а тест идёт за одну минуту. */
  const soon = async () => { await s.t.sql`delete from date_runs where process_id = ${await s.process('dental_next')}`; await s.move('treatment_plans', (await s.rows('treatment_plans'))[0].id, 'tp_next', day(-1)); await s.tick(); };
  await soon();
  await s.done(desk, 'записывает пациента на следующий этап', { tx_said: 'yes' });
  const steps = await s.rows('treatment_stages');
  let free = 100;
  const book = async (stage: string, who = anna.id) => {
    const at = (await s.free((await s.names('visits')).get('vi_at')!, { service: ache, who: doctor.id }, desk))[free++];
    const r = await desk.post(`/processes/${await s.process('visit_desk')}/start`, { data: { bd_client: [who], bd_service: [ache], bd_stage: [stage], bd_at: at } });
    await s.t.settle();
    return r.status === 200 ? (await s.rows('visits')).at(-1)! : null;
  };
  assert.equal(await book(steps[0].id, boris.id), null, 'чужой этап не выбрать');
  const second = (await book(steps[0].id))!;
  assert.deepEqual([second.data.tp_visit, second.data.vi_master], [[steps[0].id], doctor.id]);
  await soon();
  assert.deepEqual(await s.tasks(desk), [], 'уже записан: никого не тревожат');
  await held(s, second.id, { bf_said: 'came', bf_paid: 'plan', bf_sum: 20_000_00 });
  await s.done(doctor, 'записывает, что сделано на приёме', { tq_done: 'Пломба', tq_next: day(180) });
  assert.deepEqual([(await s.rows('treatment_stages'))[0].data.ts_status, (await plan()).tp_left, (await plan()).tp_status], ['done', 2, 'go']);
  // Доля врача посчитана со стоимости работы, а доход остался один: он пришёл по графику.
  assert.deepEqual([await s.money(), (await accrued(s)).slice(1)], [[['income', 3_000_00], ['income', 40_000_00]], [['Врач Мария', 6_000_00]]]);
  // Не пришла на следующий этап: он остаётся впереди. Потом лечение дошло до конца.
  const third = (await book(steps[1].id))!;
  await held(s, third.id, { bf_said: 'missed' });
  assert.equal((await plan()).tp_left, 2);
  await soon();
  await s.done(desk, 'записывает пациента на следующий этап', { tx_said: 'later', tx_day: day(0) });
  assert.equal((await plan()).tp_next, day(1), 'сегодня уже спрашивали: напомнят не раньше завтра');
  for (const x of steps.slice(1)) {
    const v = (await book(x.id))!;
    await held(s, v.id, { bf_said: 'came', bf_paid: 'none' });
    if (x === steps[1]) { await s.done(doctor, 'записывает, что сделано на приёме', { tq_done: 'Начали', tq_more: true, tq_next: day(180) }); assert.equal((await plan()).tp_left, 2, 'этап ещё не закончен'); const again = (await book(x.id))!; await held(s, again.id, { bf_said: 'came', bf_paid: 'none' }); }
    await s.done(doctor, 'записывает, что сделано на приёме', { tq_done: 'Готово', tq_next: day(180) });
  }
  assert.deepEqual([(await plan()).tp_status, (await plan()).tp_left, (await plan()).tp_next ?? null], ['done', 0, null]);

  // Полгода прошло: зовут на осмотр, без имени в задаче, но на карточке видно, кого.
  await s.move('clients', anna.id, 'cl_next', day(-1));
  await s.tick();
  const call = await s.task(desk, 'зовёт клиента на следующий визит');
  assert.ok(!/Анна/.test(call.title));
  assert.match(JSON.stringify(await ok(desk.get(`/tasks/${call.id}`))), /Анна/);
  await s.done(desk, 'зовёт клиента на следующий визит', { bac_said: 'yes' });
  assert.deepEqual(await s.broken(), []);
});

test('стоматология: отказался, прервал лечение и напоминание со связью', async () => {
  const s = await stand('dentistry', ['desk', 'doctor', 'owner']);
  const { desk, doctor } = s.as;
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' }, desk);
  const make = async (name: string) => { await s.start('dental_plan', { tk_client: [anna], tk_name: name }, doctor); await s.done(doctor, 'составляет план лечения', { tk_what1: 'Имплант', tk_sum1: 300_000_00 }); };
  await make('Имплант');
  await s.done(desk, 'рассказывает о плане лечения', { tk_said: 'no', tk_why: 'fear' });
  assert.deepEqual([(await s.rows('treatment_plans'))[0].data.tp_status, (await s.rows('treatment_stages'))[0].data.ts_status], ['no', 'cancel']);
  await make('Коронка');
  await s.done(desk, 'рассказывает о плане лечения', { tk_said: 'yes', tk_pay: 'visit' });
  assert.deepEqual(await s.rows('payments'), []);
  const [, plan] = await s.rows('treatment_plans');
  await s.move('treatment_plans', plan.id, 'tp_next', day(-1));
  await s.tick();
  await s.done(desk, 'записывает пациента на следующий этап', { tx_said: 'stop', tx_why: 'time' });
  assert.deepEqual([(await s.rows('treatment_plans'))[1].data.tp_status, (await s.notices(doctor)).filter((x) => x.startsWith('Пациент прервал')).length], ['stop', 1]);
  // Канал подключили: накануне пациенту уходит сообщение, в нём нет ни услуги, ни диагноза.
  const line = phone();
  const sore = await named(s, 'Острая боль');
  assert.equal((await s.link('visit_link', { bk_name: 'Анна', bk_phone: '+77010000001', bk_rule: true, bk_service: [sore], bk_at: (await s.open('visit_link', 'bk_at', { service: sore })).at(-1)! })).status, 200);
  assert.equal((await s.rows('clients')).length, 1);
  await s.move('visits', (await s.rows('visits'))[0].id, 'vi_at', 23);
  await s.tick();
  assert.equal(line.sent.length, 1);
  assert.ok(!/боль/i.test(line.sent[0].text));
  line.off();
  assert.deepEqual(await s.broken(), []);
});

test('медицинский центр: назначения врача доводят до конца, а результат видит только врач', async () => {
  const s = await stand('clinic', ['desk', 'owner']);
  assert.deepEqual(await s.issues(), []);
  const { desk, owner } = s.as;
  const nerve = await s.person('doctor', 'Невролог');
  const blood = await s.person('doctor', 'Лаборант');
  const [talk, test1, rub] = [await named(s, 'Приём невролога'), await named(s, 'Анализ крови'), await named(s, 'Лечебный массаж')];
  await s.edit('price_list', talk, { sv_price: 10_000_00, sv_share: 30, sv_who: [await card(s, nerve)] }, owner);
  await s.edit('price_list', test1, { sv_who: [await card(s, blood)] }, owner);
  // К неврологу записывают только к неврологу.
  const at = (await s.open('visit_link', 'bk_at', { service: talk })).at(-1)!;
  assert.equal((await s.link('visit_link', { bk_name: 'Анна', bk_phone: '+77010000001', bk_rule: true, bk_service: [talk], bk_at: at, bk_note: 'Болит голова' })).status, 200);
  const [visit] = await s.rows('visits');
  assert.equal(visit.data.vi_master, nerve.id);
  const [anna] = await s.rows('clients');
  await held(s, visit.id, { bf_said: 'came', bf_paid: 'now', bf_sum: 10_000_00 });
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 10_000_00]], [['Невролог', 3_000_00]]]);

  // Одна форма: заключение и три назначения.
  await s.done(nerve, 'пишет заключение и назначения', {
    cq_done: 'Мигрень', cq_what1: 'Анализ крови', cq_kind1: 'test', cq_until1: day(20), cq_what2: 'Массаж шеи', cq_kind2: 'cure', cq_until2: day(30), cq_times2: 2, cq_what3: 'Повторный приём', cq_kind3: 'again', cq_until3: day(40),
  });
  const care = async (name: string) => (await s.rows('care_orders')).find((r) => r.data.cn_name === name)!;
  assert.deepEqual((await s.rows('care_orders')).map((r) => [r.data.cn_name, r.data.cn_times, r.data.cn_left, r.data.cn_status, r.data.cn_doctor]), [['Анализ крови', 1, 1, 'wait', nerve.id], ['Массаж шеи', 2, 2, 'wait', nerve.id], ['Повторный приём', 1, 1, 'wait', nerve.id]]);
  assert.equal((await s.rows('visits', nerve))[0].data.vi_done, 'Мигрень');
  assert.ok(![...(await s.rows('visits', desk)), ...(await s.rows('visits', owner))].some((r) => 'vi_done' in r.data));
  // На что жалуется, знают те, кто записывает, а в деньгах об этом ни слова.
  assert.deepEqual([(await s.rows('visits', desk))[0].data.vi_note, 'vi_done' in (await s.rows('visits', owner))[0].data, (await s.rows('payments'))[0].data.pm_what], ['Болит голова', false, 'Приём врача']);
  assert.ok(await closed(nerve, s, 'payments'));
  assert.ok(!('cl_phone' in (await s.rows('clients', nerve))[0].data));

  let free = 100;
  const book = async (service: string, order: string, who: Client) => {
    const time = (await s.free((await s.names('visits')).get('vi_at')!, { service, who: who.id }, desk))[free++];
    await s.start('visit_desk', { bd_client: [anna.id], bd_service: [service], bd_master: who.id, bd_order: [order], bd_at: time }, desk);
    return (await s.rows('visits')).at(-1)!;
  };
  // Анализ: накануне говорят, как подготовиться. Сдала, результат приносят в файле, врач смотрит.
  const test2 = await book(test1, (await care('Анализ крови')).id, blood);
  assert.equal((await care('Анализ крови')).data.cn_ahead, 1);
  await s.move('visits', test2.id, 'vi_at', 23);
  await s.tick();
  assert.match((await s.task(desk, 'напоминает клиенту о записи')).title, /Приходите натощак/);
  await s.done(desk, 'напоминает клиенту о записи', { br_said: 'yes' });
  await held(s, test2.id, { bf_said: 'came', bf_paid: 'none' });
  await s.done(blood, 'пишет заключение и назначения', { cq_done: 'Кровь взята' });
  assert.deepEqual([(await care('Анализ крови')).data.cn_status, (await care('Анализ крови')).data.cn_left], ['sent', 0], 'сдан, но результата ещё нет');
  const file = await s.file(desk);
  await s.start('care_ready', { cr_order: [(await care('Анализ крови')).id], cr_file: [file] }, desk);
  assert.ok(!('cn_result' in (await s.rows('care_orders', desk)).find((r) => r.data.cn_name === 'Анализ крови')!.data), 'приложить ресепшен может, а открыть потом нет');
  assert.ok(((await s.rows('care_orders', nerve)).find((r) => r.data.cn_name === 'Анализ крови')!.data.cn_result as string[]).length);
  await s.done(nerve, 'смотрит результат', { cr_said: 'see', cr_until: day(10) });
  await s.done(desk, 'звонит пациенту: результат готов');
  assert.deepEqual([(await care('Анализ крови')).data.cn_status, (await care('Приём по результату')).data.cn_until], ['done', day(10)]);

  // Массаж из двух раз: первый прошёл, на второй не записана. За три дня до срока звонят, и так до последнего раза.
  const massage = (await care('Массаж шеи')).id;
  const one = await book(rub, massage, blood);
  await held(s, one.id, { bf_said: 'came', bf_paid: 'none' });
  await s.done(blood, 'пишет заключение и назначения', { cq_done: 'Первый сеанс' });
  assert.deepEqual([(await care('Массаж шеи')).data.cn_left, (await care('Массаж шеи')).data.cn_status], [1, 'wait']);
  await s.move('care_orders', massage, 'cn_until', day(2));
  await s.tick();
  const call = 'напоминает пациенту о назначении врача';
  await s.done(desk, call, { co_said: 'later', co_day: day(1) });
  await wake(s);
  await s.done(desk, call, { co_said: 'yes' });
  const two = await book(rub, massage, blood);
  await wake(s);
  assert.deepEqual((await s.tasks(desk)).filter((x) => x.title.includes('назначении')), [], 'записана: не звонят');
  await held(s, two.id, { bf_said: 'came', bf_paid: 'none' });
  await s.done(blood, 'пишет заключение и назначения', { cq_done: 'Второй сеанс' });
  assert.equal((await care('Массаж шеи')).data.cn_status, 'done');
  await wake(s);
  assert.equal((await s.requests()).filter((r) => r.process === 'care_due').at(-1)!.result, 'Назначение выполнено');

  // От повторного приёма отказалась: врач знает и видит причину.
  await s.move('care_orders', (await care('Повторный приём')).id, 'cn_until', day(2));
  await s.tick();
  await s.done(desk, call, { co_said: 'no', co_why: 'better' });
  assert.deepEqual([(await care('Повторный приём')).data.cn_status, (await care('Повторный приём')).data.cn_why], ['no', 'better']);
  assert.ok((await s.notices(nerve)).some((x) => x.startsWith('Пациент отказался от вашего назначения')));
  assert.ok((await s.requests()).every((r) => !/Анна/.test(r.title)));
  assert.deepEqual(await s.broken(), []);
});

test('медицинский центр: со связью пациенту пишут, и врач назначает прямо со своей страницы', async () => {
  const s = await stand('clinic', ['desk', 'doctor', 'owner']);
  const { desk, doctor } = s.as;
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' }, desk);
  const line = phone();
  await s.add('care_orders', { cn_client: [anna], cn_name: 'Кардиолог', cn_kind: 'other', cn_until: day(2) }, doctor);
  const [order] = await s.rows('care_orders');
  assert.deepEqual([order.data.cn_doctor, order.data.cn_status, order.data.cn_left], [doctor.id, 'wait', 1]);
  await s.tick();
  assert.match(line.sent[0].text, /^Здравствуйте! Врач просил вас прийти до/);
  assert.ok(!/Кардиолог/.test(line.sent[0].text));
  assert.deepEqual(await s.tasks(desk), [], 'два дня ждут ответа');
  await wake(s);
  assert.equal((await s.tasks(desk)).length, 1);
  // Хороший результат: одно сообщение без подробностей.
  await s.add('care_orders', { cn_client: [anna], cn_name: 'Анализ крови', cn_kind: 'test', cn_until: day(20) }, doctor);
  await s.start('care_ready', { cr_order: [(await s.rows('care_orders'))[1].id], cr_file: [await s.file(desk)] }, desk);
  await s.done(doctor, 'смотрит результат', { cr_said: 'calm' });
  assert.equal(line.sent.at(-1)!.text, 'Здравствуйте! Ваш результат готов, забрать его можно в клинике.');
  line.off();
  assert.deepEqual([(await s.rows('care_orders'))[1].data.cn_status, (await s.rows('care_orders')).length], ['done', 2]);
  assert.deepEqual(await s.broken(), []);
});

for (const [first, second] of [['salon', 'clinic'], ['clinic', 'salon']]) test(`салон и клиника в одной системе, первой ${first}: записи одни, а после визита каждый получает своё`, async () => {
  const s = await stand(first, ['desk']);
  const p = await s.install({ templateId: second, examples: true });
  assert.ok(p.warnings.some((w) => w.text.includes('на оба бизнеса') && w.text.includes('«Визит закончен»')), 'сказано, что процессы записи стали общими');
  assert.ok(!p.warnings.some((w) => w.text.includes('Они останутся как есть')), JSON.stringify(p.warnings.filter((w) => w.kind === 'note')));
  assert.deepEqual((await s.t.sql`select 1 from config_keys where scope = 'bases' and key like 'visits%'`).length, 1);
  assert.deepEqual(await s.issues(), []);
  const { desk } = s.as;
  const [master, doctor] = [await s.person('master', 'Вера'), await s.person('doctor', 'Невролог')];
  const cut = await s.add('price_list', { sv_name: 'Мужская стрижка', sv_minutes: 30, sv_open: true, sv_price: 5_000_00, sv_share: 40, sv_who: [await card(s, master)] });
  const talk = await s.add('price_list', { sv_name: 'Приём', sv_minutes: 30, sv_open: true, sv_price: 10_000_00, sv_who: [await card(s, doctor)] });
  const at = (await s.open('visit_link', 'bk_at', { service: talk })).at(-9)!;
  for (const [service, name, tel] of [[talk, 'Анна', '1'], [cut, 'Борис', '2']] as const) assert.equal((await s.link('visit_link', { bk_name: name, bk_phone: `+7701000000${tel}`, bk_rule: true, bk_service: [service], bk_at: at })).status, 200);
  assert.deepEqual([(await s.rows('visits', doctor)).map((r) => r.data.vi_name), (await s.rows('visits', master)).map((r) => r.data.vi_name)], [['Анна'], ['Борис']]);
  const [anna, boris] = ['Анна', 'Борис'].map((name) => (list: Row[]) => list.find((r) => r.data.vi_name === name)!);
  const rows = await s.rows('visits', desk);
  // После приёма врач пишет заключение и назначает анализ, а имя пациента в задачах не звучит.
  await held(s, anna(rows).id, { bf_said: 'came', bf_paid: 'now', bf_sum: 10_000_00 });
  assert.deepEqual((await s.tasks(master)).length, 0);
  await s.done(doctor, 'пишет заключение и назначения', { cq_done: 'Мигрень', cq_what1: 'Анализ крови', cq_kind1: 'test', cq_until1: day(20) });
  assert.deepEqual([anna(await s.rows('visits', doctor)).data.vi_done, (await s.rows('care_orders')).map((r) => r.data.cn_name)], ['Мигрень', ['Анализ крови']]);
  // После стрижки врача никто не зовёт, зато мастеру начислен процент и назван день следующего визита.
  await held(s, boris(rows).id, { bf_said: 'came', bf_paid: 'now', bf_sum: 5_000_00, bf_next: day(30) });
  assert.deepEqual([(await s.tasks(doctor)).length, (await s.tasks(master)).length], [0, 0]);
  assert.deepEqual(await accrued(s), [['Вера', 2_000_00]]);
  assert.equal((await s.rows('clients')).find((r) => r.data.cl_name === 'Борис')!.data.cl_next, day(30));
  assert.deepEqual((await s.rows('payments')).map((r) => r.data.pm_what).sort(), ['Мужская стрижка', 'Приём врача']);
  // Ставят в третий раз: ни новых ролей в правилах, ни повторных слов.
  for (const templateId of ['salon', 'clinic']) { const again = await ok(s.t.admin.post('/config/plan', { templateId, publish: true })); assert.deepEqual([again.changes, again.warnings.filter((w: { kind: string }) => w.kind === 'note')], [[], []], templateId); }
  assert.deepEqual(await s.broken(), []);
});

for (const [first, second] of [['solo_practice', 'salon'], ['salon', 'solo_practice']]) test(`частный специалист и салон в одной системе, первым ${first}: у каждого своя очередь, а заметки о встрече только у специалиста`, async () => {
  const s = await stand(first, first === 'salon' ? ['desk'] : ['practitioner', 'helper']);
  const p = await s.install({ templateId: second, examples: true });
  assert.ok(p.warnings.some((w) => w.text.includes('на оба бизнеса') && w.text.includes('«Визит закончен»')));
  assert.equal(p.warnings.some((w) => w.text.includes('у каждого, кто принимает, своя очередь')), first === 'solo_practice');
  assert.deepEqual(await s.issues(), []);
  // Помощник и ресепшен делают одно и то же: второй такой роли не появляется.
  const desk = s.as.desk ?? s.as.helper;
  const self = s.as.practitioner ?? (await s.person('practitioner'));
  const master = await s.person('master', 'Вера');
  const cut = await s.add('price_list', { sv_name: 'Стрижка', sv_minutes: 60, sv_price: 5_000_00 });
  const at = (await s.free((await s.names('visits')).get('vi_at')!, { service: cut, who: master.id }, desk)).at(-1)!;
  // Двое в один час: раньше очередь была бы одна на всех.
  for (const [name, who, tel] of [['Анна', self, '1'], ['Борис', master, '2']] as const) await s.start('visit_desk', { bd_name: name, bd_phone: `+7701000000${tel}`, bd_service: [cut], bd_master: who.id, bd_at: at }, desk);
  const list = await s.rows('visits');
  assert.deepEqual(list.map((r) => r.data.vi_master), [self.id, master.id]);
  await held(s, list[0].id, { bf_said: 'came', bf_paid: 'before' }, desk);
  await s.done(self, 'записывает, о чём говорили', { pv_said: 'О работе', pv_task: 'Дневник' });
  const visit = (await s.rows('visits', self)).find((r) => r.id === list[0].id)!;
  assert.deepEqual([visit.data.pv_note, visit.data.pv_home, visit.data.pv_pack], ['О работе', 'Дневник', true]);
  await held(s, list[1].id, { bf_said: 'came', bf_paid: 'now', bf_sum: 5_000_00 }, desk);
  assert.deepEqual([(await s.tasks(self)).length, (await s.tasks(master)).length], [0, 0]);
  for (const templateId of ['salon', 'solo_practice']) { const again = await ok(s.t.admin.post('/config/plan', { templateId, publish: true })); assert.deepEqual([again.changes, again.warnings.filter((w: { kind: string }) => w.kind === 'note')], [[], []], templateId); }
  assert.deepEqual(await s.broken(), []);
});

test('процесс записи поменяли руками: второй шаблон его не трогает и говорит об этом', async () => {
  const s = await stand('salon', ['desk']);
  const id = await s.process('visit_close');
  const { def, rev } = await ok(s.t.admin.get(`/processes/${id}`));
  const mark = (d: typeof def) => d.steps.find((x: { id: string }) => x.id === 'bf_same').branches[1].steps.find((x: { id: string }) => x.id === 'bf_mark');
  mark(def).due.n = 3;
  await ok(s.t.admin.put(`/processes/${id}/draft`, { def, rev }));
  const p = await s.install({ templateId: 'clinic' });
  assert.ok(p.warnings.some((w) => w.text.includes('Они останутся как есть') && w.text.includes('«Визит закончен»')));
  assert.equal(mark((await ok(s.t.admin.get(`/processes/${id}`))).def).due.n, 3);
});

test('те же процессы по одному из каталога: процент с визита и назначение врача', async () => {
  const s = await Stand.empty();
  stands.push(s);
  for (const id of ['visit_desk', 'visit_close', 'visit_share', 'payment_in', 'care_due', 'care_ready']) await s.take(id);
  assert.deepEqual(await s.issues(), []);
  const [desk, master] = [await s.person('desk'), await s.person('master', 'Вера')];
  const doctor = await s.person('doctor', 'Врач Мария');
  const cut = await s.add('price_list', { sv_name: 'Стрижка', sv_minutes: 30, sv_share: 40 });
  const at = (await s.free((await s.names('visits')).get('vi_at')!, { service: cut, who: master.id })).at(-1)!;
  await s.start('visit_desk', { bd_name: 'Анна', bd_phone: '+77010000001', bd_service: [cut], bd_master: master.id, bd_at: at }, s.t.admin);
  await held(s, (await s.rows('visits'))[0].id, { bf_said: 'came', bf_paid: 'now', bf_sum: 5_000_00 });
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 5_000_00]], [['Вера', 2_000_00]]]);
  // Назначение без других процессов клиники: звонят, врач узнаёт об отказе.
  const [anna] = await s.rows('clients');
  await s.add('care_orders', { cn_name: 'Анализ крови', cn_client: [anna.id], cn_doctor: doctor.id, cn_kind: 'test', cn_until: day(2) });
  await s.tick();
  await s.done(desk, 'напоминает пациенту о назначении врача', { co_said: 'no', co_why: 'price' });
  assert.equal((await s.rows('care_orders'))[0].data.cn_status, 'no');
  assert.ok((await s.notices(doctor)).some((x) => x.startsWith('Пациент отказался')));
  // План лечения сам приводит с собой «Оплату частями»: без неё согласие платить по месяцам некому разложить.
  const plan = await ok(s.t.admin.post('/catalog/dental_plan/plan', {}));
  assert.deepEqual([plan.plan.problems, plan.blanks], [[], []]);
  assert.ok(plan.plan.changes.some((x: { title: string }) => x.title.includes('«Оплата частями»')));
  assert.deepEqual(await s.broken(), []);
});
