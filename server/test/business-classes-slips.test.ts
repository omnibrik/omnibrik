// Занятия в группах, когда всё идёт не по порядку: поменяли расписание, занятие перенесли, за место не заплатили, купили абонемент заранее, в полную группу пришёл ещё один ученик.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { calc } from '@crm/shared/expr';
import type { Client } from './helpers.ts';
import { day, phone, Stand, type Data } from './business-kit.ts';

const stands: Stand[] = [];
const stand = async (id: string, roles: string[]): Promise<Stand> => { const s = await Stand.of(id, roles, { examples: true }); stands.push(s); return s; };
after(async () => { for (const s of stands) await s.close(); });

const row = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((r) => r.id === id)!.data;
const say = (text: string): string => String(calc(text, () => null, undefined, { timezone: 'UTC' }));
const at = (n: number, time = '08:00'): string => say(`датавремя("${day(n)}"; "${time}")`);
const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const many = async (s: Stand, who: Client, words: string): Promise<number> => (await s.tasks(who)).filter((x) => JSON.stringify(x).toLowerCase().includes(words.toLowerCase())).length;
const service = async (s: Stand, name: string): Promise<string> => (await s.rows('price_list')).find((r) => r.data.sv_name === name)!.id;
const ANNA = { glk_name: 'Анна', glk_phone: '+77010000001', glk_rule: true };
/** Дни недели этих чисел так, как их называет группа. */
const weekday = (...n: number[]): string[] => n.map((x) => `d${new Date(`${day(x)}T00:00:00Z`).getUTCDay() || 7}`);

test('студия: разовое оплачивают и тогда, когда записались по ссылке или дождались места, а абонемент списывают', async () => {
  const s = await stand('fitness', ['desk', 'coach', 'owner']);
  const { desk } = s.as;
  const id = await s.add('lessons', { lsn_name: 'Йога', lsn_at: soon(26), lsn_coach: s.as.coach.id, lsn_places: 1, lsn_once: 3_000_00 }, desk);
  const first = await s.link('class_link', { ...ANNA, glk_lesson: [id], glk_kind: 'once', glk_heard: 'social', glk_agree: true });
  assert.deepEqual([first.status, first.body.said], [200, 'Вы записаны. Ждём вас']);
  const again = await s.link('class_link', { ...ANNA, glk_lesson: [id], glk_kind: 'once' });
  assert.match(again.body.said, /^Место уже за вами/);
  const wait = await s.link('class_link', { glk_name: 'Борис', glk_phone: '+77010000002', glk_rule: true, glk_lesson: [id], glk_kind: 'once' });
  assert.match(wait.body.said, /лист ожидания/);
  const [anna] = (await s.rows('clients')).map((r) => r.data);
  assert.deepEqual([anna.cl_from, anna.cl_agree], ['social', true]);
  const bills = async () => (await s.rows('payments')).map((r) => [r.data.pm_sum, r.data.pm_status]);
  assert.deepEqual(await bills(), [[3_000_00, 'wait']], 'кто ждёт места, тому счёта ещё нет');
  // Анна отменила: её счёт снят, место предложили Борису, и счёт теперь у него.
  const [hers, his] = await s.rows('attendance');
  await s.edit('attendance', hers.id, { att_status: 'cancel' }, desk);
  await s.done(desk, 'предлагает освободившееся место', { gfr_who: [his.id] });
  assert.deepEqual([(await row(s, 'attendance', his.id)).att_status, await bills()], ['booked', [[3_000_00, 'cancel'], [3_000_00, 'wait']]]);
  // Занятие отменили: платить не просят.
  await s.edit('lessons', id, { lsn_status: 'cancel' }, desk);
  assert.deepEqual((await bills())[1], [3_000_00, 'cancel']);

  // По абонементу ждала места Вера: оно освободилось, и занятие спишется с её абонемента.
  const two = await s.add('lessons', { lsn_name: 'Бокс', lsn_at: soon(28), lsn_coach: s.as.coach.id, lsn_places: 1 }, desk);
  await s.start('class_desk', { gds_name: 'Глеб', gds_phone: '+77010000004', gds_lesson: [two], gds_kind: 'trial' }, desk);
  await s.start('pass_new', { psn_name: 'Вера', psn_phone: '+77010000003', psn_kind: [await service(s, '4 занятия')], psn_from: day(0), psn_sum: 20_000_00, psn_paid: 'part', psn_part: 5_000_00, psn_until: day(10) }, desk);
  assert.deepEqual((await bills()).slice(2), [[5_000_00, 'paid'], [15_000_00, 'wait']]);
  const [pass] = await s.rows('passes');
  await s.start('class_desk', { gds_client: pass.data.pas_client, gds_lesson: [two], gds_kind: 'pass' }, desk);
  const [gleb, vera] = (await s.rows('attendance')).slice(2);
  assert.deepEqual([vera.data.att_status, vera.data.att_pass ?? null], ['queue', null]);
  await s.edit('attendance', gleb.id, { att_status: 'cancel' }, desk);
  await s.done(desk, 'предлагает освободившееся место', { gfr_who: [vera.id] });
  assert.deepEqual([(await row(s, 'attendance', vera.id)).att_pass, (await s.rows('payments')).length], [[pass.id], 4]);
  assert.deepEqual([await s.money(), await s.broken()], [[['income', 5_000_00]], []]);
});

test('студия: тренер видит больную спину, даже если в этот раз о ней не написали, а купленный заранее абонемент не уговаривают продлить', async () => {
  const s = await stand('fitness', ['desk', 'coach', 'owner']);
  const { desk, coach } = s.as;
  const id = await s.add('lessons', { lsn_name: 'Йога', lsn_at: soon(26), lsn_coach: coach.id }, desk);
  await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001', cl_health: 'Больная спина' }, desk);
  await s.link('class_link', { ...ANNA, glk_lesson: [id], glk_kind: 'trial' });
  assert.equal((await s.rows('attendance', coach))[0].data.att_care, 'Больная спина');
  const [anna] = await s.rows('clients');
  const kind = [await service(s, '4 занятия')];
  for (const from of [day(0), day(31)]) await s.start('pass_new', { psn_client: [anna.id], psn_kind: kind, psn_from: from, psn_sum: 20_000_00, psn_paid: 'now' }, desk);
  const [now, next] = await s.rows('passes');
  assert.deepEqual([now.data.pas_next, next.data.pas_next ?? null], ['yes', null]);
  await s.move('passes', now.id, 'pas_offer', day(-1));
  await s.tick();
  assert.equal(await many(s, desk, 'продлить'), 0);
  assert.deepEqual(await s.broken(), []);
});

test('расписание поменяли: лишние занятия уходят, с людьми решает человек, перерыв снимает занятия, а вернулись, и они снова есть', async () => {
  const s = await stand('fitness', ['desk', 'coach', 'owner']);
  const { desk, owner } = s.as;
  const [yoga] = await s.rows('groups');
  const live = async () => (await s.rows('lessons')).filter((r) => r.data.lsn_status === 'plan').map((r) => r.data.lsn_at as string).sort();
  await s.edit('groups', yoga.id, { grp_coach: s.as.coach.id, grp_days: weekday(2, 4), grp_next: at(2) }, owner);
  await s.tick();
  const was = await live();
  assert.ok(was.length >= 3 && was.every((x) => x.endsWith('T08:00:00.000Z')), was.join());
  // На первое занятие уже записались. Час поменяли с восьми на девять.
  const first = (await s.rows('lessons')).find((r) => r.data.lsn_at === was[0])!;
  await s.link('class_link', { ...ANNA, glk_lesson: [first.id], glk_kind: 'trial' });
  await s.edit('groups', yoga.id, { grp_next: at(2, '09:00') }, owner);
  await s.tick();
  const now = await live();
  assert.deepEqual(now.filter((x) => x.endsWith('T08:00:00.000Z')), [was[0]], 'осталось только то, где есть люди');
  assert.equal(now.filter((x) => x.endsWith('T09:00:00.000Z')).length, was.length);
  await s.done(desk, 'решает, что делать с занятиями по прежнему расписанию', { gwk_ask_done: true });
  // Перенесли то, где люди: им говорят новое время.
  await s.edit('lessons', first.id, { lsn_at: at(3, '10:00') }, desk);
  await s.done(desk, 'звонит тем, кто не знает о новом времени');
  const p = phone();
  try {
    await s.edit('lessons', first.id, { lsn_at: at(3, '11:00') }, desk);
    await s.rest();
    assert.match(p.sent.at(-1)!.text, /перенесли на другое время/);
    assert.equal(await many(s, desk, 'о новом времени'), 0);
  } finally { p.off(); }
  await s.edit('attendance', (await s.rows('attendance'))[0].id, { att_status: 'cancel' }, desk);
  // Перерыв: в календаре пусто. Вернулись: занятия стоят снова, с ближайшего дня и в тот же час.
  await s.edit('groups', yoga.id, { grp_status: 'pause' }, owner);
  assert.deepEqual(await live(), []);
  await s.tick();
  assert.deepEqual(await live(), []);
  await s.edit('groups', yoga.id, { grp_status: 'on' }, owner);
  await s.tick();
  const back = await live();
  assert.ok(back.length >= 3 && back.every((x) => x.endsWith('T09:00:00.000Z') && x > new Date().toISOString()), back.join());
  assert.deepEqual(back.slice(0, 2).map((x) => x.slice(0, 10)), now.filter((x) => x.endsWith('T09:00:00.000Z')).slice(0, 2).map((x) => x.slice(0, 10)));
  assert.deepEqual(await s.broken(), []);
});

test('группе вписали прошедший день: расписание начинается с ближайшего, а не молчит', async () => {
  const s = await stand('fitness', ['desk', 'coach', 'owner']);
  const [yoga] = await s.rows('groups');
  await s.edit('groups', yoga.id, { grp_coach: s.as.coach.id, grp_days: weekday(2), grp_next: at(-5) }, s.as.owner);
  await s.tick();
  assert.deepEqual((await s.rows('lessons')).map((r) => r.data.lsn_at).sort(), [at(2), at(9)]);
  // День ближайшего занятия убрали и остановили группу: занятия уходят, и ничего не ломается.
  await s.edit('groups', yoga.id, { grp_next: null, grp_status: 'off' }, s.as.owner);
  assert.deepEqual([(await s.rows('lessons')).map((r) => r.data.lsn_status), await s.broken()], [['off', 'off'], []]);
});

/** Учебный центр: группа английского на столько мест. Сам день занятия ещё впереди. */
const english = async (places: number) => {
  const s = await stand('school', ['desk', 'teacher', 'owner']);
  const [group] = await s.rows('school_groups');
  await s.edit('school_groups', group.id, { scg_coach: s.as.teacher.id, scg_days: weekday(2, 5), scg_next: at(2), scg_price: 30_000_00, scg_places: places }, s.as.owner);
  await s.tick();
  let n = 0;
  const pupil = (name: string, more: Data = {}) => s.start('pupil_new', { pnw_name: name, pnw_phone: `+7701000000${++n}`, pnw_parent: 'Мария', pnw_group: [group.id], pnw_from: day(0), pnw_price: 30_000_00, pnw_sum: 0, ...more }, s.as.desk);
  const list = async () => (await s.rows('enrolments')).map((r) => [String(r.data.enr_name).split(',')[0], r.data.enr_status, r.data.enr_billed ?? null]);
  const bills = async () => (await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum, r.data.pm_status]);
  return { s, group: group.id, pupil, list, bills, desk: s.as.desk };
};
const ASK = 'называет, сколько ученик платит до конца месяца';

test('учебный центр: зачислили с будущего месяца. Второго счёта за него нет, а на уроках до этого дня ученика не ждут', async () => {
  const { s, pupil, list, bills } = await english(8);
  const first = say(`плюсдней(конецмесяца("${day(0)}"); 1)`);
  const [month, end] = [say(`месяц("${first}")`), say(`конецмесяца("${first}")`)];
  await pupil('Саша');
  await pupil('Вера', { pnw_from: first, pnw_sum: 20_000_00, pnw_paid: true });
  await pupil('Лёва', { pnw_from: first, pnw_sum: 30_000_00 });
  // Учится давно, в базу внесли сейчас: берут за текущий месяц, и вопроса о нём больше не будет.
  await pupil('Оля', { pnw_from: day(-100), pnw_sum: 30_000_00 });
  const now = say(`конецмесяца("${day(0)}")`);
  assert.deepEqual(await list(), [['Саша', 'on', now], ['Вера', 'on', end], ['Лёва', 'on', end], ['Оля', 'on', now]]);
  assert.deepEqual(await bills(), [[`Вера, Английский, начальный, ${month}`, 20_000_00, 'paid'], [`Лёва, Английский, начальный, ${month}`, 30_000_00, 'wait'], [`Оля, Английский, начальный, ${say(`месяц("${day(0)}")`)}`, 30_000_00, 'wait']]);
  await s.clock();
  assert.equal((await bills()).length, 3, 'за эти месяцы счёт уже есть');
  assert.equal(await many(s, s.as.desk, ASK), 0);
  const [lesson] = (await s.rows('school_lessons')).toSorted((a, b) => String(a.data.scl_at).localeCompare(String(b.data.scl_at)));
  await s.move('school_lessons', lesson.id, 'scl_at', -2);
  await s.tick();
  assert.deepEqual((await s.rows('school_journal')).map((r) => String(r.data.scj_name).split(',')[0]), ['Саша', 'Оля']);
  assert.deepEqual(await s.broken(), []);
});

test('учебный центр: группа полная. Деньги из очереди не теряются, место предлагают, и счёт за остаток месяца выставлен', async () => {
  const { s, pupil, list, bills, desk } = await english(1);
  const now = say(`конецмесяца("${day(0)}")`);
  await pupil('Саша');
  await pupil('Вера', { pnw_sum: 20_000_00, pnw_paid: true });
  await pupil('Лёва', { pnw_sum: 20_000_00 });
  assert.deepEqual(await list(), [['Саша', 'on', now], ['Вера', 'wait', now], ['Лёва', 'wait', null]]);
  assert.deepEqual([(await bills()).map((x) => x.slice(1)), await s.money()], [[[20_000_00, 'paid']], [['income', 20_000_00]]]);
  const [sasha, , leva] = await s.rows('enrolments');
  // Саша ушёл: место предлагают тем, кто ждёт. Лёва согласился, и ресепшен называет сумму до конца месяца.
  await s.edit('enrolments', sasha.id, { enr_status: 'off' }, desk);
  await s.done(desk, 'предлагает освободившееся место', { ppl_who: [leva.id] });
  assert.deepEqual((await list())[2], ['Лёва', 'on', now]);
  await s.done(desk, ASK, { pmo_sum: 12_000_00 });
  assert.deepEqual((await bills()).slice(1).map((x) => x.slice(1)), [[12_000_00, 'wait']]);
  // Перерыв и возвращение в том же месяце: за него уже договорились. Вернулся в следующем: сумму спросят, и ноль это «платить не нужно».
  await s.edit('enrolments', leva.id, { enr_status: 'pause' }, desk);
  await s.done(desk, 'предлагает освободившееся место', {});
  await s.edit('enrolments', leva.id, { enr_status: 'on' }, desk);
  assert.equal(await many(s, desk, ASK), 0);
  await s.edit('enrolments', leva.id, { enr_status: 'pause' }, desk);
  await s.done(desk, 'предлагает освободившееся место', {});
  await s.edit('enrolments', leva.id, { enr_billed: day(-40) });
  await s.edit('enrolments', leva.id, { enr_status: 'on' }, desk);
  await s.done(desk, ASK, { pmo_sum: 0 });
  assert.deepEqual([(await bills()).length, (await list())[2], await s.broken()], [2, ['Лёва', 'on', now], []]);
});

test('тренер уволился: о занятиях впереди узнают, а плату получает тот, кто провёл', async () => {
  const s = await stand('fitness', ['desk', 'coach', 'owner']);
  const { desk, coach, owner } = s.as;
  const nina = await s.t.user({ roles: ['coach'], name: 'Нина' });
  const [yoga] = await s.rows('groups');
  await s.edit('groups', yoga.id, { grp_coach: coach.id, grp_days: weekday(2), grp_next: at(2), grp_pay: 5_000_00 }, owner);
  await s.tick();
  const [first] = (await s.rows('lessons')).toSorted((a, b) => String(a.data.lsn_at).localeCompare(String(b.data.lsn_at)));
  await s.link('class_link', { ...ANNA, glk_lesson: [first.id], glk_kind: 'trial' });
  await s.t.admin.post(`/users/${coach.id}/dismiss`, {});
  await s.rest();
  assert.equal((await s.notices(desk)).filter((x) => x.includes('«Занятия»')).length, 1);
  // Занятие передали Нине, но уже после него: перекличку отметил администратор, а кому заплатить, решает управляющий.
  await s.move('lessons', first.id, 'lsn_at', -2);
  await s.tick();
  const accruals = async () => (await s.t.sql`select user_id, amount from accruals`).map((r) => [r.user_id, Number(r.amount)]);
  for (const who of [nina, owner, s.t.admin]) if (await many(s, who, 'отмечает, кого не было')) { await s.done(who, 'отмечает, кого не было', {}); break; }
  assert.deepEqual(await accruals(), []);
  await s.done(owner, 'решает, кому начислить за занятие', { gdn_to: nina.id });
  assert.deepEqual([await accruals(), await s.broken()], [[[nina.id, 5_000_00]], []]);
});
