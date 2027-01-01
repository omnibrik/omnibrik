// Обслуживание по договору: клиент, регулярные работы, документы, доплата, счёт за месяц и продление под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { calc } from '@crm/shared/expr';
import type { Json } from '@crm/shared/fields';
import type { Step } from '@crm/shared/process';
import { nextMonth } from '../src/modules/config/recipes/terms.ts';
import { answer, figures, letters, screens, wake } from './business-deals-kit.ts';
import { day, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const office = async (): Promise<Stand> => { const x = await Stand.of('accounting', ['maker', 'helper', 'owner']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });
const one = async (s: Stand, base: string, n = 0) => (await s.rows(base))[n].data;
const plus = (d: string, months: number) => String(calc(`плюсмесяцев("${d}"; ${months})`, () => null));

test('следующая дата: 31 число не превращается в 28-е, а исправленная руками дата становится новым началом', () => {
  const next = (row: Record<string, Json>): Record<string, Json> => {
    const data: Record<string, Json> = {};
    for (const s of nextMonth('x', { date: 'row.at', from: 'row.from', months: 'row.months' }) as Extract<Step, { kind: 'calc' }>[]) data[s.field.id] = calc(s.expr, (r) => (r.startsWith('row.') ? row[r.slice(4)] : data[r.slice(5)])) as Json;
    return { at: data.x_next, from: data.x_from, months: row.months };
  };
  const walk = (at: string, months: number, times: number) => { let row: Record<string, Json> = { at, months }; return Array.from({ length: times }, () => (row = next(row)).at); };
  assert.deepEqual(walk('2027-01-31', 1, 5), ['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30']);
  assert.deepEqual(walk('2027-01-30', 1, 3), ['2027-02-28', '2027-03-30', '2027-04-30']);
  assert.deepEqual(walk('2026-11-30', 3, 3), ['2027-02-28', '2027-05-30', '2027-08-30']);
  assert.equal(walk('2027-01-31', 1, 60).at(-1), '2032-01-31');
  assert.equal(walk('2028-02-29', 12, 4).at(-1), '2032-02-29');
  assert.deepEqual(next({ at: '2027-03-10', from: '2027-01-31', months: 1 }), { at: '2027-04-10', from: '2027-03-10', months: 1 });
  assert.equal(next({ at: '2027-03-10' }).at, '2027-04-10', 'период не вписали: каждый месяц');
});

test('подключили клиента, регулярная работа открылась сама, документы собраны, управляющий проверил, результат ушёл', async () => {
  const s = await office();
  const { maker, helper, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  await s.start('service_new', { svn_name: 'Кофейня', svn_phone: '+77010000001', svn_who: maker.id, svn_what: 'Зарплата и отчёты', svn_fee: 50_000_00, svn_bill: day(9) }, owner);
  await s.done(maker, 'вписывает регулярные работы', { sva_said: 'add', sva_work: 'Зарплата', sva_next: day(3), sva_months: 1, sva_days: 7, sva_docs: 'Табель', sva_check: true });
  await s.done(maker, 'Уже добавлено: 1', { sva_said: 'add', sva_work: 'Отчёт за квартал', sva_next: day(60), sva_months: 3, sva_days: 10 });
  await s.done(maker, 'Уже добавлено: 2', { sva_said: 'done' });
  assert.deepEqual((await s.rows('regular_works', maker)).map((r) => [r.data.rwk_name, r.data.rwk_start]).sort(), [['Зарплата', day(-4)], ['Отчёт за квартал', day(50)]]);
  await s.tick();
  await s.tick();
  // Срок ближе, чем «начинать за»: работа всё равно открылась, один раз, а срок ушёл на месяц.
  const works = await s.rows('service_works');
  assert.deepEqual(works.map((r) => [r.data.swk_name, r.data.swk_until, r.data.swk_who]), [[`Зарплата, ${calc(`месяц("${day(3)}")`, () => null)}`, day(3), maker.id]]);
  assert.equal((await one(s, 'regular_works')).rwk_next, plus(day(3), 1));

  await s.done(helper, 'Нужно: Табель. Написать клиенту некуда', { svw_said: 'part', svw_miss: 'Табель за вторую неделю', svw_day: day(2) });
  assert.deepEqual([(await one(s, 'service_works')).swk_status, (await one(s, 'service_works')).swk_need], ['docs', 'Табель за вторую неделю']);
  assert.ok((await s.notices(owner)).some((x) => x.startsWith('Срок под угрозой')) && (await s.notices(maker)).some((x) => x.startsWith('Срок под угрозой')));
  const line = letters();
  await wake(s);
  assert.match(line.sent.at(-1)!.text, /Чтобы сделать «Зарплата, .+» к .+ нужно от вас: Табель за вторую неделю/);
  line.off();
  await s.done(helper, 'Сообщение клиенту ушло', { svw_said: 'all' });
  await s.done(maker, 'делает: Зарплата', { svw_state: 'need', svw_docs_more: 'Больничный лист' });
  await s.done(helper, 'Нужно: Больничный лист', { svw_said: 'all' });
  await s.done(maker, 'делает: Зарплата', { svw_state: 'ready', svw_note: 'Ведомость готова' });
  await s.decide(owner, 'проверяет перед сдачей', false, 'Нет премии');
  assert.equal((await one(s, 'service_works')).swk_status, 'do');
  await s.done(maker, 'делает: Зарплата', { svw_state: 'ready', svw_note: 'Премия добавлена' });
  await s.decide(owner, 'проверяет перед сдачей', true);
  assert.deepEqual([(await one(s, 'service_works')).swk_status, (await one(s, 'service_works')).swk_done, (await one(s, 'service_works')).swk_note], ['done', day(0), 'Премия добавлена']);

  // Пауза: новых работ нет, а срок не застревает в прошлом.
  const [client] = await s.rows('clients');
  await s.edit('clients', client.id, { svc_state: 'pause' }, owner);
  const [rule] = await s.rows('regular_works');
  await s.move('regular_works', rule.id, 'rwk_next', day(-70));
  await s.edit('regular_works', rule.id, { rwk_days: 5 }, owner);
  await s.tick();
  assert.equal((await s.rows('service_works')).length, 1);
  assert.ok((await one(s, 'regular_works')).rwk_next > day(0));
  assert.deepEqual(await s.broken(), []);

  assert.deepEqual(Object.keys(await screens(s, maker)), ['Мои работы и сроки']);
  assert.deepEqual(Object.keys(await screens(s, helper)), ['Документы и счета клиентов']);
  assert.ok('Обслуживание сегодня' in (await screens(s, owner)));
  assert.deepEqual((await figures(owner))['Работы по специалистам'].rows.map((r) => r.cells[0][0].v), [1]);
});

test('работа за доплату: клиент согласился сам, в счёт за месяц она попала ровно один раз', async () => {
  const s = await office();
  const { maker, helper, owner } = s.as;
  await s.start('service_new', { svn_name: 'Кофейня', svn_phone: '+77010000001', svn_who: maker.id, svn_fee: 50_000_00, svn_bill: day(9) }, owner);
  await s.done(maker, 'вписывает регулярные работы', { sva_said: 'done' });
  assert.equal((await s.link('service_ask', { svq_name: 'Кофейня', svq_phone: '+77010000001', svq_ask: 'Нужна справка для банка' })).status, 200);
  assert.deepEqual([(await s.rows('clients')).length, (await one(s, 'service_works')).swk_status, (await one(s, 'service_works')).swk_who], [1, 'ask', maker.id]);
  await s.done(maker, 'отвечает клиенту: Кофейня', { svq_kind: 'extra', svq_title: 'Справка для банка', svq_until: day(4), svq_sum: 8_000_00 });
  await answer(s, 'service_ask', { svq_said: 'change', svq_wish: 'Можно завтра?' });
  await s.done(maker, 'Клиент просит: Можно завтра?', { svq_title: 'Справка для банка', svq_until: day(1), svq_sum: 10_000_00 });
  assert.ok((await answer(s, 'service_ask', { svq_said: 'yes' })).includes('Справка для банка'));
  assert.deepEqual([(await one(s, 'service_works')).swk_status, (await one(s, 'service_works')).swk_sum, (await one(s, 'service_works')).swk_until], ['do', 10_000_00, day(1)]);
  // Вторая работа ещё не сдана: в этот счёт она не войдёт.
  const [client] = await s.rows('clients');
  await s.start('service_extra', { svq_client: [client.id], svq_title: 'Анализ расходов', svq_until: day(20), svq_sum: 30_000_00 }, maker);
  await s.done(maker, 'узнаёт, согласен ли клиент на доплату: Анализ расходов', { svq_said: 'yes' });
  await s.done(maker, 'делает: Справка для банка', { svw_state: 'ready', svw_note: 'Справка у вас на почте' });
  await s.done(helper, 'отправляет результат клиенту');

  await s.move('clients', client.id, 'svc_bill', day(-1));
  await s.edit('clients', client.id, { cl_note: 'Платят вовремя' }, owner);
  await s.tick();
  await s.tick();
  const month = calc(`месяц("${day(-1)}")`, () => null);
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum, r.data.pm_until]), [[`Обслуживание, ${month} и работы за доплату`, 60_000_00, day(5)]]);
  assert.deepEqual((await s.rows('service_works')).map((r) => !!r.data.swk_billed), [true, false]);
  assert.equal((await one(s, 'clients')).svc_bill, plus(day(-1), 1));
  await s.done(helper, 'отправляет клиенту счёт за месяц: Кофейня');
  // Дату вернули назад по ошибке: второго счёта за тот же месяц нет, и управляющий об этом знает.
  await s.move('clients', client.id, 'svc_bill', day(-1));
  await s.t.sql`delete from date_runs where row_id = ${client.id}`;
  await s.edit('clients', client.id, { cl_note: 'Дату вернули' }, owner);
  await s.tick();
  assert.equal((await s.rows('payments')).length, 1);
  assert.ok((await s.notices(owner)).some((x) => x.includes('он уже есть: Кофейня')));
  // Следующий месяц: только плата, прежняя доплата второй раз не взята.
  await s.move('clients', client.id, 'svc_bill', day(-2));
  await s.edit('clients', client.id, { cl_note: 'Следующий месяц' }, owner);
  await s.tick();
  assert.deepEqual((await s.rows('payments')).map((r) => r.data.pm_sum), [60_000_00, 50_000_00]);
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, helper);
  assert.deepEqual(await s.money(), [['income', 60_000_00]]);
  // Пауза: дата идёт дальше, а счёта нет.
  await s.edit('clients', client.id, { svc_state: 'pause' }, owner);
  await s.move('clients', client.id, 'svc_bill', day(-3));
  await s.edit('clients', client.id, { cl_note: 'Пауза' }, owner);
  await s.tick();
  assert.equal((await s.rows('payments')).length, 2);
  assert.ok((await one(s, 'clients')).svc_bill > day(0));
  assert.deepEqual(await s.broken(), []);
});

test('права, вопрос без доплаты, отказ от доплаты, продление и уход клиента', async () => {
  const s = await office();
  const { maker, helper, owner } = s.as;
  const [mine, far] = [await s.add('clients', { cl_name: 'Кофейня', cl_phone: '+77010000001', svc_access: 'Пароль-77', svc_fee: 50_000_00 }, owner), await s.add('clients', { cl_name: 'Пекарня', cl_phone: '+77010000002' }, owner)];
  await s.start('service_new', { svn_client: [mine], svn_who: maker.id, svn_fee: 50_000_00, svn_bill: day(9), svn_until: day(20) }, owner);
  await s.done(maker, 'вписывает регулярные работы для клиента Кофейня', { sva_said: 'done' });
  // Специалист видит только своих и не видит платы, помощник не видит доступов, оплаты видит он, а не специалист.
  const seen = await s.rows('clients', maker);
  assert.deepEqual([seen.map((r) => r.id), seen[0].data.svc_fee ?? null], [[mine], null]);
  assert.notEqual((await maker.post(`/bases/${await s.base('payments')}/query`, {})).status, 200);
  const list = await s.rows('clients', helper);
  assert.ok(list.some((r) => r.id === far) && !('svc_access' in list.find((r) => r.id === mine)!.data) && list.every((r) => !('svc_fee' in r.data)));
  assert.notEqual((await helper.get('/finance/operations')).status, 200);

  await s.link('service_ask', { svq_name: 'Новый', svq_phone: '+77010000009', svq_ask: 'Сколько стоит?' });
  assert.equal((await s.rows('clients')).length, 3);
  await s.done(maker, 'отвечает клиенту: Новый', { svq_kind: 'answer', svq_answer: 'Пришлём расчёт' });
  await s.done(maker, 'отвечает клиенту сам: Новый, +7 701 000 00 09. Пришлём расчёт').catch(() => s.done(maker, 'отвечает клиенту сам: Новый'));
  await s.link('service_ask', { svq_name: 'Кофейня', svq_phone: '+77010000001', svq_ask: 'Проверьте договор' });
  await s.done(maker, 'отвечает клиенту: Кофейня', { svq_kind: 'work', svq_title: 'Проверить договор', svq_until: day(2) });
  await s.done(maker, 'делает: Проверить договор', { svw_state: 'off' });
  await s.start('service_extra', { svq_client: [mine], svq_title: 'Свод за три года', svq_until: day(9), svq_sum: 90_000_00 }, maker);
  await s.done(maker, 'узнаёт, согласен ли клиент', { svq_said: 'no', svq_why: 'price' });
  assert.deepEqual((await s.rows('service_works')).map((r) => r.data.swk_status), ['done', 'off', 'off']);

  await s.tick();
  await s.done(owner, 'продлевает договор: Кофейня', { sve_said: 'next', sve_day: day(400), sve_fee: 60_000_00 });
  const card = async () => (await s.rows('clients')).find((r) => r.id === mine)!.data;
  assert.deepEqual([(await card()).svc_until, (await card()).svc_fee], [day(400), 60_000_00]);
  await s.move('clients', mine, 'svc_until', day(10));
  await s.tick();
  await s.done(owner, 'продлевает договор', { sve_said: 'off', sve_why: 'own' });
  assert.deepEqual([(await card()).svc_state, (await card()).svc_why], ['off', 'own']);
  await s.skip();
  assert.deepEqual([await s.tasks(owner), await s.broken()], [[], []]);
});

test('счёт отменили и вернули день: он выставлен заново вместе с доплатой; после паузы работы не просят вписать снова; новый клиент виден тому, кто отвечает', async () => {
  const s = await office();
  const { maker, owner } = s.as;
  const late = await owner.post(`/processes/${await s.process('service_new')}/start`, { data: { svn_name: 'Бар', svn_phone: '+77010000005', svn_who: maker.id, svn_fee: 1_000_00, svn_bill: day(9), svn_until: day(-1) } });
  await s.rest();
  assert.ok(late.status < 300);
  assert.match((await s.requests()).at(-1)!.result!, /Этот договор уже закончился/);
  await s.start('service_new', { svn_name: 'Кофейня', svn_phone: '+77010000001', svn_who: maker.id, svn_fee: 50_000_00, svn_bill: day(9) }, owner);
  await s.done(maker, 'вписывает регулярные работы', { sva_said: 'add', sva_work: 'Зарплата', sva_next: day(60), sva_months: 1, sva_days: 7 });
  await s.done(maker, 'Уже добавлено: 1', { sva_said: 'done' });
  const [client] = await s.rows('clients');
  await s.add('service_works', { swk_name: 'Справка', swk_client: [client.id], swk_kind: 'extra', swk_status: 'done', swk_sum: 10_000_00 }, owner);
  const date = day(-1);
  await s.edit('clients', client.id, { svc_bill: date }, owner);
  await s.tick();
  const bills = async () => (await s.rows('payments')).map((r) => [r.data.pm_sum, r.data.pm_status, r.data.svc_month]);
  assert.deepEqual(await bills(), [[60_000_00, 'wait', date]]);
  // Ошиблись в плате: счёт отменили, день вернули, и новый счёт снова с доплатой.
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'cancel' }, owner);
  assert.deepEqual((await s.rows('service_works')).map((r) => [!!r.data.swk_billed, r.data.swk_month ?? null]), [[false, null]]);
  await s.edit('clients', client.id, { svc_fee: 55_000_00, svc_bill: date }, owner);
  await s.tick();
  assert.deepEqual(await bills(), [[60_000_00, 'cancel', date], [65_000_00, 'wait', date]]);
  await s.edit('clients', client.id, { svc_state: 'pause' }, owner);
  await s.edit('clients', client.id, { svc_state: 'on' }, owner);
  assert.deepEqual((await s.tasks(maker)).filter((x) => x.title.includes('регулярные работы')), []);
  await s.link('service_ask', { svq_name: 'Новый', svq_phone: '+77010000009', svq_ask: 'Сколько стоит?' });
  assert.deepEqual((await s.rows('clients', maker)).map((r) => r.data.cl_name).sort(), ['Кофейня', 'Новый']);
  assert.deepEqual(await s.broken(), []);
});
