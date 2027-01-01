// Ремонт, изделия на заказ, мастера на выезд и перевозки: настоящие заявки под людьми нужных ролей, от обращения до денег.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { zoned } from '@crm/shared/zone';
import { companyZone } from '../src/core/lang.ts';
import { day, ok, phone, Stand, type Data } from './business-kit.ts';
import type { Client } from './helpers.ts';
import { upload } from './talk-kit.ts';

const stands: Stand[] = [];
/** Прошлая система закрывается, как только началась следующая: соединения с базой нужны и другим тестам. */
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const keep = async (s: Promise<Stand>): Promise<Stand> => { await clear(); const x = await s; stands.push(x); return x; };
after(clear);

/** Наступил день, до которого ждала заявка. */
const wake = async (s: Stand) => { await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null and isfinite(fire_at) and kind = 'time'`; await s.t.settle(); await s.t.settle(); };
const photo = (s: Stand, who: Client) => upload(s.t, who, 'фото.png', 'image/png');

/** Свободное время сотрудника в поле базы, самое позднее из показанных: до него точно больше двух дней. */
const free = async (s: Stand, base: string, field: string, who: Client, n = -1): Promise<string> => (await s.free((await s.names(base)).get(field)!, { who: who.id })).at(n)!;
/** Не позже завтрашнего дня: напоминание накануне уже не нужно. Своим людям можно назначить любое время, не только из списка. */
const soon = (h = 20): string => new Date(Math.floor(Date.now() / 60_000) * 60_000 + h * 3_600_000).toISOString();
/** Что человек видит в заявке, вместе с историей. Пробелы внутри чисел убраны: 10 000 и 1000000 ищут одинаково. */
const seen = async (who: Client, id: string): Promise<string> => JSON.stringify(await ok(who.get(`/requests/${id}`))).replace(/(?<=\d)[\s\u00a0\u202f](?=\d)/g, '');
const status = async (s: Stand, base: string, field: string): Promise<string[]> => (await s.rows(base)).map((r) => r.data[field]);

// ——— Ремонт ———

const LEAD = { rln_name: 'Анна Петрова', rln_phone: '+77010000001', rln_place: 'Садовая 5, квартира 12', rln_need: 'Ванная под ключ' };

test('ремонт: от заявки до сданного объекта, прораб не видит сумм', async () => {
  const s = await keep(Stand.of('repair', ['manager', 'foreman', 'owner'], { examples: true }));
  const { manager, foreman, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  assert.equal((await s.link('repair_link', LEAD)).status, 200);
  assert.deepEqual(await status(s, 'repair_objects', 'rob_status'), ['visit']);
  // Не дозвонились: через полдня позвонят снова. Просили позже: в названный день.
  await s.done(manager, 'договаривается о замере: Садовая 5', { rdl_said: 'none' });
  assert.deepEqual(await s.tasks(manager), []);
  await wake(s);
  await s.done(manager, 'договаривается о замере', { rdl_said: 'later', rdl_day: day(2) });
  await wake(s);
  const at = await free(s, 'repair_objects', 'rob_measure', foreman);
  await s.done(manager, 'договаривается о замере', { rdl_said: 'go', rdl_who: foreman.id, rdl_at: at });
  const [first] = await s.rows('repair_objects');
  assert.deepEqual([first.data.rob_measure, first.data.rob_foreman, first.data.rob_manager], [at, foreman.id, manager.id]);
  assert.ok((await s.notices(foreman)).some((x) => x.startsWith('Вам замер')));
  // Прораб уже видит объект и время, но не суммы. Второй замер на то же время к нему не встанет.
  const [own] = await s.rows('repair_objects', foreman);
  assert.deepEqual([own.data.rob_name, own.data.rob_phone, 'rob_sum' in own.data, 'rob_client' in own.data], ['Садовая 5, квартира 12', '+77010000001', false, false]);
  assert.ok(!(await s.free((await s.names('repair_objects')).get('rob_measure')!, { who: foreman.id })).includes(at));
  // Накануне: писать некуда, менеджер звонит. Потом едет прораб.
  await s.move('repair_objects', first.id, 'rob_measure', 23);
  await wake(s); await wake(s);
  await s.done(manager, 'напоминает заказчику о замере', { rdl_ready: 'yes' });
  await s.done(foreman, 'едет на замер: Садовая 5', { rdl_done: 'ok', rdl_need: 'Ванная 5 м², стены под плитку', rdl_photos: [await photo(s, foreman)] });
  await s.done(manager, 'готовит смету', { rof_sum: 9_000_00 });
  await s.done(manager, 'отправляет смету заказчику');
  // Думает, просит изменить, согласен.
  await s.done(manager, 'узнаёт, что решил заказчик', { rof_said: 'think', rof_day: day(3) });
  assert.deepEqual(await s.tasks(manager), []);
  await wake(s);
  await s.done(manager, 'узнаёт, что решил заказчик', { rof_said: 'change', rof_wish: 'Плитку дешевле' });
  await s.done(manager, 'готовит смету', { rof_sum: 8_000_00 });
  await s.done(manager, 'отправляет смету заказчику');
  await s.done(manager, 'узнаёт, что решил заказчик', { rof_said: 'yes' });
  await s.done(manager, 'подписывает договор', { rdl_foreman: foreman.id, rdl_start: day(0), rdl_until: day(60), rdl_prepay: 3_000_00, rdl_plan: 4_000_00, rdl_stages: true });
  const [open] = await s.rows('repair_objects');
  assert.deepEqual([open.data.rob_status, open.data.rob_sum, open.data.rob_until], ['work', 8_000_00, day(60)]);
  // Этапы встали сами, по типовому списку, и у каждого свой срок и прораб.
  const stages = await s.rows('repair_stages');
  assert.deepEqual([stages.length, stages[0].data.rst_name, stages[0].data.rst_until, stages.every((x) => x.data.rst_who === foreman.id)], [11, 'Демонтаж', day(5), true]);
  await s.done(manager, 'вписывает оплату за каждый');
  // Предоплата ждёт в «Оплатах», доход появится один раз, когда её отметят.
  const [pre] = await s.rows('payments');
  assert.deepEqual([pre.data.pm_what, pre.data.pm_sum, pre.data.pm_status, pre.data.rob_pay], ['Предоплата: Садовая 5, квартира 12', 3_000_00, 'wait', [open.id]]);
  await s.edit('payments', pre.id, { pm_status: 'paid' }, manager);
  assert.deepEqual(await s.money(), [['income', 3_000_00]]);
  // В заявке прораб видит только свой замер: ни сметы, ни предоплаты.
  const [deal] = (await s.requests()).filter((r) => r.process === 'repair_deal');
  const eyes = await seen(foreman, deal.id);
  assert.ok(!/8000|9000|3000|4000/.test(eyes), eyes.slice(0, 2000));
  assert.ok(/8000/.test(await seen(manager, deal.id)));

  // Оставим два этапа, остальные не нужны.
  for (const x of stages.slice(2)) await s.edit('repair_stages', x.id, { rst_status: 'off' }, manager);
  await s.edit('repair_stages', stages[0].id, { rst_sum: 2_000_00 }, manager);
  // Срок этапа: сначала не успели, и заказчика предупреждает менеджер. Потом готово, с фото.
  await s.move('repair_stages', stages[0].id, 'rst_until', day(0));
  await s.tick();
  assert.notEqual((await foreman.post(`/tasks/${(await s.task(foreman, 'отмечает, готов ли этап: Демонтаж')).id}/complete`, { data: { rdu_said: 'ready' } })).status, 200, 'без фото этап не сдать');
  await s.done(foreman, 'отмечает, готов ли этап: Демонтаж', { rdu_said: 'later', rdu_day: day(1), rdu_why: 'Не вывезли мусор' });
  await s.done(manager, 'предупреждает заказчика', {});
  await s.move('repair_stages', stages[0].id, 'rst_until', day(-1));
  await s.tick();
  await s.done(foreman, 'отмечает, готов ли этап: Демонтаж', { rdu_said: 'ready', rdu_photo: [await photo(s, foreman)] });
  await s.done(manager, 'принимает ли он этап: Демонтаж', { rac_said: 'fix', rac_what: 'Остался мусор на балконе' });
  await s.done(foreman, 'исправляет замечания: Остался мусор', { rac_fixed: [await photo(s, foreman)] });
  await s.done(manager, 'принимает ли он этап: Демонтаж', { rac_said: 'yes' });
  const [, bill] = await s.rows('payments');
  assert.deepEqual([bill.data.pm_what, bill.data.pm_sum, bill.data.pm_until, bill.data.pm_status], ['Садовая 5, квартира 12: Демонтаж', 2_000_00, day(3), 'wait']);
  assert.ok(!('rst_sum' in (await s.rows('repair_stages', foreman))[0].data));

  // Доп. работа: цену называет менеджер, без согласия не начинают.
  const extra = (what: string) => s.start('repair_extra', { rxw_object: [open.id], rxw_what: what }, foreman);
  await extra('Тёплый пол');
  await s.done(manager, 'называет цену и срок: Тёплый пол', { rxw_sum: 1_500_00, rxw_until: day(9), rxw_days: 2 });
  await s.done(manager, 'узнаёт, согласен ли заказчик', { rxw_said: 'no' });
  assert.ok((await s.notices(foreman)).some((x) => x.startsWith('Не делаем')));
  assert.equal((await s.rows('repair_stages')).length, 11);
  await extra('Перенести розетки');
  await s.done(manager, 'называет цену и срок: Перенести розетки', { rxw_sum: 500_00, rxw_until: day(9), rxw_days: 2 });
  await s.done(manager, 'узнаёт, согласен ли заказчик', { rxw_said: 'yes' });
  assert.ok((await s.notices(foreman)).some((x) => x.startsWith('Можно начинать: Перенести розетки')));
  const total = (await s.rows('repair_objects'))[0].data;
  assert.deepEqual([total.rob_extra, total.rob_total, total.rob_paid, total.rob_left, total.rob_until].map((x) => (typeof x === 'string' && x.length < 10 ? Number(x) : x)), [500_00, 8_500_00, 3_000_00, 5_500_00, day(62)]);

  // Чеки: расход сразу в объекте и в финансах. Сверх плана решает управляющий, свои деньги возвращают.
  const spend = (sum: number, more: Data = {}) => s.start('repair_cost', { spd_for: [open.id], spd_what: 'Плитка', spd_kind: 'stuff', spd_sum: sum, ...more }, foreman);
  await spend(1_000_00, { spd_own: true });
  assert.deepEqual((await s.money()).length, 1, 'пока деньги не вернули, расхода нет');
  await s.done(owner, 'возвращает деньги', {});
  await spend(3_500_00, { spd_kind: 'crew' });
  await s.decide(owner, 'согласует расход сверх плана', false);
  assert.deepEqual([(await s.rows('repair_objects'))[0].data.rob_spent, await s.money()], [1_000_00, [['income', 3_000_00], ['expense', 1_000_00]]]);
  await spend(3_500_00, { spd_kind: 'crew' });
  await s.decide(owner, 'согласует расход сверх плана', true);
  assert.deepEqual([(await s.rows('repair_objects'))[0].data.rob_spent, await s.money()], [4_500_00, [['income', 3_000_00], ['expense', 1_000_00], ['expense', 3_500_00]]]);
  assert.equal(Number((await s.rows('repair_objects', owner))[0].data.rob_profit), 4_000_00);
  assert.ok(!('rob_profit' in (await s.rows('repair_objects', manager))[0].data));

  // Последние этапы приняты: объект сдан.
  const live = (await s.rows('repair_stages')).filter((x) => x.data.rst_status === 'plan');
  assert.deepEqual(live.map((x) => x.data.rst_name).sort(), ['Перенести розетки', 'Черновая электрика и сантехника']);
  for (const x of live) {
    await s.edit('repair_stages', x.id, { rst_status: 'ready' }, foreman);
    await s.done(foreman, 'прикладывает фото этапа', { rac_photo: [await photo(s, foreman)] });
    await s.done(manager, `принимает ли он этап: ${x.data.rst_name}`, { rac_said: 'yes' });
  }
  await s.done(manager, 'сдаёт объект: Садовая 5', { rac_sure: 'yes' });
  assert.deepEqual(await status(s, 'repair_objects', 'rob_status'), ['done']);
  assert.deepEqual((await s.rows('payments')).map((r) => r.data.pm_sum), [3_000_00, 2_000_00, 500_00]);
  assert.deepEqual([await s.broken(), await s.tasks(foreman), await s.tasks(manager), await s.tasks(owner)], [[], [], [], []]);
});

test('ремонт: отказ с причиной, отмена во время ожидания, перенос дня, со связью и без прораба', async () => {
  const s = await keep(Stand.of('repair', ['manager', 'foreman', 'owner'], { examples: false }));
  const { manager, foreman } = s.as;
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' });
  const fresh = async (place: string, client: string = anna) => { await s.start('repair_new', { rnw_client: [client], rnw_place: place, rnw_need: 'Кухня' }, manager); return (await s.rows('repair_objects')).at(-1)!; };
  const one = await fresh('Парковая 1');
  assert.deepEqual([one.data.rob_phone, one.data.rob_manager, one.data.rob_client], ['+77010000001', manager.id, [anna]]);
  await s.done(manager, 'договаривается о замере: Парковая 1', { rdl_said: 'no', rdl_why: 'price' });
  assert.deepEqual([(await s.rows('repair_objects'))[0].data.rob_status, (await s.rows('repair_objects'))[0].data.rob_why], ['lost', 'price']);
  // Второй раз тот же телефон второго клиента не заводит.
  await s.start('repair_new', { rnw_name: 'Анна', rnw_phone: '+77010000001', rnw_place: 'Парковая 2' }, manager);
  assert.equal((await s.rows('clients')).length, 1);
  // Со связью клиент получает сообщения сам, и лишних задач нет. День перенесли в карточке: напоминание подождёт.
  const line = phone();
  await s.done(manager, 'договаривается о замере: Парковая 2', { rdl_said: 'go', rdl_who: foreman.id, rdl_at: await free(s, 'repair_objects', 'rob_measure', foreman) });
  const two = (await s.rows('repair_objects'))[1];
  await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null and kind = 'time'`;
  await s.t.settle();
  await wake(s);
  assert.deepEqual([line.sent, await s.tasks(foreman)], [[], []], 'до выезда ещё далеко');
  await s.move('repair_objects', two.id, 'rob_measure', 20);
  await wake(s); await wake(s);
  assert.match(line.sent[0].text, /^Здравствуйте! Напоминаем: приедем на замер .+Парковая 2/);
  assert.deepEqual(await s.tasks(manager), []);
  await s.done(foreman, 'едет на замер: Парковая 2', { rdl_done: 'ok', rdl_need: 'Кухня 9 м²' });
  await s.done(manager, 'готовит смету', { rof_sum: 5_000_00 });
  assert.match(line.sent[1].text, /Смета по объекту «Парковая 2» готова/);
  line.off();
  // Заказчик думает, а заказ тем временем отменили на доске: больше не звонят.
  await s.done(manager, 'узнаёт, что решил заказчик', { rof_said: 'think', rof_day: day(5) });
  await s.edit('repair_objects', two.id, { rob_status: 'lost' }, manager);
  await wake(s);
  assert.deepEqual(await s.tasks(manager), []);
  // Без типового списка и предоплаты договор тоже проходит.
  await fresh('Парковая 3', await s.add('clients', { cl_name: 'Борис', cl_phone: '+77010000002' }));
  await s.done(manager, 'договаривается о замере: Парковая 3', { rdl_said: 'go', rdl_who: foreman.id, rdl_at: soon(20) });
  await s.done(foreman, 'едет на замер: Парковая 3', { rdl_done: 'move' });
  await s.done(manager, 'договаривается о замере: Парковая 3', { rdl_said: 'go', rdl_who: foreman.id, rdl_at: soon(21) });
  await s.done(foreman, 'едет на замер: Парковая 3', { rdl_done: 'ok', rdl_need: 'Санузел' });
  await s.done(manager, 'готовит смету', { rof_sum: 1_000_00 });
  await s.done(manager, 'отправляет смету заказчику');
  await s.done(manager, 'узнаёт, что решил заказчик', { rof_said: 'yes' });
  await s.done(manager, 'подписывает договор', { rdl_foreman: foreman.id, rdl_start: day(0), rdl_until: day(9), rdl_stages: false });
  assert.deepEqual([(await s.rows('repair_stages')).length, (await s.rows('payments')).length], [0, 0]);
  assert.deepEqual(await s.broken(), []);
});

// ——— Изделия на заказ ———

/** Так отвечает клиент по личной ссылке. Ссылку получает тот, кто ведёт заказ. */
async function answer(s: Stand, fix = ''): Promise<string> {
  const [t] = await s.t.sql`select token, title from tasks where external is not null and status = 'open'`;
  const r = await s.t.app.inject({ method: 'POST', url: `/api/x/${t.token}`, headers: { 'x-crm': '1' }, payload: { data: fix ? { mmk_ok_said: 'fix', mmk_ok_fix: fix } : { mmk_ok_said: 'yes' } }, remoteAddress: '10.9.0.1' });
  assert.equal(r.statusCode, 200, r.body);
  await s.t.settle();
  return t.title;
}

test('изделие на заказ: замер, расчёт, предоплата, согласие по ссылке, цех, монтаж, остаток и гарантия', async () => {
  const s = await keep(Stand.of('custom_made', ['manager', 'master', 'shopfloor', 'owner']));
  const { manager, master, shopfloor, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  assert.equal((await s.link('made_link', { mln_name: 'Анна', mln_phone: '+77010000001', mln_what: 'Кухня', mln_place: 'Садовая 5', mln_size: '3 метра' })).status, 200);
  const at = soon(2);
  await s.done(manager, 'договаривается о замере: Кухня, Садовая 5', { mdl_said: 'go', mdl_who: master.id, mdl_at: at });
  await s.done(master, 'едет на замер: Кухня', { mdl_done: 'ok', mdl_size: 'Кухня 3,2 м, белая', mdl_files: [await photo(s, master)] });
  await s.done(manager, 'считает цену: Кухня. Кухня 3,2 м', { mof_sum: 10_000_00 });
  await s.done(manager, 'отправляет расчёт', {});
  await s.done(manager, 'узнаёт, что решил клиент', { mof_said: 'yes' });
  await s.done(manager, 'оформляет заказ', { mdl_until: day(20), mdl_prepay: 4_000_00, mdl_months: 24 });
  // Пока предоплаты нет, цех заказа не получает.
  const [pre] = await s.rows('payments');
  assert.deepEqual([pre.data.pm_what, pre.data.pm_sum, pre.data.pm_status], ['Предоплата: Кухня', 4_000_00, 'wait']);
  assert.deepEqual([await s.tasks(shopfloor), await status(s, 'made_orders', 'mko_status')], [[], ['pay']]);
  await s.edit('payments', pre.id, { pm_status: 'paid' }, manager);
  assert.deepEqual(await s.money(), [['income', 4_000_00]]);
  // Деньги пришли, и это видно на доске: теперь ждём ответа о размерах. Спросить может и менеджер.
  assert.deepEqual(await status(s, 'made_orders', 'mko_status'), ['check']);
  assert.match((await s.task(manager, 'проверяет размеры вместе с клиентом: Кухня')).title, /Написать клиенту некуда/);
  // Клиент заметил ошибку, размеры исправили, и он согласен.
  assert.match(await answer(s, 'Не белая, а серая'), /Кухня 3,2 м, белая/);
  await s.done(manager, 'исправляет размеры по замечанию клиента: Кухня. Не белая, а серая', { mmk_size: 'Кухня 3,2 м, серая' });
  assert.deepEqual(await s.tasks(shopfloor), []);
  assert.match(await answer(s), /серая/);
  assert.deepEqual(await status(s, 'made_orders', 'mko_status'), ['make']);

  // Цех видит размеры и срок, но не цену, не адрес и не телефон. Мастер не видит цены.
  const [shop] = await s.rows('made_orders', shopfloor);
  assert.deepEqual([shop.data.mko_size, ...['mko_sum', 'mko_phone', 'mko_place', 'mko_left', 'mko_client'].map((k) => k in shop.data)], ['Кухня 3,2 м, серая', false, false, false, false, false]);
  const [his] = await s.rows('made_orders', master);
  assert.deepEqual([his.data.mko_place, 'mko_sum' in his.data, 'mko_paid' in his.data], ['Садовая 5', false, false]);
  await s.done(shopfloor, 'изготавливает: Кухня', { mmk_said: 'late', mmk_day: day(25), mmk_why: 'Нет фурнитуры' });
  await s.done(manager, 'предупреждает клиента о новом сроке', { mmk_until: day(28) });
  assert.equal((await s.rows('made_orders'))[0].data.mko_until, day(28));
  await s.done(shopfloor, 'изготавливает: Кухня', { mmk_said: 'ready' });
  const [make] = (await s.requests()).filter((r) => r.process === 'made_make');
  const eyes = await seen(shopfloor, make.id);
  assert.ok(!/10000(?!\d)|1000000|4000|77010000001/.test(eyes), eyes.slice(0, 1500));

  // Монтаж: сначала не попали, потом замечания, потом принято. Остаток взяли на месте.
  const go = (h: number) => s.done(manager, 'договаривается о монтаже', { mft_said: 'go', mft_who: master.id, mft_at: soon(h) });
  await go(20);
  await s.done(master, 'ставит или отдаёт заказ', { mft_done: 'move' });
  await go(21);
  await s.done(master, 'ставит или отдаёт заказ', { mft_done: 'fix', mft_claim: 'Скол на фасаде' });
  await s.done(manager, 'решает, как исправить: Скол', { mft_plan_note: 'Заменим фасад' });
  await go(22);
  assert.match(JSON.stringify(await s.task(master, 'ставит или отдаёт заказ')), /К оплате: 6.000/);
  await s.done(master, 'ставит или отдаёт заказ', { mft_done: 'ok', mft_photo: [await photo(s, master)], mfp_paid: 'now', mfp_total: 5_000_00, mfp_pay: day(5) });
  // Взяли не всё: цена прежняя, остальное ждут к сроку.
  const rest = (await s.rows('payments')).at(-1)!;
  assert.deepEqual([rest.data.pm_what, rest.data.pm_sum, rest.data.pm_status, rest.data.pm_until, (await s.rows('made_orders'))[0].data.mko_sum], ['Остаток: Кухня', 1_000_00, 'wait', day(5), 10_000_00]);
  await s.edit('payments', rest.id, { pm_status: 'paid' }, manager);
  assert.deepEqual(await s.money(), [['income', 4_000_00], ['income', 5_000_00], ['income', 1_000_00]]);
  const [done] = await s.rows('made_orders');
  assert.deepEqual([done.data.mko_status, Number(done.data.mko_left), done.data.mko_warranty.slice(0, 4)], ['done', 0, String(Number(day(0).slice(0, 4)) + 2)]);

  // Гарантия: выезд, фото, счёт обращений. Платный ремонт тоже попадает в доход один раз.
  await s.start('made_warranty', { mwr_order: [done.id], mwr_what: 'Просела дверца' }, manager);
  const other = await s.t.user({ roles: ['master'], name: 'Второй мастер' });
  assert.deepEqual(await status(s, 'made_orders', 'mko_status'), ['fix']);
  await s.done(manager, 'договаривается о выезде по гарантии', { mwr_said: 'go', mwr_who: other.id, mwr_at: soon(5) });
  await s.done(other, 'исправляет: Просела дверца', { mwr_done: 'ok', mwr_proof: [await photo(s, other)], mwr_sum: 500_00 });
  const [after] = await s.rows('made_orders', owner);
  // Чинил другой, а в заказе по-прежнему тот, кто ставил, и его день: по ним видно, к чьим заказам возвращаются.
  assert.deepEqual([after.data.mko_status, after.data.mko_fixes, after.data.mko_who, after.data.mko_gwho, after.data.mko_fit === done.data.mko_fit], ['done', 1, master.id, other.id, true]);
  assert.deepEqual((await s.money()).slice(2), [['income', 1_000_00], ['income', 500_00]]);
  assert.deepEqual([await s.broken(), await s.tasks(manager), await s.tasks(master), await s.tasks(shopfloor)], [[], [], [], []]);
});

test('изделие на заказ: без замера и предоплаты, заберут сами, остаток в долг и отменённая предоплата', async () => {
  const s = await keep(Stand.of('custom_made', ['manager', 'master', 'shopfloor', 'owner']));
  const { manager, shopfloor, owner } = s.as;
  const order = async (what: string, prepay?: number) => {
    await s.start('made_new', { mnw_name: 'Пётр', mnw_phone: '+77010000003', mnw_what: what, mnw_place: 'Парковая 2', mnw_size: '80 на 200' }, manager);
    await s.done(manager, `договаривается о замере: ${what}`, { mdl_said: 'skip' });
    await s.done(manager, 'считает цену', { mof_sum: 2_000_00 });
    await s.done(manager, 'отправляет расчёт', {});
    await s.done(manager, 'узнаёт, что решил клиент', { mof_said: 'yes' });
    await s.done(manager, 'оформляет заказ', { mdl_until: day(9), mdl_months: 12, ...(prepay ? { mdl_prepay: prepay } : {}) });
  };
  await order('Дверь');
  assert.equal((await s.rows('payments')).length, 0);
  // Клиент без мессенджера ответил по телефону.
  await s.done(manager, 'проверяет размеры вместе с клиентом: Дверь', { mmk_ok_said: 'yes' });
  await s.done(shopfloor, 'изготавливает: Дверь', { mmk_said: 'ready' });
  await s.done(manager, 'договаривается о монтаже: Дверь', { mft_said: 'self' });
  await s.done(manager, 'ставит или отдаёт заказ: Дверь', { mft_done: 'ok', mft_photo: [await photo(s, manager)], mfp_paid: 'later' });
  const [debt] = await s.rows('payments');
  assert.deepEqual([debt.data.pm_what, debt.data.pm_sum, debt.data.pm_status, debt.data.pm_until, await s.money()], ['Остаток: Дверь', 2_000_00, 'wait', day(3), []]);
  await s.move('payments', debt.id, 'pm_until', day(-2));
  await s.tick();
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
  // Платить не будут: что с долгом, решает управляющий.
  await s.done(owner, 'решает, что с долгом', { pl_plan: 'off' });
  assert.equal((await s.rows('payments'))[0].data.pm_status, 'cancel');
  // Предоплаты не будет: менеджер решает, делать ли без неё. Отказ: цех заказа не увидел.
  await order('Шкаф', 500_00);
  assert.equal((await s.rows('clients')).length, 1);
  const pre = (await s.rows('payments'))[1].id;
  await s.move('payments', pre, 'pm_until', day(-2));
  await s.tick();
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
  await s.done(owner, 'решает, что с долгом', { pl_plan: 'off' });
  assert.deepEqual(await status(s, 'made_orders', 'mko_status'), ['done', 'pay']);
  await s.done(manager, 'решает, что с заказом: предоплаты не будет. Шкаф', { mmk_plan: 'off' });
  assert.deepEqual([await status(s, 'made_orders', 'mko_status'), await s.tasks(shopfloor), await s.money()], [['done', 'lost'], [], []]);
  assert.deepEqual(await s.broken(), []);
});

// ——— Мастера на выезд и уборка ———

const reveal = async (s: Stand, who: Client, row: string, field: string) => who.post(`/rows/${row}/reveal`, { field: (await s.names('field_jobs')).get(field) });

test('выезд: клиент вызвал сам, мастер подтвердил, сделал в два приезда, деньги в доходе один раз', async () => {
  const s = await keep(Stand.of('field_service', ['dispatcher', 'master', 'owner'], { examples: true }));
  const { dispatcher, master, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const [visit] = await s.rows('price_list');
  // Примеры из разных дел клиентам не видны, пока хозяин не отметил свои.
  assert.deepEqual((await s.rows('price_list')).filter((x) => x.data.sv_open), []);
  await s.edit('price_list', visit.id, { sv_open: true }, owner);
  // Клиент видит только свободное время. Мастер один, поэтому занятое время второму не предложат.
  const [at] = await s.open('crew_link', 'jln_at', { service: visit.id });
  const lead = (n: number, when: string) => s.link('crew_link', { jln_name: 'Анна', jln_phone: `+7701000000${n}`, jln_service: [visit.id], jln_place: 'Садовая 5', jln_need: 'Течёт кран', jln_at: when });
  assert.equal((await lead(1, at)).status, 200);
  assert.ok(!(await s.open('crew_link', 'jln_at', { service: visit.id })).includes(at));
  assert.equal((await lead(2, at)).status, 400);
  const [first] = await s.rows('field_jobs');
  assert.deepEqual([first.data.job_name, first.data.job_who, first.data.job_at, first.data.job_status, first.data.job_phone], ['Вызов мастера и осмотр', master.id, at, 'wait', '+77010000001']);
  assert.ok((await s.notices(master)).some((x) => x.startsWith('Новый выезд')));
  assert.ok((await s.notices(dispatcher)).some((x) => x.startsWith('Клиент вызвал мастера')));
  // Мастер видит свой выезд с адресом и телефоном, но не карточку клиента и не деньги. Код домофона открывает кнопкой.
  await s.edit('field_jobs', first.id, { job_entry: 'Код 45' }, dispatcher);
  const other = await s.add('field_jobs', { job_name: 'Чужой выезд', job_place: 'Парковая 1', job_who: owner.id, job_entry: 'Код 99' }, dispatcher);
  const mine = await s.rows('field_jobs', master);
  assert.deepEqual([mine.length, mine[0].data.job_place, ...['job_client', 'job_sum'].map((k) => k in mine[0].data)], [1, 'Садовая 5', false, false]);
  assert.ok(!JSON.stringify(mine).includes('Код 45'));
  assert.deepEqual((await reveal(s, master, first.id, 'job_entry')).body, { value: 'Код 45' });
  assert.ok((await reveal(s, master, other, 'job_entry')).status >= 400);
  assert.ok((await master.post(`/bases/${await s.base('clients')}/query`, {})).status >= 400);

  // Накануне: писать некуда, диспетчер звонит, мастер подтверждает.
  await s.move('field_jobs', first.id, 'job_at', 20);
  await s.tick();
  await s.done(dispatcher, 'напоминает клиенту о выезде: Садовая 5', { jrm_said: 'yes' });
  await s.done(master, 'подтверждает выезд: Вызов мастера', { jrm_can: 'yes' });
  assert.equal((await s.rows('field_jobs'))[0].data.job_status, 'sure');
  // Подошло время. Нужна деталь: время свободно, диспетчер назначает новый день в той же карточке.
  await s.move('field_jobs', first.id, 'job_at', -1);
  await s.tick();
  await s.done(master, 'едет и отмечает, что сделано: Вызов мастера', { jdn_said: 'more', jdn_did: 'Снял кран', jdn_rest: 'Нужен картридж', jdn_before: [await photo(s, master)] });
  const [half] = await s.rows('field_jobs');
  assert.deepEqual([half.data.job_status, half.data.job_at ?? null, half.data.job_did, !!half.data.job_was], ['more', null, 'Снял кран', true]);
  await s.done(dispatcher, 'договаривается о новом дне: Вызов мастера', { jdn_plan: 'go', jdn_new_who: master.id, jdn_new_at: soon(3) });
  assert.equal((await s.rows('field_jobs'))[0].data.job_status, 'wait');
  await s.move('field_jobs', first.id, 'job_at', -0.2);
  await s.tick();
  await s.done(master, 'едет и отмечает, что сделано: Вызов мастера', { jdn_said: 'done', jdn_did: 'Заменил картридж', jdn_before: [await photo(s, master)], jdn_after: [await photo(s, master)], jdn_paid: 'now', jdn_sum: 1_500_00 });
  const done = (await s.rows('field_jobs', owner)).find((r) => r.id === first.id)!;
  assert.deepEqual([done.data.job_status, done.data.job_service, done.data.job_sum, done.data.job_after.length, done.data.job_before.length], ['done', [visit.id], 1_500_00, 1, 1]);
  assert.deepEqual(await s.money(), [['income', 1_500_00]]);
  // Деньги пока у мастера: диспетчер видит это в списке и отмечает, когда он их сдал.
  assert.equal(done.data.job_cash, 'his');
  await s.edit('field_jobs', first.id, { job_cash: 'in' }, dispatcher);
  const [client] = await s.rows('clients');
  assert.deepEqual([client.data.cl_last, Number(client.data.job_ahead ?? 0)], [day(0), 0]);
  assert.deepEqual([await s.broken(), await s.tasks(dispatcher), await s.tasks(master)], [[], [], []]);
});

test('выезд: замена мастера, отмена, счёт компании, мастера не пускают в чужое', async () => {
  const s = await keep(Stand.of('field_service', ['dispatcher', 'master', 'owner'], { examples: true }));
  const { dispatcher, master, owner } = s.as;
  const second = await s.t.user({ roles: ['master'], name: 'Второй мастер' });
  const clean = (await s.rows('price_list')).find((r) => r.data.sv_name === 'Уборка квартиры')!;
  const call = (name: string, h: number, more: Data = {}) => s.start('crew_new', { jnw_name: name, jnw_phone: `+7701000001${h}`, jnw_service: [clean.id], jnw_who: master.id, jnw_at: soon(h), jnw_place: `Улица ${name}`, jnw_entry: `Ключ ${h}`, ...more }, dispatcher);
  await call('Ива', 20);
  const [ivy] = await s.rows('field_jobs');
  assert.deepEqual([ivy.data.job_name, ivy.data.job_status, (await reveal(s, master, ivy.id, 'job_entry')).body.value], ['Уборка квартиры', 'wait', 'Ключ 20']);
  // Тот же мастер в то же время второй раз не назначится.
  assert.equal((await dispatcher.post(`/processes/${await s.process('crew_new')}/start`, { data: { jnw_name: 'Клён', jnw_phone: '+77010000099', jnw_service: [clean.id], jnw_who: master.id, jnw_at: soon(21), jnw_place: 'Рядом' } })).status, 400);
  // Мастер заболел: диспетчер ставит другого, и выезд переходит к нему.
  await s.tick();
  await s.done(master, 'подтверждает выезд', { jrm_can: 'no', jrm_why: 'Заболел' });
  await s.done(dispatcher, 'ищет замену: Уборка квартиры', { jrm_new_who: second.id, jrm_new_at: soon(20) });
  assert.deepEqual([(await s.rows('field_jobs', master)).length, (await s.rows('field_jobs', second)).length], [0, 1]);
  assert.ok((await s.notices(second)).some((x) => x.startsWith('Новый выезд')));
  // Клиент заплатит компании: сумму ставит диспетчер, доход появляется один раз, когда деньги пришли.
  await s.done(dispatcher, 'напоминает клиенту', { jrm_said: 'yes' });
  await s.move('field_jobs', ivy.id, 'job_at', -1);
  await s.tick();
  await s.done(second, 'едет и отмечает, что сделано', { jdn_said: 'done', jdn_did: 'Убрали две комнаты', jdn_paid: 'office' });
  await s.done(dispatcher, 'выставляет оплату: Уборка квартиры', { jdn_total: 777_00, jdn_until: day(3) });
  const [debt] = await s.rows('payments');
  assert.deepEqual([debt.data.pm_what, debt.data.pm_sum, debt.data.pm_status, debt.data.pm_until, await s.money()], ['Уборка квартиры', 777_00, 'wait', day(3), []]);
  const [trip] = (await s.requests()).filter((r) => r.process === 'crew_done');
  const eyes = await seen(second, trip.id);
  assert.ok(!/77700|777(?!\d)/.test(eyes), eyes.slice(0, 1500));
  await s.edit('payments', debt.id, { pm_status: 'paid' }, dispatcher);
  assert.deepEqual(await s.money(), [['income', 777_00]]);

  // Клиент отменил накануне: время свободно, мастер знает. Отмена рукой в карточке делает то же самое.
  await call('Дуб', 22);
  await s.tick();
  await s.done(dispatcher, 'напоминает клиенту', { jrm_said: 'no' });
  await call('Сосна', 22);
  const pine = (await s.rows('field_jobs'))[2];
  await s.edit('field_jobs', pine.id, { job_status: 'cancel' }, dispatcher);
  const state = (await s.rows('field_jobs')).map((r) => [r.data.job_status, r.data.job_at ?? null, !!r.data.job_was]);
  assert.deepEqual(state.slice(1), [['cancel', null, true], ['cancel', null, true]]);
  assert.equal((await s.notices(master)).filter((x) => x.startsWith('Выезд отменили')).length, 2);
  // Никого не застали, и клиент передумал: денег и долга нет.
  await call('Ель', 5);
  const fir = (await s.rows('field_jobs'))[3];
  await s.move('field_jobs', fir.id, 'job_at', -1);
  await s.tick();
  await s.done(master, 'едет и отмечает, что сделано', { jdn_said: 'fail', jdn_why: 'Никто не открыл' });
  await s.done(dispatcher, 'договаривается о новом дне', { jdn_plan: 'stop' });
  assert.deepEqual([(await s.rows('field_jobs'))[3].data.job_status, (await s.rows('payments')).length, await s.broken()], ['cancel', 1, []]);
  assert.equal((await s.rows('regular_jobs', owner)).length, 0);
});

test('выезд по графику: диспетчер подтверждает, дата сдвигается сама, пропуск и уход клиента', async () => {
  const s = await keep(Stand.of('field_service', ['dispatcher', 'master', 'owner'], { examples: true }));
  const { dispatcher, master } = s.as;
  const line = phone();
  const [client] = [await s.add('clients', { cl_name: 'Офис на Лесной', cl_phone: '+77010000031' }, dispatcher)];
  const clean = (await s.rows('price_list')).find((r) => r.data.sv_name === 'Уборка квартиры')!;
  const plan = await s.add('regular_jobs', { reg_name: 'Уборка офиса', reg_client: [client], reg_service: [clean.id], reg_place: 'Лесная 1', reg_phone: '+77010000031', reg_entry: 'Охрана, пропуск 7', reg_who: master.id, reg_time: 'в 9 утра', reg_every: 7, reg_next: day(2) }, dispatcher);
  await s.tick();
  const at = soon(20);
  await s.done(dispatcher, 'назначает выезд по графику: Уборка офиса', { jpl_said: 'go', jpl_who: master.id, jpl_at: at });
  const [job] = await s.rows('field_jobs');
  assert.deepEqual([job.data.job_name, job.data.job_place, job.data.job_status, job.data.job_plan, job.data.job_who, job.data.job_at], ['Уборка офиса', 'Лесная 1', 'sure', [plan], master.id, at]);
  // Код переехал в выезд закрытым: мастер открывает его только у своего выезда.
  assert.deepEqual((await reveal(s, master, job.id, 'job_entry')).body, { value: 'Охрана, пропуск 7' });
  const next = async () => (await s.rows('regular_jobs'))[0].data.reg_next;
  assert.equal(await next(), new Date(new Date(zoned(new Date(at), companyZone()).date).getTime() + 7 * 86_400_000).toISOString().slice(0, 10));
  // В этот раз пропускаем: выезда нет, дата идёт дальше.
  await s.move('regular_jobs', plan, 'reg_next', day(1));
  await s.tick();
  await s.done(dispatcher, 'назначает выезд по графику', { jpl_said: 'skip' });
  assert.deepEqual([await next(), (await s.rows('field_jobs')).length], [day(8), 1]);
  // Ответили через две недели: следующий выезд всё равно впереди, иначе о нём никто бы не напомнил.
  await s.move('regular_jobs', plan, 'reg_next', day(1));
  await s.tick();
  await s.move('regular_jobs', plan, 'reg_next', day(-14));
  await s.done(dispatcher, 'назначает выезд по графику', { jpl_said: 'skip' });
  assert.equal(await next(), day(7));
  // Ушёл: больше не спросим.
  await s.move('regular_jobs', plan, 'reg_next', day(0));
  await s.tick();
  await s.done(dispatcher, 'назначает выезд по графику', { jpl_said: 'off' });
  const [gone] = await s.rows('regular_jobs');
  assert.deepEqual([gone.data.reg_status, gone.data.reg_next ?? null], ['off', null]);
  // Разовый клиент со связью: накануне сообщение уходит само, диспетчера не дёргают.
  await s.start('crew_new', { jnw_client: [client], jnw_service: [clean.id], jnw_who: master.id, jnw_at: soon(12), jnw_place: 'Лесная 1' }, dispatcher);
  await s.tick();
  assert.ok(line.sent.some((x) => x.text.includes('Напоминаем: мастер приедет')), JSON.stringify(line.sent));
  assert.deepEqual([await s.tasks(dispatcher), (await s.rows('clients')).length], [[], 1]);
  await s.done(master, 'подтверждает выезд', { jrm_can: 'yes' });
  // Давно не были: зовут того, у кого впереди ничего не назначено.
  await s.edit('clients', client, { cl_last: day(-120) }, dispatcher);
  const other = await s.add('clients', { cl_name: 'Квартира на Парковой', cl_phone: '+77010000032', cl_last: day(-120) }, dispatcher);
  await s.tick();
  await s.done(dispatcher, 'зовёт клиента, который давно не был: Квартира на Парковой', { cbc_said: 'later', cbc_day: day(9) });
  assert.deepEqual([await s.tasks(dispatcher), !!other], [[], true]);
  line.off();
  assert.deepEqual(await s.broken(), []);
});

// ——— Грузоперевозки ———

const CARGO = { fln_name: 'Завод', fln_phone: '+77010000041', fln_from: 'Склад на Лесной', fln_to: 'Магазин на Садовой', fln_cargo: 'Плитка, 5 тонн' };

test('рейс: от заявки по ссылке до оплаты, водитель не видит ставку, деньги записаны по одному разу', async () => {
  const s = await keep(Stand.of('logistics', ['logist', 'driver', 'accountant', 'owner']));
  const { logist, driver, accountant, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const truck = await s.add('trucks', { trk_name: 'Фургон 101', trk_whose: 'own', trk_driver: driver.id, trk_phone: '+77010000042' }, logist);
  assert.equal((await s.link('freight_link', { ...CARGO, fln_load: soon(60) })).status, 200);
  const freight = async () => (await s.rows('freights'))[0].data;
  assert.deepEqual([(await freight()).frt_name, (await freight()).frt_status], ['Склад на Лесной → Магазин на Садовой', 'find']);
  await s.edit('clients', (await s.rows('clients'))[0].id, { frc_delay: 14 }, accountant);
  // Машины пока нет, потом клиент попросил связаться позже, потом рейс подтвердили. Погрузка послезавтра.
  await s.done(logist, 'ищет машину и подтверждает рейс: Склад на Лесной', { fnd_said: 'wait' });
  assert.deepEqual(await s.tasks(logist), []);
  await wake(s);
  await s.done(logist, 'ищет машину', { fnd_said: 'later', fnd_day: day(1) });
  await wake(s);
  await s.done(logist, 'ищет машину', { fnd_said: 'go', fnd_truck: [truck], fnd_unload: soon(80), fnd_price: 5_555_00, fnd_people: 'Охрана +77010000043' });
  assert.deepEqual([(await freight()).frt_status, (await freight()).frt_driver, (await freight()).frt_manager], ['plan', driver.id, logist.id]);
  assert.ok((await s.notices(driver)).some((x) => x.startsWith('Новый рейс')));
  // Задача придёт накануне, но рейс водитель уже видит, и без денег.
  assert.deepEqual(await s.tasks(driver), []);
  const [own] = await s.rows('freights', driver);
  assert.deepEqual([own.data.frt_people, own.data.frt_cargo, ...['frt_price', 'frt_client', 'frt_carrier', 'frt_spent', 'frt_profit', 'frt_note'].map((k) => k in own.data)], ['Охрана +77010000043', 'Плитка, 5 тонн', false, false, false, false, false, false]);
  for (const b of ['clients', 'payments', 'trucks']) assert.ok((await driver.post(`/bases/${await s.base(b)}/query`, {})).status >= 400, b);

  // Вечер накануне, день погрузки не перенесли. Простой, погрузка, задержка в пути, выгрузка с фото накладной.
  await wake(s);
  assert.deepEqual(await s.tasks(driver), []);
  await s.move('freights', (await s.rows('freights'))[0].id, 'frt_load', 12);
  await wake(s);
  await s.done(driver, 'загружается: Склад на Лесной', { fro_said: 'wait', fro_why: 'Очередь, два часа' });
  assert.ok((await s.notices(logist)).some((x) => x.startsWith('Простой на погрузке')));
  await s.done(driver, 'загружается', { fro_said: 'wait', fro_why: 'Ещё час' });
  await s.done(driver, 'загружается', { fro_said: 'ok', fro_photo: [await photo(s, driver)] });
  assert.equal((await freight()).frt_status, 'road');
  const late = soon(90);
  await s.done(driver, 'выгружается', { fro_done: 'late', fro_late: late, fro_reason: 'Ремонт дороги' });
  // Написать некуда: логист предупреждает клиента сам.
  await s.done(logist, 'предупреждает клиента о задержке');
  assert.equal((await freight()).frt_unload, late);
  await s.done(driver, 'выгружается', { fro_done: 'ok', fro_paper: [await photo(s, driver)] });
  await s.done(logist, 'сообщает клиенту, что груз доставлен');
  const there = await freight();
  assert.deepEqual([there.frt_status, there.frt_note, there.frt_photo.length, there.frt_paper.length, (await s.rows('clients'))[0].data.cl_last], ['there', 'Погрузка: Очередь, два часа. Погрузка: Ещё час.', 1, 1, day(0)]);

  // Водитель потратил своё: управляющий вернул, расход записан и попал в заработок по рейсу.
  await s.start('freight_cost', { spd_for: [(await s.rows('freights'))[0].id], spd_what: 'Топливо', spd_kind: 'fuel', spd_sum: 555_00, spd_own: true, spd_bill: [await photo(s, driver)] }, driver);
  await s.done(owner, 'возвращает деньги');
  assert.deepEqual([Number((await freight()).frt_profit), await s.money()], [5_000_00, [['expense', 555_00]]]);

  // Документы: сначала не пришли, потом получили. Счёт: сумма и срок уже подставлены, срок по отсрочке клиента.
  await s.done(logist, 'собирает документы по рейсу', { fpp_said: 'wait' });
  assert.deepEqual(await s.tasks(accountant), []);
  await wake(s);
  await s.done(logist, 'собирает документы по рейсу', { fpp_said: 'got' });
  await s.done(accountant, 'выставляет счёт клиенту', { fpb_paid: 'later' });
  await s.done(accountant, 'отправляет счёт клиенту');
  const [debt] = await s.rows('payments');
  assert.deepEqual([debt.data.pm_sum, debt.data.pm_until, debt.data.pm_status, (await freight()).frt_status], [5_555_00, day(14), 'wait', 'pay']);
  await s.edit('payments', debt.id, { pm_status: 'paid' }, accountant);
  assert.deepEqual([(await freight()).frt_status, await s.money()], ['done', [['expense', 555_00], ['income', 5_555_00]]]);
  for (const r of (await s.requests()).filter((x) => x.process === 'freight_road')) {
    const eyes = await seen(driver, r.id);
    assert.ok(!/5555|555500/.test(eyes), eyes.slice(0, 1500));
  }
  assert.deepEqual([await s.broken(), ...await Promise.all([logist, driver, accountant, owner].map((x) => s.tasks(x)))], [[], [], [], [], []]);
});

test('рейс чужой машиной: занятая машина, срыв погрузки, замечания, оплата перевозчику и клиент с долгом', async () => {
  const s = await keep(Stand.of('logistics', ['logist', 'driver', 'accountant', 'owner']));
  const { logist, driver, accountant, owner } = s.as;
  const line = phone();
  const hired = await s.add('trucks', { trk_name: 'Тент 202', trk_whose: 'hired', trk_contact: 'Перевозчик Сергей', trk_phone: '+77010000052' }, logist);
  const mine = await s.add('trucks', { trk_name: 'Фургон 101', trk_whose: 'own', trk_driver: driver.id }, logist);
  const base = { fnw_from: 'Порт', fnw_cargo: 'Мебель', fnw_load: soon(-1) };
  const go = (truck: string, more: Data = {}) => ({ fnd_said: 'go', fnd_truck: [truck], fnd_unload: soon(20), fnd_price: 3_000_00, ...more });
  await s.start('freight_new', { ...base, fnw_name: 'Магазин', fnw_phone: '+77010000051', fnw_to: 'Центр' }, logist);
  await s.done(logist, 'ищет машину и подтверждает рейс: Порт → Центр', go(hired, { fnd_carrier: 2_000_00 }));
  assert.ok(line.sent.some((x) => x.text.includes('Рейс подтверждён: Порт → Центр') && x.text.includes('Тент 202')), JSON.stringify(line.sent));
  // Второй рейс в те же дни на ту же машину: система предупреждает, логист берёт свою.
  const [client] = await s.rows('clients');
  await s.start('freight_new', { ...base, fnw_client: [client.id], fnw_to: 'Окраина' }, logist);
  await s.done(logist, 'ищет машину и подтверждает рейс: Порт → Окраина', go(hired));
  await s.done(logist, 'решает: машина Тент 202 в эти дни уже в рейсе', { fnd_both: 'other' });
  await s.done(logist, 'ищет машину и подтверждает рейс: Порт → Окраина', go(mine));
  assert.deepEqual([(await s.rows('clients')).length, (await s.rows('freights', driver)).map((r) => r.data.frt_name)], [1, ['Порт → Окраина']]);
  // Не загрузили: новое время, снова не загрузили, рейс отменён. Денег по нему нет.
  await s.done(driver, 'загружается: Порт → Окраина', { fro_said: 'fail', fro_why: 'Груз не готов' });
  await s.done(logist, 'решает, что с рейсом: Порт → Окраина', { fro_plan: 'move', fro_new: soon(-0.5), fro_new_to: soon(25) });
  await s.done(driver, 'загружается: Порт → Окраина', { fro_said: 'fail', fro_why: 'Сломались' });
  await s.done(logist, 'решает, что с рейсом', { fro_plan: 'other' });
  assert.deepEqual([(await s.rows('freights', driver)).length, await status(s, 'freights', 'frt_status')], [0, ['plan', 'find']]);
  await s.done(logist, 'ищет машину и подтверждает рейс: Порт → Окраина', { fnd_said: 'no', fnd_why: 'time' });
  assert.deepEqual((await s.rows('freights'))[1].data.frt_why, 'time');

  // Чужой водитель в систему не входит: за него отмечает логист. Груз приняли с замечаниями.
  await s.done(logist, 'загружается: Порт → Центр', { fro_said: 'ok' });
  await s.done(logist, 'выгружается: Порт → Центр', { fro_done: 'claim', fro_claim: 'Царапина на шкафу', fro_paper: [await photo(s, logist)] });
  await s.done(logist, 'разбирается с замечаниями по грузу', { fro_result: 'Скидка 100' });
  assert.ok(line.sent.some((x) => x.text.includes('Груз доставлен')));
  assert.match((await s.rows('freights'))[0].data.frt_note, /Царапина на шкафу/);
  // Перевозчику платят только после документов: до этого у бухгалтера задач нет.
  assert.deepEqual(await s.tasks(accountant), []);
  await s.done(logist, 'собирает документы по рейсу', { fpp_said: 'got' });
  await s.done(accountant, 'платит перевозчику: Порт → Центр');
  assert.deepEqual(await s.money(), [['expense', 2_000_00]]);
  await s.done(accountant, 'выставляет счёт клиенту', { fpb_paid: 'later', fpb_total: 2_900_00, fpb_rest: 'off' });
  const [debt] = await s.rows('payments');
  assert.deepEqual([debt.data.pm_sum, debt.data.pm_until, Number((await s.rows('freights'))[0].data.frt_profit)], [2_900_00, day(3), 900_00]);
  assert.ok(line.sent.some((x) => x.text.includes('Счёт за рейс Порт → Центр')));

  // Клиент просрочил: бухгалтер спрашивает про оплату, а новый рейс решает управляющий.
  await s.move('payments', debt.id, 'pm_until', day(-2));
  await s.tick();
  assert.equal((await s.rows('payments'))[0].data.pm_status, 'late');
  await s.start('freight_new', { ...base, fnw_client: [client.id], fnw_to: 'Дача' }, logist);
  assert.equal((await s.tasks(logist)).length, 0);
  await s.done(owner, 'решает, везти ли клиенту с просроченной оплатой: Магазин', { fnd_ok: 'no' });
  assert.deepEqual([await status(s, 'freights', 'frt_status'), (await s.notices(logist)).some((x) => x.startsWith('Рейс не берём'))], [['pay', 'lost', 'lost'], true]);
  await s.start('freight_new', { ...base, fnw_client: [client.id], fnw_to: 'Сад' }, logist);
  await s.done(owner, 'решает, везти ли клиенту', { fnd_ok: 'yes' });
  await s.done(logist, 'ищет машину и подтверждает рейс: Порт → Сад', go(mine, { fnd_who: driver.id }));
  await s.done(driver, 'загружается: Порт → Сад', { fro_said: 'ok' });
  await s.done(driver, 'выгружается: Порт → Сад', { fro_done: 'ok' });
  await s.done(logist, 'собирает документы по рейсу: Порт → Сад', { fpp_said: 'none' });
  await s.done(accountant, 'выставляет счёт клиенту: Порт → Сад', { fpb_paid: 'now' });
  assert.deepEqual([(await s.rows('freights'))[3].data.frt_status, await s.money()], ['done', [['expense', 2_000_00], ['income', 3_000_00]]]);
  line.off();
  assert.deepEqual(await s.broken(), []);
});

test('перевозки: документы машины и клиент, который давно не возил', async () => {
  const s = await keep(Stand.of('logistics', ['logist', 'driver', 'accountant', 'owner']));
  const { logist, accountant } = s.as;
  const a = await s.add('trucks', { trk_name: 'Фургон 101', trk_until: day(5), trk_phone: '+77010000061' }, logist);
  const b = await s.add('trucks', { trk_name: 'Тент 202', trk_until: day(5) }, logist);
  await s.add('clients', { cl_name: 'Завод', cl_phone: '+77010000062', cl_last: day(-30) }, logist);
  await s.tick();
  await s.done(logist, 'продлевает документы машины: Фургон 101', { tkp_said: 'next', tkp_day: day(300) });
  await s.done(logist, 'продлевает документы машины: Тент 202', { tkp_said: 'off' });
  const list = Object.fromEntries((await s.rows('trucks')).map((r) => [r.id, [r.data.trk_until, r.data.trk_status]]));
  assert.deepEqual([list[a], list[b]], [[day(300), 'on'], [day(5), 'off']]);
  await s.done(logist, 'зовёт клиента, который давно не был: Завод', { cbc_said: 'no' });
  // Бухгалтер видит машины без телефона водителя и без документов.
  const seenBy = await s.rows('trucks', accountant);
  assert.deepEqual([seenBy.length, seenBy.some((r) => 'trk_phone' in r.data || 'trk_docs' in r.data)], [2, false]);
  assert.deepEqual(await s.broken(), []);
});
