// Запись на время, когда всё идёт не по порядку: визит перенесли, ответили не то, заплатили часть, ошиблись в оплате, мастер уволился, результата нет.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import type { Client } from './helpers.ts';
import { day, ok, Stand, type Data } from './business-kit.ts';

const stands: Stand[] = [];
const stand = async (id: string, roles: string[]): Promise<Stand> => { const s = await Stand.of(id, roles, { examples: true }); stands.push(s); return s; };
after(async () => { for (const s of stands) await s.close(); });

const row = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((r) => r.id === id)!.data;
const named = async (s: Stand, name: string): Promise<string> => (await s.rows('price_list')).find((r) => r.data.sv_name === name)!.id;
const accrued = async (s: Stand): Promise<[string, number][]> => (await s.t.sql`select u.name, a.amount from accruals a join users u on u.id = a.user_id order by a.created_at`).map((r) => [r.name, Number(r.amount)]);
const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const MARK = 'отмечает, как прошёл визит';
const many = async (s: Stand, who: Client, words: string): Promise<number> => (await s.tasks(who)).filter((x) => JSON.stringify(x).toLowerCase().includes(words.toLowerCase())).length;
const marks = (s: Stand, who: Client) => many(s, who, MARK);
/** Салон: мастер Вера, маникюр за 9 000 и сорок процентов ей. */
const salon = async () => {
  const s = await stand('salon', ['desk', 'owner']);
  const vera = await s.person('master', 'Вера');
  const nails = await named(s, 'Маникюр с покрытием');
  await s.edit('price_list', nails, { sv_price: 9_000_00, sv_share: 40 });
  const visit = async (data: Data = {}) => {
    const at = (await s.open('visit_link', 'bk_at', { service: nails, who: vera.id })).at(-1)!;
    await s.start('visit_desk', { bd_name: 'Анна', bd_phone: '+77010000001', bd_service: [nails], bd_master: vera.id, bd_at: at, ...data }, s.as.desk);
    return (await s.rows('visits')).at(-1)!;
  };
  /** Час визита прошёл. */
  const past = async (id: string) => { await s.move('visits', id, 'vi_at', -2); await s.tick(); };
  return { s, vera, nails, visit, past, desk: s.as.desk, owner: s.as.owner };
};

test('визит перенесли: задача о прежнем времени уходит, о новом приходит, а доход один, даже если время потом правят', async () => {
  const { s, visit, past, desk } = await salon();
  const { id } = await visit();
  await past(id);
  assert.equal(await marks(s, desk), 1);
  // Клиентка попросила завтра: ресепшен ставит новое время в карточке, и отвечать на старую задачу уже не нужно.
  await s.edit('visits', id, { vi_at: soon(26) }, desk);
  assert.equal(await marks(s, desk), 0);
  assert.equal((await s.requests()).filter((r) => r.process === 'visit_close')[0].result, 'Запись перенесли или отменили');
  await past(id);
  await s.done(desk, MARK, { bf_said: 'came', bf_paid: 'now', bf_sum: 9_000_00 });
  assert.deepEqual([await s.money(), await accrued(s), (await row(s, 'visits', id)).vi_closed], [[['income', 9_000_00]], [['Вера', 3_600_00]], true]);
  // Время закрытого визита поправили: итог уже записан, второй раз о нём не спросят.
  await s.edit('visits', id, { vi_at: soon(-5) }, desk);
  await s.tick();
  assert.deepEqual([await marks(s, desk), (await s.money()).length], [0, 1]);
  assert.deepEqual(await s.broken(), []);
});

test('перенесли и вернули прежнее время: напоминание и вопрос об итоге приходят снова', async () => {
  const { s, visit, desk } = await salon();
  const { id } = await visit();
  const call = () => many(s, desk, 'напоминает клиенту о записи');
  const [tomorrow, later, before] = [soon(23), soon(90), soon(-2)];
  await s.edit('visits', id, { vi_at: tomorrow });
  await s.tick();
  assert.equal(await call(), 1);
  await s.edit('visits', id, { vi_at: later });
  await s.tick();
  assert.equal(await call(), 0);
  await s.edit('visits', id, { vi_at: tomorrow });
  await s.tick();
  assert.equal(await call(), 1, 'время снова то же, и напомнить о нём снова нужно');
  // Подтвердил, а потом перенёс: о новом времени напоминают тоже.
  await s.done(desk, 'напоминает клиенту о записи', { br_said: 'yes' });
  await s.edit('visits', id, { vi_at: soon(22) });
  await s.tick();
  assert.equal(await call(), 1);
  for (const at of [before, later, before]) { await s.edit('visits', id, { vi_at: at }); await s.tick(); }
  assert.equal(await marks(s, desk), 1);
  assert.deepEqual(await s.broken(), []);
});

test('ответили «Не пришёл» по ошибке: поставили «Пришёл», и деньги с долей мастера не пропали', async () => {
  const { s, visit, past, desk } = await salon();
  const { id, data } = await visit();
  const [client] = data.vi_client as string[];
  await past(id);
  await s.done(desk, MARK, { bf_said: 'missed' });
  assert.equal((await row(s, 'clients', client)).cl_why, 'Не пришёл: Маникюр с покрытием');
  await s.edit('visits', id, { vi_status: 'came' }, desk);
  assert.deepEqual([(await row(s, 'clients', client)).cl_next ?? null, (await row(s, 'clients', client)).cl_why ?? null], [null, null], 'завтра её уже не спросят, почему не пришла');
  await s.done(desk, MARK, { bf_said: 'came', bf_paid: 'now', bf_sum: 9_000_00 });
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 9_000_00]], [['Вера', 3_600_00]]]);
  assert.deepEqual(await s.broken(), []);
});

test('клиент отменил по телефону: мастер узнаёт и из напоминания, и из итога визита', async () => {
  const { s, vera, visit, past, desk } = await salon();
  const off = async () => (await s.notices(vera)).filter((x) => x.startsWith('Запись отменили')).length;
  const first = await visit();
  await s.move('visits', first.id, 'vi_at', 23);
  await s.tick();
  await s.done(desk, 'напоминает клиенту о записи', { br_said: 'no' });
  assert.deepEqual([(await row(s, 'visits', first.id)).vi_status, await off()], ['cancel', 1]);
  const second = await visit();
  await past(second.id);
  await s.done(desk, MARK, { bf_said: 'cancel' });
  assert.deepEqual([(await row(s, 'visits', second.id)).vi_status, await off()], ['cancel', 2]);
  assert.deepEqual(await s.broken(), []);
});

test('по ссылке клиент видит, что записан, а разрешение писать и «Откуда узнал» попадают в его карточку', async () => {
  const { s, vera, nails, visit, desk } = await salon();
  const at = (await s.open('visit_link', 'bk_at', { service: nails, who: vera.id }))[0];
  const r = await s.link('visit_link', { bk_name: 'Дина', bk_phone: '+77010000007', bk_service: [nails], bk_at: at, bk_rule: true, bk_from: 'social', bk_agree: true });
  assert.deepEqual([r.status, r.body.said], [200, 'Вы записаны. Ждём вас']);
  const [dina] = (await s.rows('clients')).map((x) => x.data);
  assert.deepEqual([dina.cl_from, dina.cl_agree], ['social', true]);
  // Дочь пришла с маминым телефоном, у бабушки телефона нет: у каждой своя карточка, а мама не задвоилась.
  for (const data of [{ bd_name: 'Дина', bd_phone: '+77010000007' }, { bd_name: 'Алия', bd_phone: '+77010000007' }, { bd_name: 'Роза', bd_phone: undefined }, { bd_name: 'Зоя', bd_phone: undefined }]) await visit(data);
  assert.deepEqual((await s.rows('clients')).map((x) => x.data.cl_name), ['Дина', 'Алия', 'Роза', 'Зоя']);
  assert.ok((await s.tasks(desk)).length === 0);
  assert.deepEqual(await s.broken(), []);
});

test('заплатили часть, ошиблись в сумме и внесли оплату задним числом: финансы сходятся с «Оплатами»', async () => {
  const { s, visit, past, desk, owner } = await salon();
  const { id, data } = await visit();
  await past(id);
  await s.done(desk, MARK, { bf_said: 'came', bf_paid: 'part', bf_sum: 9_000_00, bf_part: 4_000_00, bf_until: day(3) });
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_sum, r.data.pm_status, r.data.pm_until ?? null]), [[4_000_00, 'paid', null], [5_000_00, 'wait', day(3)]]);
  assert.deepEqual([await s.money(), await accrued(s)], [[['income', 4_000_00]], [['Вера', 3_600_00]]], 'доля считается со всей работы');
  // Срок остатка прошёл, клиент снова принёс часть: она в доходе, а ждут уже меньше и до новой даты.
  await s.move('payments', (await s.rows('payments'))[1].id, 'pm_until', day(-2));
  await s.tick();
  await s.done(desk, 'узнаёт, когда придёт оплата', { pl_said: 'part', pl_part: 2_000_00, pl_day: day(6) });
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_sum, r.data.pm_status, r.data.pm_until ?? null]), [[4_000_00, 'paid', null], [3_000_00, 'wait', day(6)], [2_000_00, 'paid', null]]);
  // Остаток принесли позавчера, а отметили сегодня: доход стоит тем днём, когда заплатили.
  const rest = (await s.rows('payments'))[1];
  await s.edit('payments', rest.id, { pm_status: 'paid', pm_paid: day(-2) }, desk);
  const days = async () => (await s.t.sql<{ day: string }[]>`select to_char(date, 'YYYY-MM-DD') as day from operations where cancelled_at is null order by no`).map((x) => x.day);
  assert.deepEqual([await s.money(), (await days())[2]], [[['income', 4_000_00], ['income', 2_000_00], ['income', 3_000_00]], day(-2)]);
  // Вписали не ту сумму: управляющий узнаёт, что и на что исправить. Второй раз сам доход не пишется.
  await s.edit('payments', rest.id, { pm_sum: 2_500_00 }, desk);
  assert.match(JSON.stringify(await s.task(owner, 'исправляет доход')), /3.000.*2.500/);
  await s.done(owner, 'исправляет доход', { pf_done: true });
  assert.deepEqual([(await row(s, 'payments', rest.id)).pm_booked, (await s.money()).length], [2_500_00, 3]);
  // Деньги вернули: то же самое, а отметка о доходе снята.
  await s.edit('payments', rest.id, { pm_status: 'cancel' }, desk);
  await s.done(owner, 'исправляет доход', { pf_done: true });
  assert.equal((await row(s, 'payments', rest.id)).pm_booked ?? null, null);
  // Сумма ноль: оплачивать нечего, и процесс на ней не встаёт.
  await s.add('payments', { pm_what: 'Подарок', pm_client: data.vi_client, pm_sum: 0, pm_status: 'paid' }, desk);
  assert.deepEqual([(await s.money()).length, await s.broken()], [3, []]);
});

test('мастер уволился: о записях к нему узнают, а за визит начисляют тому, кто принял', async () => {
  const { s, vera, visit, past, desk, owner } = await salon();
  const nina = await s.t.user({ roles: ['master'], name: 'Нина' });
  const { id } = await visit();
  const work = await ok(s.t.admin.get(`/users/${vera.id}/work`));
  assert.deepEqual(work.ahead.map((x: { name: string; n: number }) => [x.name, x.n]), [['Записи', 1]]);
  await ok(s.t.admin.post(`/users/${vera.id}/dismiss`, {}));
  await s.rest();
  for (const who of [desk, owner]) assert.equal((await s.notices(who)).filter((x) => x.includes('Вера') && x.includes('«Записи»')).length, 1);
  assert.equal((await s.notices(nina)).filter((x) => x.includes('Вера')).length, 0);
  await past(id);
  await s.done(desk, MARK, { bf_said: 'came', bf_paid: 'now', bf_sum: 9_000_00 });
  assert.deepEqual(await accrued(s), [], 'уволенному само ничего не начисляется');
  await s.done(owner, 'решает, кому начислить', { bs_to: nina.id });
  assert.deepEqual([await accrued(s), await s.broken()], [[['Нина', 3_600_00]], []]);
});

test('стоматология: этап на два приёма второй раз целиком не берут, а заключение управляющий не прочтёт и через заявку', async () => {
  const s = await stand('dentistry', ['desk', 'owner']);
  const { desk, owner } = s.as;
  const doctor = await s.person('doctor', 'Врач Мария');
  const ache = await named(s, 'Лечение кариеса');
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' }, desk);
  const plan = await s.add('treatment_plans', { tp_name: 'Лечение', tp_client: [anna], tp_doctor: doctor.id, tp_status: 'go' }, doctor);
  const stage = await s.add('treatment_stages', { ts_plan: [plan], ts_client: [anna], ts_name: 'Канал', ts_sum: 20_000_00 }, doctor);
  const times = await s.free((await s.names('visits')).get('vi_at')!, { service: ache, who: doctor.id }, desk);
  const seen: string[] = [];
  for (const [n, sum] of [[0, 12_000_00], [1, 8_000_00]] as const) {
    await s.start('visit_desk', { bd_client: [anna], bd_service: [ache], bd_master: doctor.id, bd_stage: [stage], bd_at: times.at(-1 - n * 8)! }, desk);
    const visit = (await s.rows('visits')).at(-1)!;
    await s.move('visits', visit.id, 'vi_at', -2);
    await s.tick();
    const { id } = await s.task(desk, MARK);
    seen.push(JSON.stringify(await ok(desk.get(`/tasks/${id}`))));
    await s.done(desk, MARK, { bf_said: 'came', bf_paid: 'now', bf_sum: sum });
    await s.done(doctor, 'записывает, что сделано на приёме', { tq_done: 'Тайна врача', tq_more: n === 0 });
  }
  assert.ok(seen[0].includes('2000000') && seen[1].includes('800000'), 'на втором приёме подставлен остаток');
  assert.equal((await row(s, 'treatment_stages', stage)).ts_paid, 20_000_00);
  for (const r of (await s.requests()).filter((x) => x.process === 'visit_close')) {
    const mine = JSON.stringify(await ok(doctor.get(`/requests/${r.id}`)));
    assert.ok(mine.includes('Тайна врача'), 'своё врач перечитает');
    for (const who of [desk, owner]) assert.ok(!JSON.stringify((await who.get(`/requests/${r.id}`)).body).includes('Тайна врача'));
  }
  assert.deepEqual(await s.broken(), []);
});

test('медицинский центр: анализ сдан, а результата нет. Ресепшен узнаёт, где он, пока его не приложили', async () => {
  const s = await stand('clinic', ['desk', 'doctor', 'owner']);
  const { desk, doctor } = s.as;
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' }, desk);
  const order = (name: string) => s.add('care_orders', { cn_name: name, cn_client: [anna], cn_doctor: doctor.id, cn_kind: 'test', cn_until: day(20), cn_times: 1, cn_status: 'sent' }, doctor);
  const ASK = 'узнаёт, где результат анализа';
  const first = await order('Кровь');
  assert.deepEqual(await s.tasks(desk), []);
  await s.skip();
  assert.ok(!JSON.stringify(await s.task(desk, ASK)).includes('Анна'));
  await s.done(desk, ASK, { cw_said: 'wait', cw_day: day(2) });
  assert.deepEqual(await s.tasks(desk), []);
  await s.skip();
  // Результат пришёл: задача закрылась сама, врачу есть что смотреть.
  await s.start('care_ready', { cr_order: [first], cr_file: [await s.file(desk)] }, desk);
  assert.equal(await many(s, desk, ASK), 0);
  await s.done(doctor, 'смотрит результат', { cr_said: 'calm' });
  await s.done(desk, 'звонит пациенту: результат готов');
  // Пробирку потеряли: врач узнаёт.
  const second = await order('Моча');
  await s.skip();
  await s.done(desk, ASK, { cw_said: 'no' });
  assert.equal((await row(s, 'care_orders', second)).cn_status, 'no');
  assert.ok((await s.notices(doctor)).some((x) => x.startsWith('Результата по вашему назначению не будет')));
  assert.deepEqual(await s.broken(), []);
});

test('у каждого шаблона записи на первом экране написано, с чего начать', () => {
  for (const id of ['solo_practice', 'salon', 'dentistry', 'clinic', 'vet', 'fitness', 'school', 'online_school']) assert.match(JSON.stringify(BUILTIN.find((b) => b.id === id)!.parts()), /# (С чего начать|Where to start)/, id);
});
