// Учебный центр: пробное, зачисление, перекличка, счета за месяц, пропуски и перерыв. Под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { calc } from '@crm/shared/expr';
import type { Client } from './helpers.ts';
import { day, phone, Stand, type Data } from './business-kit.ts';

const stands: Stand[] = [];
const stand = async (): Promise<Stand> => { const s = await Stand.of('school', ['desk', 'teacher', 'owner'], { examples: true }); stands.push(s); return s; };
after(async () => { for (const s of stands) await s.close(); });

const row = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((r) => r.id === id)!.data;
const at = (n: number): string => String(calc(`датавремя("${day(n)}"; "08:00")`, () => null, undefined, { timezone: 'UTC' }));
const closed = async (who: Client, s: Stand, base: string): Promise<boolean> => (await who.post(`/bases/${await s.base(base)}/query`, {})).status !== 200;
/** Месяц считают во время проверки: пояс компании стенд ставит сам. */
const month = (): string => String(calc(`месяц("${day(0)}")`, () => null));
const monthEnd = (): string => String(calc(`конецмесяца("${day(0)}")`, () => null));
/** Группа из примеров с преподавателем и расписанием. */
const english = async (s: Stand, more: Data = {}): Promise<string> => {
  const [group] = await s.rows('school_groups');
  await s.edit('school_groups', group.id, { scg_coach: s.as.teacher.id, scg_next: at(2), scg_price: 30_000_00, ...more }, s.as.owner);
  await s.tick();
  return group.id;
};
const pupil = (s: Stand, group: string, name: string, more: Data = {}) => s.start('pupil_new', { pnw_name: name, pnw_phone: '+77010000001', pnw_parent: 'Мария', pnw_group: [group], pnw_from: day(0), pnw_price: 30_000_00, pnw_sum: 0, ...more }, s.as.desk);
const lessons = async (s: Stand) => (await s.rows('school_lessons')).filter((r) => r.data.scl_status === 'plan').toSorted((a, b) => String(a.data.scl_at).localeCompare(String(b.data.scl_at)));
const held = async (s: Stand, id: string, absent: string[] = [], more: Data = {}): Promise<void> => {
  await s.move('school_lessons', id, 'scl_at', -2);
  await s.tick();
  const list = await s.rows('school_journal');
  await s.done(s.as.teacher, 'отмечает, кого не было', { gdn_absent: list.filter((r) => r.data.scj_lesson[0] === id && absent.some((x) => r.data.scj_name.startsWith(x))).map((r) => r.id), ...more });
};

test('пробное: родитель выбрал группу, ребёнок пришёл, преподаватель написал уровень, ученика зачислили', async () => {
  const s = await stand();
  assert.deepEqual(await s.issues(), []);
  const group = await english(s);
  const [first] = await lessons(s);
  assert.equal(first.data.scl_free, 8);
  const form = await s.link('lesson_link', { glk_name: 'Саша Ким', glk_phone: '+77010000001', glk_parent: 'Мария', glk_note: '8 лет, знает алфавит', glk_lesson: [first.id], glk_rule: true });
  assert.equal(form.status, 200, JSON.stringify(form.body));
  // Брат с тем же телефоном это другой ученик.
  await s.link('lesson_link', { glk_name: 'Миша Ким', glk_phone: '+77010000001', glk_parent: 'Мария' });
  assert.deepEqual((await s.rows('clients')).map((r) => [r.data.cl_name, r.data.cl_parent]), [['Саша Ким', 'Мария'], ['Миша Ким', 'Мария']]);
  await s.done(s.as.desk, 'помогает выбрать занятие', { glk_said: 'no' });
  await held(s, first.id, [], { gdn_word: 'Уровень начальный, группа подойдёт', gdn_topic: 'Знакомство', gdn_home: 'Выучить песенку' });
  assert.deepEqual([(await row(s, 'school_lessons', first.id)).scl_topic, (await row(s, 'school_lessons', first.id)).scl_home], ['Знакомство', 'Выучить песенку']);
  assert.match(JSON.stringify(await s.task(s.as.desk, 'говорит с новичком после пробного')), /группа подойдёт/);
  await s.done(s.as.desk, 'говорит с новичком после пробного', { gtr_said: 'yes' });
  const [sasha] = await s.rows('clients');
  await s.start('pupil_new', { pnw_client: [sasha.id], pnw_group: [group], pnw_from: day(0), pnw_price: 30_000_00, pnw_sum: 15_000_00, pnw_paid: true, pnw_care: 'Аллергия на орехи' }, s.as.desk);
  const [card] = await s.rows('enrolments');
  assert.deepEqual([card.data.enr_name, card.data.enr_status, card.data.enr_teacher, card.data.enr_billed], ['Саша Ким, Английский, начальный', 'on', s.as.teacher.id, monthEnd()]);
  assert.deepEqual(await s.money(), [['income', 15_000_00]]);
  assert.equal((await s.rows('payments'))[0].data.pm_what, `Саша Ким, Английский, начальный, ${month()}`);
  assert.deepEqual([(await row(s, 'school_groups', group)).scg_taken, (await row(s, 'school_groups', group)).scg_free], [1, 7]);
  // Второй раз в ту же группу не зачислить.
  await s.start('pupil_new', { pnw_client: [sasha.id], pnw_group: [group], pnw_from: day(0), pnw_sum: 0 }, s.as.desk);
  assert.equal((await s.rows('enrolments')).length, 1);
  assert.deepEqual(await s.broken(), []);
});

test('перекличка: отмечают только отсутствующих. Два пропуска подряд, и родителям звонят, а преподавателю начислено за занятие', async () => {
  const s = await stand();
  const group = await english(s, { scg_pay: 4_000_00 });
  await pupil(s, group, 'Саша');
  await pupil(s, group, 'Вера', { pnw_phone: '+77010000002', pnw_care: 'Забирает бабушка' });
  const [a, b, c] = await lessons(s);
  await held(s, a.id, ['Вера']);
  const seats = await s.rows('school_journal');
  assert.deepEqual(seats.map((r) => [r.data.scj_name.split(',')[0], r.data.scj_kind, r.data.scj_status]), [['Саша', 'group', 'came'], ['Вера', 'group', 'missed']]);
  assert.deepEqual((await s.rows('enrolments')).map((r) => r.data.enr_missed), [0, 1]);
  assert.equal((await s.tasks(s.as.desk)).length, 0);
  await held(s, b.id, ['Вера']);
  const vera = (await s.rows('enrolments'))[1];
  assert.match(JSON.stringify(await s.task(s.as.desk, 'узнаёт, почему пропускает')), /Мария, \+77010000002/);
  await s.done(s.as.desk, 'узнаёт, почему пропускает', { pms_said: 'pause', pms_day: day(20) });
  assert.deepEqual([(await row(s, 'enrolments', vera.id)).enr_status, (await row(s, 'enrolments', vera.id)).enr_back], ['pause', day(20)]);
  // На перерыве ученика в журнале нет и место свободно.
  await held(s, c.id);
  assert.equal((await s.rows('school_journal')).filter((r) => r.data.scj_lesson[0] === c.id).length, 1);
  assert.equal((await row(s, 'school_groups', group)).scg_taken, 1);
  assert.deepEqual((await s.t.sql`select amount from accruals where user_id = ${s.as.teacher.id}`).map((r) => Number(r.amount)), [4_000_00, 4_000_00, 4_000_00]);

  // Преподаватель видит своих учеников и то, что о них важно знать. Телефонов, оплат и цен нет.
  assert.deepEqual((await s.rows('enrolments', s.as.teacher)).map((r) => [r.data.enr_care ?? null, r.data.enr_price ?? null, r.data.enr_client ?? null]), [['Забирает бабушка', null, null], [null, null, null]]);
  for (const base of ['clients', 'payments']) assert.ok(await closed(s.as.teacher, s, base), base);
  assert.equal((await s.rows('school_groups', s.as.teacher)).length, 1);

  // Перерыв закончился: зовут обратно за три дня. Потом ученик уходит, причина остаётся.
  await s.move('enrolments', vera.id, 'enr_back', day(2));
  await s.tick();
  await s.done(s.as.desk, 'зовёт обратно после перерыва', { pbk_said: 'back' });
  assert.deepEqual([(await row(s, 'enrolments', vera.id)).enr_status, (await row(s, 'enrolments', vera.id)).enr_back ?? null], ['on', null]);
  assert.deepEqual(await s.broken(), []);
});

test('счета за месяц: каждому один, второй раз в том же месяце не придёт. Не дошло сообщение: одна задача на всех', async () => {
  const s = await stand();
  const group = await english(s);
  await pupil(s, group, 'Саша');
  await pupil(s, group, 'Вера', { pnw_phone: '+77010000002', pnw_price: 20_000_00 });
  await pupil(s, group, 'Лёва', { pnw_phone: '+77010000003', pnw_price: null });
  // Зачислены в этом месяце: за него уже договорились.
  await s.clock();
  assert.equal((await s.rows('payments')).length, 0);
  await s.t.sql`update rows set data = data - ${(await s.names('enrolments')).get('enr_billed')!} where base_id = ${await s.base('enrolments')}`;
  await s.clock();
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum, r.data.pm_status, r.data.pm_until]), [
    [`Саша, Английский, начальный, ${month()}`, 30_000_00, 'wait', day(5)], [`Вера, Английский, начальный, ${month()}`, 20_000_00, 'wait', day(5)],
  ]);
  assert.match((await s.task(s.as.desk, 'говорит об оплате')).title, /: 2\./);
  await s.done(s.as.desk, 'говорит об оплате');
  assert.ok((await s.rows('payments')).every((r) => !r.data.enr_tell));
  await s.clock();
  assert.equal((await s.rows('payments')).length, 2);
  // Срок прошёл: должнику звонят, а оплата даёт ровно один доход.
  const [sasha, vera] = await s.rows('payments');
  await s.edit('payments', sasha.id, { pm_status: 'paid' }, s.as.desk);
  await s.move('payments', vera.id, 'pm_until', day(-2));
  await s.tick();
  await s.done(s.as.desk, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
  assert.match((await s.notices(s.as.owner)).join(' '), /отказался платить/);
  assert.deepEqual(await s.money(), [['income', 30_000_00]]);
  assert.deepEqual(await s.broken(), []);
});

test('урок отменили: узнают все ученики группы. Мест нет: ученик ждёт, а на пробное туда не записаться', async () => {
  const s = await stand();
  const group = await english(s, { scg_places: 1 });
  await pupil(s, group, 'Саша');
  await pupil(s, group, 'Вера', { pnw_phone: '+77010000002' });
  assert.deepEqual((await s.rows('enrolments')).map((r) => r.data.enr_status), ['on', 'wait']);
  const [first] = await lessons(s);
  const p = phone();
  try {
    await s.edit('school_lessons', first.id, { scl_status: 'cancel' }, s.as.desk);
    assert.deepEqual(p.sent.map((x) => [x.to, /отменяется: Английский, начальный/.test(x.text)]), [['77010000001', true]]);
    assert.equal((await s.tasks(s.as.desk)).length, 0);
  } finally { p.off(); }
  assert.deepEqual((await s.rows('school_journal')).map((r) => r.data.scj_status), ['off']);
  assert.deepEqual(await s.broken(), []);
});

/** Абонемент продан, человек записан и отходил: занятие списалось с абонемента. */
const studio = async (s: Stand): Promise<void> => {
  const { desk, coach } = s.as;
  const kind = (await s.rows('price_list')).find((r) => r.data.sv_name === '12 занятий')!.id;
  await s.start('pass_new', { psn_name: 'Анна', psn_phone: '+77010000009', psn_kind: [kind], psn_from: day(0), psn_sum: 40_000_00, psn_paid: 'now' }, desk);
  const yoga = await s.add('lessons', { lsn_name: 'Йога', lsn_at: new Date(Date.now() + 30 * 3_600_000).toISOString(), lsn_coach: coach.id, lsn_places: 5 }, desk);
  const anna = (await s.rows('clients')).find((r) => r.data.cl_name === 'Анна')!.id;
  await s.start('class_desk', { gds_client: [anna], gds_lesson: [yoga], gds_kind: 'pass' }, desk);
  const [pass] = await s.rows('passes');
  assert.deepEqual((await s.rows('attendance')).map((r) => [r.data.att_name, r.data.att_kind, r.data.att_pass]), [['Анна', 'pass', [pass.id]]], 'абонемент нашёлся сам');
  await s.move('lessons', yoga, 'lsn_at', -2);
  await s.tick();
  await s.done(coach, 'отмечает, кого не было', {});
  assert.deepEqual([(await s.rows('attendance'))[0].data.att_status, (await s.rows('passes'))[0].data.pas_left], ['came', 11]);
};
/** Ученик зачислен, пропустил урок, а счёт за месяц выставлен. */
const centre = async (s: Stand): Promise<void> => {
  const group = await english(s, { scg_pay: 4_000_00 });
  await pupil(s, group, 'Саша');
  await s.tick();
  const [first] = await lessons(s);
  await held(s, first.id, ['Саша'], { gdn_topic: 'Буквы' });
  assert.deepEqual((await s.rows('enrolments')).map((r) => [r.data.enr_name, r.data.enr_missed]), [['Саша, Английский, начальный', 1]], 'состав группы попал в перекличку сам');
  assert.deepEqual([(await row(s, 'school_lessons', first.id)).scl_topic, (await row(s, 'school_lessons', first.id)).scl_status], ['Буквы', 'done']);
  await s.t.sql`update rows set data = data - ${(await s.names('enrolments')).get('enr_billed')!} where base_id = ${await s.base('enrolments')}`;
  await s.clock();
  assert.ok((await s.rows('payments')).some((r) => r.data.pm_what === `Саша, Английский, начальный, ${month()}` && r.data.pm_sum === 30_000_00));
};
for (const [first, second] of [['fitness', 'school'], ['school', 'fitness']] as const) {
  test(`студия и школа в одной системе, первой ${first === 'school' ? 'школа' : 'студия'}: обе работают целиком и друг другу не мешают`, async () => {
    const s = await Stand.of(first, ['desk', 'owner'], { examples: true });
    stands.push(s);
    const p = await s.install({ templateId: second, examples: true });
    // Занятия ни у кого не чужие: предупреждать, что какой-то процесс останется прежним, не о чем.
    assert.deepEqual(p.warnings.filter((w) => w.kind === 'note'), []);
    assert.deepEqual(await s.issues(), []);
    for (const role of ['coach', 'teacher']) await s.person(role);
    await studio(s);
    await centre(s);
    // Уроки не попали в расписание студии, а клиенты и оплаты одни.
    assert.deepEqual([(await s.rows('lessons')).length, (await s.rows('attendance')).length, (await s.rows('school_journal')).length, (await s.rows('clients')).length], [1, 1, 1, 2]);
    assert.deepEqual([await closed(s.as.coach, s, 'school_groups'), await closed(s.as.teacher, s, 'groups'), await closed(s.as.desk, s, 'school_groups')], [true, true, false]);
    assert.deepEqual(await s.broken(), []);
  });
}
