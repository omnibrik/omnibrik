// Фитнес, йога, танцы: расписание составляется само, места не раздают дважды, занятия списываются с абонемента, а о продлении говорят заранее. Под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { calc } from '@crm/shared/expr';
import type { Client } from './helpers.ts';
import { day, phone, Stand, type Data, type Row } from './business-kit.ts';

const stands: Stand[] = [];
const stand = async (roles: string[]): Promise<Stand> => { const s = await Stand.of('fitness', roles, { examples: true }); stands.push(s); return s; };
after(async () => { for (const s of stands) await s.close(); });

const row = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((r) => r.id === id)!.data;
const service = async (s: Stand, name: string): Promise<string> => (await s.rows('price_list')).find((r) => r.data.sv_name === name)!.id;
/** Ровный час через n суток. Утро по Гринвичу: в этот же день живёт почти весь мир, поэтому день недели в тесте не съедет. */
const at = (n: number, time = '08:00'): string => String(calc(`датавремя("${day(n)}"; "${time}")`, () => null, undefined, { timezone: 'UTC' }));
const closed = async (who: Client, s: Stand, base: string): Promise<boolean> => (await who.post(`/bases/${await s.base(base)}/query`, {})).status !== 200;
/** Разовое занятие в расписании: через сколько часов и сколько мест. */
const lesson = async (s: Stand, name: string, hours: number, places: number | null = 10): Promise<string> =>
  s.add('lessons', { lsn_name: name, lsn_at: new Date(Date.now() + hours * 3_600_000).toISOString(), lsn_coach: s.as.coach.id, ...(places === null ? {} : { lsn_places: places }) }, s.as.desk);
const ANNA = { glk_name: 'Анна', glk_phone: '+77010000001', glk_rule: true };
const seats = async (s: Stand): Promise<[string, string, string][]> => (await s.rows('attendance')).map((r) => [r.data.att_name, r.data.att_kind, r.data.att_status]);
const visited = async (s: Stand, id: string, absent: string[] = [], more: Data = {}): Promise<void> => {
  await s.move('lessons', id, 'lsn_at', -2);
  await s.tick();
  await s.done(s.as.coach, 'отмечает, кого не было', { gdn_absent: absent, ...more });
};

test('расписание на две недели составляется само, второй раз тех же занятий нет, а время не съезжает', async () => {
  const s = await stand(['desk', 'coach', 'owner']);
  assert.deepEqual(await s.issues(), []);
  const [yoga] = await s.rows('groups');
  // Группа из примеров ждёт только тренера и первого дня.
  assert.deepEqual([yoga.data.grp_name, yoga.data.grp_days, (await s.rows('lessons')).length], ['Йога, утро', ['d1', 'd3', 'd5'], 0]);
  await s.edit('groups', yoga.id, { grp_coach: s.as.coach.id, grp_next: at(1), grp_pay: 500_000 }, s.as.owner);
  await s.tick();
  const list = (await s.rows('lessons')).map((r) => r.data);
  const dates = list.map((r) => String(r.lsn_at).slice(0, 10)).sort();
  assert.equal(new Set(dates).size, dates.length);
  assert.equal(dates[0], day(1));
  assert.ok(dates.at(-1)! <= day(15) && dates.length >= 6 && dates.length <= 8, dates.join(' '));
  assert.ok(dates.slice(1).every((d) => [1, 3, 5].includes(new Date(`${d}T00:00:00Z`).getUTCDay())), dates.join(' '));
  assert.ok(list.every((r) => r.lsn_name === 'Йога, утро' && r.lsn_places === 12 && r.lsn_free === 12 && r.lsn_coach === s.as.coach.id && r.lsn_status === 'plan'));
  const next = (await row(s, 'groups', yoga.id)).grp_next;
  assert.ok(next > at(14));
  // Дату вернули назад: занятия, которые уже стоят, второй раз не появятся.
  await s.edit('groups', yoga.id, { grp_next: at(1) }, s.as.owner);
  await s.tick();
  assert.equal((await s.rows('lessons')).length, list.length);
  // Перерыв: новых занятий нет. Последний день группы: расписание на нём заканчивается.
  const [, pilates, stretch] = await s.rows('groups');
  await s.edit('groups', pilates.id, { grp_status: 'pause', grp_next: at(2) }, s.as.owner);
  await s.edit('groups', stretch.id, { grp_next: at(2), grp_until: day(3) }, s.as.owner);
  await s.tick();
  const names = Object.groupBy((await s.rows('lessons')).map((r) => r.data.lsn_name as string), (x) => x);
  assert.deepEqual([names['Пилатес, вечер']?.length ?? 0, names['Растяжка, выходной']?.length], [0, 1]);
  assert.equal((await row(s, 'groups', stretch.id)).grp_next ?? null, null);
  assert.deepEqual(await s.broken(), []);
});

test('абонемент: продали, записали, отходили, осталось одно занятие и продлили', async () => {
  const s = await stand(['desk', 'coach', 'owner']);
  await s.start('pass_new', { psn_name: 'Анна', psn_phone: '+77010000001', psn_kind: [await service(s, '4 занятия')], psn_from: day(0), psn_sum: 20_000_00, psn_paid: 'now' }, s.as.desk);
  const [pass] = await s.rows('passes');
  assert.deepEqual([pass.data.pas_name, pass.data.pas_count, pass.data.pas_left, pass.data.pas_until, pass.data.pas_offer], ['Анна, 4 занятия', 4, 4, day(30), day(23)]);
  assert.deepEqual(await s.money(), [['income', 20_000_00]]);
  const client = pass.data.pas_client[0];

  // Клиент записывается сам, ресепшен по телефону: человек один и тот же, второй карточки нет.
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) ids.push(await lesson(s, `Йога ${i + 1}`, 26 + i));
  const seen = await s.link('class_link', { ...ANNA, glk_lesson: [ids[0]], glk_kind: 'pass' });
  assert.equal(seen.status, 200, JSON.stringify(seen.body));
  for (const id of ids.slice(1)) await s.start('class_desk', { gds_client: [client], gds_lesson: [id], gds_kind: 'pass' }, s.as.desk);
  assert.equal((await s.rows('clients')).length, 1);
  assert.deepEqual(await seats(s), [['Анна', 'pass', 'booked'], ['Анна', 'pass', 'booked'], ['Анна', 'pass', 'booked']]);
  assert.deepEqual([(await row(s, 'passes', pass.id)).pas_ahead, (await row(s, 'passes', pass.id)).pas_free, (await row(s, 'clients', client)).att_ahead], [3, 1, 3]);
  // Второй раз на то же занятие место не займёт.
  await s.start('class_desk', { gds_client: [client], gds_lesson: [ids[0]], gds_kind: 'pass' }, s.as.desk);
  assert.equal((await s.rows('attendance')).length, 3);

  // Тренер видит своих людей, а телефонов, цен и абонементов не видит.
  assert.deepEqual((await s.rows('attendance', s.as.coach)).map((r) => [r.data.att_name, r.data.att_client ?? null, r.data.att_pass ?? null]), Array(3).fill(['Анна', null, null]));
  for (const base of ['clients', 'passes', 'payments', 'price_list', 'groups']) assert.ok(await closed(s.as.coach, s, base), base);

  // Два раза пришла, третий пропустила без предупреждения: списались все три, осталось одно, и пора говорить о продлении.
  await visited(s, ids[0]);
  await visited(s, ids[1]);
  const miss = (await s.rows('attendance')).find((r) => r.data.att_lesson[0] === ids[2])!;
  await visited(s, ids[2], [miss.id]);
  assert.deepEqual((await seats(s)).map((x) => x[2]), ['came', 'came', 'missed']);
  assert.deepEqual([(await row(s, 'passes', pass.id)).pas_used, (await row(s, 'passes', pass.id)).pas_left, (await row(s, 'clients', client)).cl_last], [3, 1, day(0)]);
  assert.equal((await row(s, 'lessons', ids[0])).lsn_status, 'done');
  await s.tick();
  assert.equal((await row(s, 'passes', pass.id)).pas_next, 'soon');
  await s.done(s.as.desk, 'предлагает продлить абонемент', { pse_said: 'think', pse_day: day(2) });
  assert.equal((await row(s, 'passes', pass.id)).pas_next, 'think');

  // Записалась на последнее занятие старого, купила новый в долг. Старый кончается первым.
  const last = await lesson(s, 'Йога 4', 30);
  await s.start('pass_new', { psn_client: [client], psn_kind: [await service(s, '8 занятий')], psn_from: day(0), psn_sum: 35_000_00, psn_paid: 'later', psn_until: day(3) }, s.as.desk);
  await s.start('class_desk', { gds_client: [client], gds_lesson: [last], gds_kind: 'pass' }, s.as.desk);
  const fresh = (await s.rows('passes'))[1];
  assert.equal((await s.rows('attendance')).at(-1)!.data.att_pass[0], pass.id);
  assert.deepEqual([(await row(s, 'passes', pass.id)).pas_next, fresh.data.pas_count, (await s.rows('payments'))[1].data.pm_status], ['yes', 8, 'wait']);
  const more = await lesson(s, 'Йога 5', 32);
  await s.start('class_desk', { gds_client: [client], gds_lesson: [more], gds_kind: 'pass' }, s.as.desk);
  assert.equal((await s.rows('attendance')).at(-1)!.data.att_pass[0], fresh.id);
  // О том, кто уже продлил, в названный день не напоминают.
  await s.skip();
  assert.deepEqual((await s.tasks(s.as.desk)).filter((x) => /продлить/.test(JSON.stringify(x))), []);
  assert.deepEqual(await s.money(), [['income', 20_000_00]]);
  assert.deepEqual(await s.broken(), []);
});

test('мест не раздают больше, чем есть: лист ожидания, отмена и новый человек на освободившемся месте', async () => {
  const s = await stand(['desk', 'coach', 'owner']);
  const id = await lesson(s, 'Растяжка', 26, 1);
  // Двое в одну секунду на последнее место.
  const both = await Promise.all([['Анна', '+77010000001'], ['Борис', '+77010000002']].map(([glk_name, glk_phone]) => s.link('class_link', { glk_name, glk_phone, glk_lesson: [id], glk_kind: 'once', glk_rule: true })));
  assert.deepEqual(both.map((x) => x.status), [200, 200]);
  const list = await s.rows('attendance');
  assert.deepEqual(list.map((r) => r.data.att_status).sort(), ['booked', 'queue']);
  assert.equal((await row(s, 'lessons', id)).lsn_free, 0);
  const [first, second] = ['booked', 'queue'].map((x) => list.find((r) => r.data.att_status === x)!);
  await s.edit('attendance', first.id, { att_status: 'cancel' }, s.as.desk);
  await s.done(s.as.desk, 'предлагает освободившееся место', { gfr_who: [second.id] });
  assert.equal((await row(s, 'attendance', second.id)).att_status, 'booked');
  // Ждать больше некому: отмена никого не тревожит.
  await s.edit('attendance', second.id, { att_status: 'cancel' }, s.as.desk);
  assert.equal((await s.tasks(s.as.desk)).length, 0);
  assert.deepEqual(await s.broken(), []);
});

test('пробное: напомнили, пришёл, тренер написал, что думает, ресепшен предложил абонемент. Не знает, что выбрать: ему звонят', async () => {
  const s = await stand(['desk', 'coach', 'owner']);
  const id = await lesson(s, 'Пилатес', 26);
  const form = await s.link('class_link', { ...ANNA, glk_lesson: [id], glk_kind: 'trial', glk_note: 'Болит спина' });
  assert.equal(form.status, 200, JSON.stringify(form.body));
  assert.match((await s.notices(s.as.desk)).join(' '), /Новичок записался на пробное: Пилатес/);
  // Здоровье видит тренер, а в уведомлении его нет.
  assert.equal((await s.rows('attendance', s.as.coach))[0].data.att_care, 'Болит спина');
  assert.doesNotMatch((await s.notices(s.as.desk)).join(' '), /спина/);
  // Писать некуда: новичку звонят, одна задача на всех.
  await s.move('lessons', id, 'lsn_at', 20);
  await s.tick();
  await s.done(s.as.desk, 'напоминает новичкам о занятии');
  await visited(s, id, [], { gdn_word: 'Хорошая растяжка, советую группу для начинающих' });
  const call = await s.task(s.as.desk, 'говорит с новичком после пробного');
  assert.match(JSON.stringify(call), /советую группу для начинающих/);
  await s.done(s.as.desk, 'говорит с новичком после пробного', { gtr_said: 'think', gtr_day: day(2) });
  await s.skip();
  await s.done(s.as.desk, 'говорит с новичком после пробного', { gtr_said: 'yes' });
  assert.equal((await s.rows('attendance'))[0].data.att_next, 'yes');

  await s.link('class_link', { glk_name: 'Вера', glk_phone: '+77010000003', glk_kind: 'trial', glk_rule: true });
  await s.done(s.as.desk, 'помогает выбрать занятие', { glk_said: 'none' });
  await s.skip();
  const other = await lesson(s, 'Йога', 40);
  await s.done(s.as.desk, 'помогает выбрать занятие', { glk_said: 'yes', glk_pick: [other] });
  const vera = (await s.rows('attendance')).at(-1)!;
  assert.deepEqual([vera.data.att_name, vera.data.att_lesson[0], vera.data.att_status], ['Вера', other, 'booked']);
  // Не пришла на пробное: с ней тоже говорят, и причина остаётся.
  await visited(s, other, [vera.id]);
  await s.done(s.as.desk, 'говорит с новичком после пробного', { gtr_said: 'no', gtr_why: 'time' });
  assert.deepEqual([(await row(s, 'attendance', vera.id)).att_next, (await row(s, 'attendance', vera.id)).att_why], ['no', 'time']);
  assert.deepEqual(await s.broken(), []);
});

test('ходит без абонемента: это видно, а новый абонемент спишет и прошлые занятия. Разовое оплачено один раз', async () => {
  const s = await stand(['desk', 'coach', 'owner']);
  const id = await lesson(s, 'Танцы', 26, null);
  await s.start('class_desk', { gds_name: 'Борис', gds_phone: '+77010000002', gds_lesson: [id], gds_kind: 'pass' }, s.as.desk);
  await s.start('class_desk', { gds_name: 'Вера', gds_phone: '+77010000003', gds_lesson: [id], gds_kind: 'once', gds_sum: 4_000_00, gds_paid: true }, s.as.desk);
  await s.start('class_desk', { gds_name: 'Глеб', gds_phone: '+77010000004', gds_lesson: [id], gds_kind: 'once', gds_sum: 4_000_00 }, s.as.desk);
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_status, r.data.pm_sum]), [['paid', 4_000_00], ['wait', 4_000_00]]);
  await visited(s, id);
  const boris = (await s.rows('attendance'))[0];
  assert.deepEqual([boris.data.att_status, boris.data.att_pass ?? null], ['came', null]);
  await s.start('pass_new', { psn_client: boris.data.att_client, psn_kind: [await service(s, 'Месяц без ограничений')], psn_from: day(0), psn_sum: 25_000_00, psn_paid: 'now' }, s.as.desk);
  const [pass] = await s.rows('passes');
  assert.deepEqual([(await row(s, 'attendance', boris.id)).att_pass[0], pass.data.pas_count ?? null, pass.data.pas_left ?? null], [pass.id, null, null]);
  // Абонемент без ограничения: записывают сколько угодно раз.
  const next = await lesson(s, 'Танцы', 50);
  await s.start('class_desk', { gds_client: boris.data.att_client, gds_lesson: [next], gds_kind: 'pass' }, s.as.desk);
  assert.equal((await s.rows('attendance')).at(-1)!.data.att_pass[0], pass.id);
  assert.deepEqual(await s.money(), [['income', 4_000_00], ['income', 25_000_00]]);
  // Заморозка сдвигает и срок, и день, когда предложат продлить.
  await s.edit('passes', pass.id, { pas_freeze: 10 }, s.as.desk);
  assert.deepEqual([(await row(s, 'passes', pass.id)).pas_until, (await row(s, 'passes', pass.id)).pas_offer], [day(40), day(33)]);
  assert.equal((await s.as.desk.patch(`/rows/${pass.id}`, { version: (await s.rows('passes'))[0].version, data: await s.keyed('passes', { pas_count: 99 }) })).status, 403);
  assert.deepEqual(await s.broken(), []);
});

test('отмена занятия: каждый узнаёт, занятие с абонемента не списано. Со связью звонить не нужно', async () => {
  const s = await stand(['desk', 'coach', 'owner']);
  await s.start('pass_new', { psn_name: 'Анна', psn_phone: '+77010000001', psn_kind: [await service(s, '4 занятия')], psn_from: day(0), psn_sum: 100_00, psn_paid: 'now' }, s.as.desk);
  const [one, two] = [await lesson(s, 'Йога', 26), await lesson(s, 'Бокс', 28)];
  for (const id of [one, two]) await s.link('class_link', { ...ANNA, glk_lesson: [id], glk_kind: 'pass' });
  await s.edit('lessons', one, { lsn_status: 'cancel' }, s.as.desk);
  await s.done(s.as.desk, 'звонит тем, кто не знает об отмене');
  assert.deepEqual((await s.rows('attendance')).map((r) => r.data.att_status), ['off', 'booked']);
  assert.equal((await s.rows('passes'))[0].data.pas_free, 3);
  const p = phone();
  try {
    await s.edit('lessons', two, { lsn_status: 'cancel' }, s.as.desk);
    assert.equal(p.sent.length, 1);
    assert.match(p.sent[0].text, /отменяется: Бокс/);
    assert.equal((await s.tasks(s.as.desk)).length, 0);
  } finally { p.off(); }
  assert.deepEqual((await s.rows('passes'))[0].data.pas_left, 4);
  assert.deepEqual(await s.broken(), []);
});

test('плата тренеру начислена один раз, а пропавшего зовут, если он никуда не записан', async () => {
  const s = await stand(['desk', 'coach', 'owner']);
  const [yoga] = await s.rows('groups');
  await s.edit('groups', yoga.id, { grp_coach: s.as.coach.id, grp_next: at(1), grp_pay: 5_000_00 }, s.as.owner);
  await s.tick();
  const [first] = (await s.rows('lessons')).toSorted((a: Row, b: Row) => String(a.data.lsn_at).localeCompare(String(b.data.lsn_at)));
  await s.link('class_link', { ...ANNA, glk_lesson: [first.id], glk_kind: 'once' });
  await visited(s, first.id);
  assert.deepEqual((await s.t.sql`select user_id, amount from accruals`).map((r) => [r.user_id, Number(r.amount)]), [[s.as.coach.id, 5_000_00]]);
  const [anna] = await s.rows('clients');
  await s.move('clients', anna.id, 'cl_last', day(-15));
  await s.tick();
  await s.done(s.as.desk, 'зовёт клиента, который давно не был', { cbc_said: 'yes' });
  const [second] = (await s.rows('lessons')).filter((r) => r.data.lsn_status === 'plan');
  await s.start('class_desk', { gds_client: [anna.id], gds_lesson: [second.id], gds_kind: 'once' }, s.as.desk);
  await s.move('clients', anna.id, 'cl_last', day(-17));
  await s.tick();
  assert.equal((await s.tasks(s.as.desk)).length, 0);
  // Управляющий видит деньги и абонементы, ресепшен не видит, сколько платят тренеру.
  assert.equal((await s.rows('groups', s.as.desk))[0].data.grp_pay ?? null, null);
  assert.equal((await s.rows('groups', s.as.owner))[0].data.grp_pay, 5_000_00);
  assert.deepEqual(await s.broken(), []);
});
