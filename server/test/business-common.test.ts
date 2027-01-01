// Общие процессы и образцовый шаблон «Частный специалист»: настоящие заявки под людьми нужных ролей, от начала до конца.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { FieldDef } from '@crm/shared/fields';
import { recipe, tuned } from '../src/modules/config/recipes/book.ts';
import { leadBase, leads, salesRecipes } from '../src/modules/config/recipes/sales.ts';
import { onDate } from '../src/modules/config/recipes/steps.ts';
import { clientBase, CLIENTS, clients, kinds, roles } from '../src/modules/config/templates/common.ts';
import { base, CORE, lead, process, role, toDoc, work } from '../src/modules/config/templates/kit.ts';
import { choice, field, must, record, ref, val, when } from '../src/seed/processes.ts';
import { day, ok, phone, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const keep = async (s: Promise<Stand>): Promise<Stand> => { const x = await s; stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });

const solo = (examples = true) => keep(Stand.of('solo_practice', ['practitioner', 'helper'], { examples }));
const LINK = { bk_name: 'Анна Петрова', bk_phone: '+77010000001', bk_email: 'anna@client.test', bk_note: 'Плохо сплю', bk_rule: true };
const service = async (s: Stand, name: string) => (await s.rows('price_list')).find((r) => r.data.sv_name === name)!.id;

test('частный специалист: от записи по ссылке до оплаты, помощник не видит лишнего', async () => {
  const s = await solo();
  const { practitioner: me, helper } = s.as;
  assert.deepEqual(await s.issues(), []);
  const talk = await service(s, 'Консультация');
  // Клиент видит только своё: свободное время по длине услуги.
  const times = await s.open('visit_link', 'bk_at', { service: talk });
  assert.ok(times.length > 5);
  assert.notEqual((await s.link('visit_link', { ...LINK, bk_service: [talk], bk_at: times[0], bk_rule: false })).status, 200, 'без согласия с правилом отмены не записаться');
  assert.equal((await s.link('visit_link', { ...LINK, bk_service: [talk], bk_at: times[0] })).status, 200);
  assert.notEqual((await s.link('visit_link', { ...LINK, bk_name: 'Другой', bk_phone: '+77010000002', bk_service: [talk], bk_at: times[0] })).status, 200, 'двое на одно время не запишутся');
  const [visit] = await s.rows('visits');
  const [client] = await s.rows('clients');
  assert.deepEqual([visit.data.vi_status, visit.data.vi_client, visit.data.vi_note, client.data.cl_phone], ['wait', [client.id], 'Плохо сплю', '+77010000001']);
  // О новой записи узнаёт тот, кто принимает, и имени в уведомлении нет.
  assert.equal((await s.notices(me)).filter((x) => x.startsWith('Новая запись')).length, 1);
  assert.ok((await s.notices(me)).every((x) => !x.includes('Анна')));

  // Помощник видит, кто и когда придёт, но не видит, с чем: ни в базе, ни в заявке.
  const [seen] = await s.rows('visits', helper);
  assert.deepEqual([seen.data.vi_name, 'vi_note' in seen.data], ['Анна Петрова', false]);
  const [request] = await s.requests();
  assert.notEqual((await helper.get(`/requests/${request.id}`)).status, 200);
  assert.notEqual((await helper.post(`/bases/${await s.base('payments')}/query`, {})).status, 200);
  await s.edit('clients', client.id, { pv_ask: 'Тревога' }, me);
  assert.ok(!('pv_ask' in (await s.rows('clients', helper))[0].data));
  assert.equal((await s.rows('clients', me))[0].data.pv_ask, 'Тревога');

  // Завтра встреча, а писать пока некуда: помощник получает задачу позвонить.
  await s.move('visits', visit.id, 'vi_at', 23);
  await s.tick();
  await s.done(helper, 'напоминает клиенту о записи', { br_said: 'yes' });
  assert.equal((await s.rows('visits'))[0].data.vi_status, 'sure');
  // Час после начала: специалист отмечает, что было. Оплата сразу, доход один.
  await s.move('visits', visit.id, 'vi_at', -2);
  await s.tick();
  assert.deepEqual(await s.tasks(helper), []);
  await s.done(me, 'отмечает, как прошёл визит', { bf_said: 'came', bf_paid: 'now', bf_sum: 5_000_00, pv_said: 'Сон и работа', pv_task: 'Дневник сна' });
  const [held] = await s.rows('visits');
  assert.deepEqual([held.data.vi_status, held.data.pv_note, held.data.pv_home], ['came', 'Сон и работа', 'Дневник сна']);
  assert.equal((await s.rows('clients'))[0].data.cl_last, day(0));
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum, r.data.pm_status]), [['Консультация', 5_000_00, 'paid']]);
  assert.deepEqual(await s.money(), [['income', 5_000_00]]);
  const [after] = await s.rows('visits', helper);
  assert.ok(!['pv_note', 'pv_home', 'vi_note'].some((k) => k in after.data));
  assert.deepEqual(await s.broken(), []);
});

test('частный специалист: встречи вперёд, неявка, отмена и долг', async () => {
  const s = await solo();
  const { practitioner: me, helper } = s.as;
  const one = await service(s, 'Индивидуальное занятие');
  const book = async (data: object, who = me) => {
    const field = (await s.t.sql`select 1`) && 'bd_at';
    const [at] = await s.open('visit_link', 'bk_at', { service: one });
    await s.start('visit_desk', { bd_service: [one], [field]: at, ...data }, who);
    return (await s.rows('visits')).at(-1)!.id;
  };
  const held = async (id: string, data: object) => { await s.move('visits', id, 'vi_at', -2); await s.tick(); await s.done(me, 'отмечает, как прошёл визит', data as never); };
  // Помощник записывает того, кто позвонил. Второй раз тот же телефон второго клиента не заводит.
  const first = await book({ bd_name: 'Олег', bd_phone: '+77010000005' }, helper);
  const [client] = await s.rows('clients');
  await s.add('payments', { pm_client: [client.id], pm_what: 'Две встречи вперёд', pm_sum: 10_000_00, pv_count: 2, pm_status: 'paid' }, me);
  const left = async () => { const { data } = (await s.rows('clients', me)).find((r) => r.id === client.id)!; return [data.pv_paid, data.pv_used, data.pv_left].map(Number); };
  assert.deepEqual(await left(), [2, 0, 2]);
  await held(first, { bf_said: 'came', bf_paid: 'before' });
  assert.deepEqual(await left(), [2, 1, 1]);
  assert.ok(!(await s.notices(me)).some((x) => x.startsWith('Это была последняя')));
  // Не пришёл, и по правилу встреча списывается: оплаченные закончились.
  const second = await book({ bd_name: 'Олег', bd_phone: '+77010000005' });
  assert.equal((await s.rows('clients')).length, 1);
  await held(second, { bf_said: 'missed', pv_burn: true });
  assert.deepEqual(await left(), [2, 2, 0]);
  // Доход записан один раз, при оплате вперёд.
  assert.deepEqual(await s.money(), [['income', 10_000_00]]);

  // Отмена: время снова свободно, а когда была встреча, видно.
  const third = await book({ bd_client: [client.id] });
  const at = (await s.rows('visits')).find((r) => r.id === third)!.data.vi_at;
  assert.ok(!(await s.open('visit_link', 'bk_at', { service: one })).includes(at));
  await s.edit('visits', third, { vi_status: 'cancel' }, helper);
  const off = (await s.rows('visits')).find((r) => r.id === third)!.data;
  assert.deepEqual([off.vi_at ?? null, off.vi_was], [null, at]);
  assert.ok((await s.open('visit_link', 'bk_at', { service: one })).includes(at));

  // Оплатит позже: срок прошёл, помощник узнаёт, когда заплатят. Заплатил: доход один.
  const fourth = await book({ bd_client: [client.id] });
  await held(fourth, { bf_said: 'came', bf_paid: 'later', bf_sum: 5_000_00, bf_until: day(1) });
  const debt = (await s.rows('payments')).at(-1)!;
  assert.deepEqual([debt.data.pm_status, debt.data.pm_until], ['wait', day(1)]);
  await s.move('payments', debt.id, 'pm_until', day(-2));
  await s.tick();
  const call = await s.task(helper, 'узнаёт, когда придёт оплата');
  assert.ok(JSON.stringify(call).includes('Олег'), 'видно, кому звонить');
  await s.done(helper, 'узнаёт, когда придёт оплата', { pl_said: 'promise', pl_day: day(-1) });
  await s.tick();
  await s.done(helper, 'узнаёт, когда придёт оплата', { pl_said: 'paid' });
  assert.deepEqual(await s.money(), [['income', 10_000_00], ['income', 5_000_00]]);

  // Три недели тишины: специалист узнаёт, что клиент пропал. Кто уже записан, того не зовут.
  await s.move('clients', client.id, 'cl_last', day(-21));
  const next = await book({ bd_client: [client.id] });
  assert.equal((await s.rows('clients'))[0].data.cl_booked, 1);
  await s.tick();
  assert.deepEqual((await s.requests()).filter((r) => r.process === 'client_back'), []);
  await s.edit('visits', next, { vi_status: 'cancel' }, helper);
  await s.tick();
  assert.deepEqual((await s.requests()).filter((r) => r.process === 'client_back').map((r) => r.title), ['Клиент давно не был'], 'имени в названии нет');
  await s.done(me, 'зовёт клиента, который давно не был: Олег', { cbc_said: 'no' });
  assert.deepEqual(await s.broken(), []);
});

test('частный специалист без помощника и без других людей: всё приходит ему самому', async () => {
  const s = await keep(Stand.of('solo_practice', [], { examples: true }));
  const me = s.t.admin;
  const talk = await service(s, 'Консультация');
  const [at] = await s.open('visit_link', 'bk_at', { service: talk });
  assert.equal((await s.link('visit_link', { ...LINK, bk_service: [talk], bk_at: at })).status, 200);
  assert.ok((await s.notices(me)).some((x) => x.startsWith('Новая запись')));
  const [visit] = await s.rows('visits');
  await s.move('visits', visit.id, 'vi_at', 23);
  await s.tick();
  await s.done(me, 'напоминает клиенту о записи', { br_said: 'yes' });
  await s.move('visits', visit.id, 'vi_at', -2);
  await s.tick();
  await s.done(me, 'отмечает, как прошёл визит', { bf_said: 'came', bf_paid: 'now', bf_sum: 5_000_00 });
  assert.deepEqual(await s.money(), [['income', 5_000_00]]);
  // На главной те же встречи и оплаты, что и у специалиста.
  assert.ok(JSON.stringify(await ok(me.get('/sections'))).includes('Моя практика'));
  assert.deepEqual(await s.broken(), []);
});

// ——— Процессы из каталога, по одному, на пустой системе ———

/** Что ни день, человек роли делает ровно свою задачу. Все процессы записи берут одни и те же базы. */
test('запись к мастеру: ссылка, звонок, напоминание, неявка, отмена и повторный визит', async () => {
  const s = await keep(Stand.empty());
  for (const id of ['visit_desk', 'visit_link', 'visit_remind', 'visit_close', 'visit_missed', 'visit_cancel', 'visit_again', 'payment_in']) await s.take(id);
  assert.deepEqual(await s.issues(), []);
  assert.equal((await s.t.sql`select 1 from config_keys where scope = 'bases' and key like 'visits%'`).length, 1, 'второй раз ту же базу каталог не заводит');
  const desk = await s.person('desk');
  const master = await s.person('master', 'Вера');
  const other = await s.t.user({ roles: ['master'], name: 'Олег' });
  const cut = await s.add('price_list', { sv_name: 'Стрижка', sv_minutes: 30, sv_price: 3_000_00, sv_open: true });
  const hidden = await s.add('price_list', { sv_name: 'Для своих', sv_minutes: 30 });
  // Подальше: иначе напоминание о завтрашней записи пришло бы раньше, чем его ждут здесь.
  const far = (await s.open('visit_link', 'bk_at', { service: cut, who: master.id })).at(-1)!;
  assert.notEqual((await s.link('visit_link', { bk_name: 'А', bk_phone: '+77010000009', bk_service: [hidden], bk_at: far })).status, 200, 'скрытую услугу по ссылке не взять');
  const client = { bk_name: 'Анна', bk_phone: '+77010000001', bk_service: [cut] };
  assert.equal((await s.link('visit_link', { ...client, bk_master: master.id, bk_at: far })).status, 200);
  assert.ok((await s.notices(master)).some((x) => x.includes('Стрижка')), 'узнаёт мастер, к которому записались');
  assert.ok(!(await s.notices(other)).some((x) => x.includes('Стрижка')));
  // К одному занято, к другому на то же время свободно. Мастера не выбрали: система сама нашла свободного.
  assert.equal((await s.link('visit_link', { ...client, bk_at: far })).status, 200);
  const [first, second] = await s.rows('visits');
  assert.deepEqual([first.data.vi_master, second.data.vi_master], [master.id, other.id]);
  assert.equal((await s.rows('clients')).length, 1);

  // Напоминание без связи: звонит ресепшен. Не придёт: время свободно.
  await s.move('visits', first.id, 'vi_at', 23);
  await s.tick();
  await s.done(desk, 'напоминает клиенту о записи: Анна', { br_said: 'no' });
  assert.deepEqual([(await s.rows('visits'))[0].data.vi_status, (await s.rows('visits'))[0].data.vi_at ?? null], ['cancel', null]);
  // Со связью клиенту приходит сообщение, и задачи нет.
  const line = phone();
  await s.move('visits', second.id, 'vi_at', 23);
  await s.tick();
  assert.deepEqual(line.sent.map((x) => [x.to, x.text.startsWith('Здравствуйте! Напоминаем о записи')]), [['77010000001', true]]);
  assert.deepEqual(await s.tasks(desk), []);

  // Пришёл и заплатил. Звать снова через месяц: сообщение без согласия не уходит, звонит ресепшен.
  await s.move('visits', second.id, 'vi_at', -2);
  await s.tick();
  await s.done(desk, 'отмечает, как прошёл визит', { bf_said: 'came', bf_paid: 'now', bf_sum: 3_000_00, bf_next: day(30) });
  assert.deepEqual(await s.money(), [['income', 3_000_00]]);
  const [card] = await s.rows('clients');
  assert.deepEqual([card.data.cl_last, card.data.cl_next, card.data.cl_why], [day(0), day(30), 'Стрижка']);
  await s.move('clients', card.id, 'cl_next', day(-1));
  await s.tick();
  assert.deepEqual(line.sent.slice(1), []);
  await s.done(desk, 'зовёт на следующий визит: Анна. Стрижка', { bac_said: 'later', bac_day: day(0) });
  // «Позже» сегодняшним днём это завтра: сегодня его уже звали, и второй раз тот же день не сработал бы.
  assert.equal((await s.rows('clients'))[0].data.cl_next, day(1));
  await s.edit('clients', card.id, { cl_agree: true });
  await s.move('clients', card.id, 'cl_next', day(0));
  await s.tick();
  if (line.sent.length === 1) { await s.move('clients', card.id, 'cl_next', day(-2)); await s.tick(); }
  assert.match(line.sent[1].text, /^Здравствуйте! Вы просили напомнить/);
  assert.equal((await s.rows('clients'))[0].data.cl_next ?? null, null, 'позвали, и день больше не висит');

  // Не пришёл: завтра звонят. Просил позже: день стоит в карточке.
  line.off();
  await s.edit('clients', card.id, { cl_agree: false });
  await s.start('visit_desk', { bd_client: [card.id], bd_service: [cut], bd_master: master.id, bd_at: (await s.open('visit_link', 'bk_at', { service: cut, who: master.id }))[0] }, desk);
  const third = (await s.rows('visits'))[2];
  assert.equal(third.data.vi_name, 'Анна');
  // День звать снова наступил, а он уже записался сам.
  await s.move('clients', card.id, 'cl_next', day(-1));
  await s.tick();
  assert.deepEqual(await s.tasks(desk), []);
  await s.edit('visits', third.id, { vi_status: 'missed' }, s.t.admin);
  await s.done(desk, 'узнаёт, что случилось', { bm_said: 'later', bm_day: day(7) });
  assert.equal((await s.rows('clients'))[0].data.cl_next, day(7));
  // Мастер узнаёт, что клиент отменил.
  await s.start('visit_desk', { bd_client: [card.id], bd_service: [cut], bd_master: master.id, bd_at: (await s.open('visit_link', 'bk_at', { service: cut, who: master.id }))[1] }, desk);
  await s.edit('visits', (await s.rows('visits'))[3].id, { vi_status: 'cancel' });
  assert.ok((await s.notices(master)).some((x) => x.startsWith('Запись отменили: Анна')));
  assert.deepEqual(await s.broken(), []);
});
/** Ожидание закончилось: наступил день, когда заявка продолжается сама. */
const wake = async (s: Stand) => { await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null and isfinite(fire_at) and kind = 'time'`; await s.t.settle(); await s.t.settle(); };
const inWork = async (s: Stand): Promise<{ from: Date; due: Date }> => (await s.t.sql`select created_at as from, due_at as due from tasks where status = 'open' order by created_at desc limit 1`)[0] as never;

test('новая заявка: час рабочего времени, не дозвонились, просили позже, зависла, стал клиентом', async () => {
  const s = await keep(Stand.empty());
  for (const id of ['lead_new', 'lead_stuck']) await s.take(id);
  const manager = await s.person('manager');
  assert.equal((await s.link('lead_new', { ln_name: 'Иван', ln_phone: '+77010000001', ln_want: 'Ремонт кухни' })).status, 200);
  const { from, due } = await inWork(s);
  assert.ok(due.getTime() - from.getTime() >= 3_600_000 - 1000, 'на ответ есть целый рабочий час');
  const [lead] = await s.rows('leads');
  assert.deepEqual([lead.data.ld_status, lead.data.ld_who], ['new', manager.id], 'у заявки сразу есть ответственный');
  await s.done(manager, 'связывается с человеком: Иван', { ln_said: 'none' });
  assert.deepEqual(await s.tasks(manager), []);
  await wake(s);
  await s.done(manager, 'связывается с человеком: Иван', { ln_said: 'later', ln_day: day(2) });
  assert.deepEqual([(await s.rows('leads'))[0].data.ld_status, (await s.rows('leads'))[0].data.ld_again], ['talk', day(2)]);
  await wake(s);
  // День наступил: он в карточке больше не стоит, поэтому «зависла» не сработает зря.
  assert.equal((await s.rows('leads'))[0].data.ld_again ?? null, null);
  await s.done(manager, 'связывается с человеком: Иван', { ln_said: 'won' });
  assert.deepEqual((await s.rows('clients')).map((r) => [r.data.cl_name, r.data.cl_note]), [['Иван', 'Ремонт кухни']]);
  assert.equal((await s.rows('leads'))[0].data.ld_status, 'won');

  // Зависшая: день прошёл, а заявка открыта. Спрашивают того, кто её ведёт.
  const other = await s.t.user({ roles: ['manager'], name: 'Второй' });
  const stuck = await s.add('leads', { ld_name: 'Пётр', ld_phone: '+77010000002', ld_status: 'talk', ld_who: other.id, ld_again: day(-2) });
  await s.tick();
  assert.deepEqual(await s.tasks(manager), []);
  await s.done(other, 'решает, что с заявкой: Пётр', { lk_said: 'talk', lk_day: day(-1) });
  await s.tick();
  await s.done(other, 'решает, что с заявкой: Пётр', { lk_said: 'lost', lk_why: 'Дорого' });
  await s.tick();
  assert.deepEqual(await s.tasks(other), []);
  const lost = (await s.rows('leads')).find((r) => r.id === stuck)!.data;
  assert.deepEqual([lost.ld_status, lost.ld_why, lost.ld_again ?? null], ['lost', 'Дорого', null]);
  assert.deepEqual(await s.broken(), []);
});

test('оплаты: частями, напоминание, просрочка и доход ровно по числу платежей', async () => {
  const s = await keep(Stand.empty());
  for (const id of ['payment_parts', 'payment_remind', 'payment_late', 'payment_in']) await s.take(id);
  const [manager, owner] = [await s.person('manager'), await s.person('owner')];
  await s.t.sql`insert into user_roles (user_id, role_id) select ${s.t.admin.id}, id from roles where key = 'manager' on conflict do nothing`;
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' });
  // 1000 за три раза ровно не делится: лишняя копейка попадает в один из платежей, а вместе выходит ровно остаток.
  await s.start('payment_parts', { pp_client: [anna], pp_what: 'Курс', pp_total: 1_300_00, pp_first: 300_00, pp_count: 3, pp_day: day(3) }, s.t.admin);
  const parts = await s.rows('payments');
  assert.deepEqual(parts.map((r) => [r.data.pm_what, r.data.pm_sum, r.data.pm_status]), [['Курс: первый взнос', 300_00, 'paid'], ['Курс: 1 из 3', 333_33, 'wait'], ['Курс: 2 из 3', 333_34, 'wait'], ['Курс: 3 из 3', 333_33, 'wait']]);
  assert.deepEqual([parts[1].data.pm_until, parts[2].data.pm_until > parts[1].data.pm_until, parts[3].data.pm_until > parts[2].data.pm_until], [day(3), true, true]);
  assert.deepEqual(await s.money(), [['income', 300_00]]);
  // Взнос больше суммы: ничего не создано, и видно почему.
  await s.start('payment_parts', { pp_client: [anna], pp_what: 'Ошибка', pp_total: 100_00, pp_first: 200_00, pp_count: 1, pp_day: day(3) }, s.t.admin);
  assert.match((await s.requests()).find((r) => r.title.includes('Ошибка'))!.result!, /меньше всей суммы/);
  assert.equal((await s.rows('payments')).length, 4);

  // За три дня до срока. Писать некуда: звонит менеджер, и видно, кому и сколько.
  await s.tick();
  assert.match(JSON.stringify(await s.task(manager, 'напоминает об оплате')), /Анна, Курс: 1 из 3/);
  await s.done(manager, 'напоминает об оплате', { pn_note: 'Помнит' });
  const line = phone();
  await s.move('payments', parts[2].id, 'pm_until', day(2));
  await s.tick();
  assert.match(line.sent[0].text, /^Здравствуйте! Напоминаем об оплате: Курс: 2 из 3/);
  line.off();
  // Срок прошёл. Отказ: решает управляющий, доход не записан.
  await s.move('payments', parts[1].id, 'pm_until', day(-2));
  await s.tick();
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
  await s.done(owner, 'решает, что с долгом', { pl_plan: 'wait', pl_next: day(2) });
  assert.equal((await s.rows('payments'))[1].data.pm_status, 'wait');
  await s.edit('payments', parts[2].id, { pm_status: 'paid' });
  assert.deepEqual(await s.money(), [['income', 300_00], ['income', 333_34]]);
  assert.deepEqual(await s.broken(), []);
});

test('согласование расхода: отказ денег не трогает, согласие записывает расход один раз', async () => {
  const s = await keep(Stand.empty());
  await s.take('payment_ok');
  const [owner, accountant] = [await s.person('owner'), await s.person('accountant')];
  for (const yes of [false, true]) { await s.start('payment_ok', { po_sum: 700_00, po_what: 'Аренда' }, s.t.admin); await s.decide(owner, 'согласует платёж', yes); }
  await s.done(accountant, 'оплачивает и прикладывает');
  assert.deepEqual(await s.money(), [['expense', 700_00]]);
});

test('отзыв просят у каждого, а недовольный попадает к управляющему', async () => {
  const s = await keep(Stand.empty());
  for (const id of ['review_ask', 'client_back']) await s.take(id);
  const [manager, owner] = [await s.person('manager'), await s.person('owner')];
  await s.t.sql`insert into user_roles (user_id, role_id) select ${s.t.admin.id}, id from roles where key = 'manager' on conflict do nothing`;
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' });
  await s.start('review_ask', { ra_client: [anna], ra_what: 'Стрижка' }, s.t.admin);
  assert.deepEqual(await s.tasks(manager), [], 'сразу после работы не спрашивают');
  await wake(s);
  assert.ok((await s.notices(manager)).some((x) => x.includes('Анна написать некуда')));
  await s.done(manager, 'всё ли понравилось клиенту Анна', { ra_mark: 'bad', ra_text: 'Долго ждала' });
  await s.done(owner, 'разбирается с жалобой клиента Анна', { ra_done: 'Скидка' });
  assert.deepEqual((await s.rows('reviews')).map((r) => [r.data.rw_mark, r.data.rw_text, r.data.rw_fixed]), [['bad', 'Долго ждала', 'Скидка']]);
  // Связь есть, но клиент промолчал: заявка тихо закончилась, никто не дёргается.
  const line = phone();
  await s.start('review_ask', { ra_client: [anna], ra_what: 'Укладка' }, s.t.admin);
  await wake(s);
  assert.match(line.sent[0].text, /Укладка.+Будем рады и отзыву/);
  assert.deepEqual(await s.tasks(manager), []);
  await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null`;
  await s.t.settle(); await s.t.settle();
  assert.equal((await s.requests()).at(-1)!.result, 'Клиент не ответил');
  line.off();

  // Давний клиент: звонят. Кого уже ждут в назначенный день, того не трогают.
  const pete = await s.add('clients', { cl_name: 'Пётр', cl_phone: '+77010000003', cl_last: day(-61) });
  await s.add('clients', { cl_name: 'Мария', cl_phone: '+77010000004', cl_last: day(-61), cl_next: day(5) });
  await s.tick();
  // Просит позже: заявка сама дождётся дня и спросит снова, отдельный процесс для этого не нужен.
  await s.done(manager, 'зовёт клиента, который давно не был: Пётр', { cbc_said: 'later', cbc_day: day(9) });
  assert.deepEqual(await s.tasks(manager), []);
  await wake(s);
  await s.done(manager, 'зовёт клиента, который давно не был: Пётр', { cbc_said: 'later', cbc_day: day(9) });
  // А пришёл раньше сам: второй раз не звонят.
  await s.t.sql`update rows set data = jsonb_set(data, ${[(await s.names('clients')).get('cl_last')!]}, to_jsonb(${day(0)}::text)) where id = ${pete}`;
  await wake(s);
  assert.deepEqual([await s.tasks(manager), (await s.requests()).at(-1)!.result], [[], 'Клиент пришёл сам']);
  await s.edit('clients', pete, { cl_agree: true });
  assert.deepEqual(await s.broken(), []);
});

test('жалоба: у неё есть ответственный, клиент получает ответ, недовольный доходит до управляющего', async () => {
  const s = await keep(Stand.empty());
  await s.take('complaint');
  const [manager, owner] = [await s.person('manager'), await s.person('owner')];
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' });
  const cards = async () => (await s.rows('complaints')).map((r) => [r.data.cp_status, r.data.cp_why, r.data.cp_answer]);
  await s.start('complaint', { cm_client: [anna], cm_what: 'Опоздали на два часа' }, manager);
  assert.deepEqual(await cards(), [['new', undefined, undefined]]);
  await s.done(manager, 'разбирается и решает', { cm_why: 'time', cm_answer: 'Вернём половину' });
  await s.done(manager, 'звонит клиенту Анна и рассказывает');
  await s.done(manager, 'доволен ли клиент', { cm_good: 'no' });
  await s.done(owner, 'решает, что делать с клиентом Анна', { cm_last: 'Вернули всё' });
  assert.deepEqual(await cards(), [['done', 'time', 'Вернули всё']]);
  const line = phone();
  await s.start('complaint', { cm_client: [anna], cm_what: 'Грубо ответили' }, manager);
  await s.done(manager, 'разбирается и решает', { cm_why: 'people', cm_answer: 'Извинились' });
  assert.deepEqual(line.sent.map((x) => x.text), ['Здравствуйте! Мы разобрались с вашим обращением. Извинились']);
  await s.done(manager, 'доволен ли клиент', { cm_good: 'yes' });
  line.off();
  assert.deepEqual(await s.broken(), []);
});

test('отпуск: согласовали, и он уже отмечен; отменили, и человек снова на работе', async () => {
  const s = await keep(Stand.empty());
  for (const id of ['day_off', 'day_back']) await s.take(id);
  const owner = await s.person('owner');
  const [vera, oleg] = [await s.t.user({ roles: ['owner'], name: 'Вера' }), await s.t.user({ roles: ['owner'], name: 'Олег' })];
  const away = async () => (await s.t.sql`select away_from::text as from, away_until::text as until, substitute_id as instead from users where id = ${vera.id}`)[0];
  const ask = (from: string, to: string) => s.start('day_off', { vc_kind: 'rest', vc_from: from, vc_to: to, vc_instead: oleg.id }, vera);
  await ask(day(3), day(1));
  assert.match((await s.requests())[0].result!, /Последний день раньше/);
  await ask(day(0), day(3));
  await s.decide(owner, 'согласует дни', false);
  assert.equal((await away()).from, null);
  await ask(day(0), day(3));
  await s.decide(owner, 'согласует дни', true);
  assert.deepEqual({ ...(await away()) }, { from: day(0), until: day(3), instead: oleg.id });
  assert.ok((await s.notices(oleg)).some((x) => x.includes('Вера')), 'заместитель знает');
  const [card] = await s.rows('absences');
  await s.edit('absences', card.id, { ab_status: 'off' });
  assert.equal((await away()).until === day(3), false);
  assert.ok((await s.notices(vera)).some((x) => x.startsWith('Ваши дни с')));
  assert.deepEqual(await s.broken(), []);
});

/** Так соберут следующий шаблон: общая заявка со своим вопросом, свой объект после договорённости и срок договора по своей базе. */
test('общие процессы под своё дело: свой вопрос в заявке, своя строка после договорённости и срок договора', async () => {
  const FLATS = 'bases.zz_flats';
  const flats: FieldDef[] = [
    field('zz_name', 'Объект', 'text', must), field('zz_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('zz_until', 'Договор до', 'date'),
    field('zz_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Работаем', 'green'), choice('off', 'Закрыт', 'slate')] }), field('zz_why', 'Почему закрыт', 'text'),
  ];
  const own = [...leads, field('zz_area', 'Площадь', 'number')];
  const bases = { clients: clients(), leads: own, zz_flats: flats };
  const doc = toDoc({
    name: 'Проба', about: 'Проба', parts: () => ({
      ...CORE, kinds: kinds('sales', 'paperwork'), roles: roles('manager'), bases: { ...CORE.bases, clients: clientBase(), leads: leadBase(own), zz_flats: base('Объекты', 'home', 'Проба', flats) },
      processes: {
        ...tuned(salesRecipes({
          ask: { form: [field('ln_area', 'Площадь', 'number', must)], set: { zz_area: 'ln_area' } },
          won: ({ client, name, n }) => [record(`zz_open${n}`, 'create', FLATS, 'source', { zz_name: ref(name), zz_client: ref(client), zz_status: val('on') })],
        }), bases, 'lead_new', 'lead_stuck'),
        zz_term: process({
          name: 'Договор заканчивается', about: 'Проба', icon: 'bell', kind: 'paperwork', def: onDate('zt', {
            base: FLATS, field: 'zz_until', shift: { n: 30, unit: 'day', dir: 'before' }, open: [when('zz_status', 'eq', 'on')], title: 'Договор заканчивается: {{row.zz_name}}', who: role('manager'), ask: 'продлевает договор: {{row.zz_name}}',
            question: ['Что решили', 'Что решили?'], next: { id: 'next', label: 'Продлили', color: 'green', day: 'Новая дата' }, ends: [{ id: 'off', label: 'Закрыли', color: 'slate', form: [field('zt_why', 'Почему закрыли', 'text', must)], set: { zz_status: val('off'), zz_why: ref('data.zt_why') } }],
          }),
        }, bases),
      },
      rights: { manager: { bases: { clients: work, leads: work, zz_flats: work }, kinds: { sales: lead, paperwork: lead } } },
    }),
  });
  const s = await keep(Stand.empty());
  await s.install({ doc });
  assert.deepEqual(await s.issues(), []);
  const manager = await s.person('manager');
  const jobs = async () => (await s.rows('zz_flats')).map((r) => [r.data.zz_name, (r.data.zz_client as string[])?.length, r.data.zz_status, r.data.zz_until ?? null, r.data.zz_why ?? null]);
  assert.notEqual((await s.link('lead_new', { ln_name: 'Иван', ln_phone: '+77010000001' })).status, 200, 'свой вопрос обязателен');
  assert.equal((await s.link('lead_new', { ln_name: 'Иван', ln_phone: '+77010000001', ln_area: 54 })).status, 200);
  assert.equal((await s.rows('leads'))[0].data.zz_area, 54);
  await s.done(manager, 'связывается с человеком: Иван', { ln_said: 'won' });
  // Тот же человек вернулся через зависшую заявку: клиент один, а объектов два.
  await s.add('leads', { ld_name: 'Иван', ld_phone: '+77010000001', ld_status: 'talk', ld_who: manager.id, ld_again: day(-2) });
  await s.tick();
  await s.done(manager, 'решает, что с заявкой: Иван', { lk_said: 'won' });
  assert.equal((await s.rows('clients')).length, 1);
  assert.deepEqual(await jobs(), [['Иван', 1, 'on', null, null], ['Иван', 1, 'on', null, null]]);
  // Договор внесли поздно, до конца десять дней: задача приходит сразу. Новая дата ждёт своего срока, отказ просит причину.
  const [first, second] = await s.rows('zz_flats');
  await s.edit('zz_flats', first.id, { zz_until: day(10) }, manager);
  await s.edit('zz_flats', second.id, { zz_until: day(11), zz_name: 'Второй' }, manager);
  await s.tick();
  await s.done(manager, 'продлевает договор: Иван', { zt_said: 'next', zt_day: day(400) });
  const { id } = await s.task(manager, 'продлевает договор: Второй');
  assert.notEqual((await manager.post(`/tasks/${id}/complete`, { data: { zt_said: 'off' } })).status, 200);
  await s.done(manager, 'продлевает договор: Второй', { zt_said: 'off', zt_why: 'Переехал' });
  await s.tick();
  assert.deepEqual(await s.tasks(manager), []);
  assert.deepEqual(await jobs(), [['Иван', 1, 'on', day(400), null], ['Второй', 1, 'off', day(11), 'Переехал']]);
  assert.deepEqual(await s.broken(), []);
});

/** Код из docs/…/develop/template.md, который начинается с имени этого файла. */
async function sample(lang: string, file: string): Promise<Record<string, any>> {
  const text = readFileSync(new URL(`../../docs/${lang}/develop/template.md`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const code = [...text.matchAll(/```ts\n([\s\S]+?)\n```/g)].map((m) => m[1]).find((c) => c.startsWith(`// server/${file}`));
  assert.ok(code, `В инструкции нет образца ${file}`);
  const at = pathToFileURL(join(import.meta.dirname, '..', file));
  const dir = mkdtempSync(join(tmpdir(), 'crm-doc-'));
  try {
    const path = join(dir, 'sample.ts');
    writeFileSync(path, code.replace(/from '(\.[^']+)'/g, (_, to: string) => `from '${new URL(to, at)}'`));
    return await import(pathToFileURL(path).href);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test('образцы из инструкции ставятся и работают, и на обоих языках они одни', async () => {
  const { nails } = await sample('ru', 'src/modules/config/templates/nails.ts');
  assert.deepEqual(toDoc((await sample('en', 'src/modules/config/templates/nails.ts')).nails), toDoc(nails));
  const book = await sample('ru', 'src/modules/config/recipes/support.ts');
  assert.deepEqual((await sample('en', 'src/modules/config/recipes/support.ts')).keep.parts(), book.keep.parts());
  const s = await keep(Stand.empty());
  await s.install({ doc: toDoc(nails), examples: true });
  await s.install({ doc: toDoc({ name: 'Проба', about: 'Проба', parts: () => ({ ...book.keep.parts(), processes: recipe(book.keep, 'left_thing') }) }) });
  assert.deepEqual(await s.issues(), []);
  const [desk, master, owner] = [await s.person('desk'), await s.person('master', 'Вера'), await s.person('owner')];
  const other = await s.t.user({ roles: ['master'], name: 'Ольга' });
  const [nail] = await s.rows('price_list');
  const [at] = await s.open('visit_link', 'bk_at', { service: nail.id, who: master.id });
  assert.equal((await s.link('visit_link', { bk_name: 'Анна', bk_phone: '+77010000001', bk_service: [nail.id], bk_master: master.id, bk_at: at, bk_color: 'Френч' })).status, 200);
  assert.deepEqual([(await s.rows('visits', master)).map((r) => r.data.nl_color), await s.rows('visits', other)], [['Френч'], []]);
  // Телефон и аллергию видит тот, кому они нужны.
  await s.edit('clients', (await s.rows('clients'))[0].id, { nl_skin: 'Акрил' }, owner);
  assert.deepEqual((await s.rows('clients', desk)).map((r) => ['cl_phone' in r.data, 'nl_skin' in r.data]), [[true, false]]);
  assert.notEqual((await master.post(`/bases/${await s.base('clients')}/query`, {})).status, 200);
  await s.start('left_thing', { lt_client: [(await s.rows('clients'))[0].id], lt_what: 'Зонт' }, s.t.admin);
  await s.done(desk, 'звонит клиенту Анна: Зонт');
  await s.done(desk, 'отдаёт вещь: Зонт', { lt_said: 'no' });
  await s.done(owner, 'решает, что делать с вещью');
  assert.deepEqual(await s.broken(), []);
});
