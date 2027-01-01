// Ремонт, изделия на заказ, выезды и рейсы, когда всё пошло не по плану: отказ посреди работы, пауза, ошибка в чеке, оплата частями. Деньги и задачи при этом не теряются и не задваиваются.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, ok, Stand, type Data } from './business-kit.ts';
import type { Client } from './helpers.ts';
import { upload } from './talk-kit.ts';

const stands: Stand[] = [];
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const keep = async (s: Promise<Stand>): Promise<Stand> => { await clear(); const x = await s; stands.push(x); return x; };
after(clear);
const photo = (s: Stand, who: Client) => upload(s.t, who, 'фото.png', 'image/png');
const wake = async (s: Stand) => { await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null and isfinite(fire_at) and kind = 'time'`; await s.t.settle(); await s.t.settle(); };
const row = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((x) => x.id === id)!.data;
const soon = (h: number): string => new Date(Math.floor(Date.now() / 60_000) * 60_000 + h * 3_600_000).toISOString();
const titles = async (s: Stand, who: Client): Promise<string[]> => (await s.tasks(who)).map((x) => x.title);
/** Всё, что человек видит в заявке. Пробелы внутри чисел убраны. */
const seen = async (who: Client, id: string): Promise<string> => JSON.stringify(await ok(who.get(`/requests/${id}`))).replace(/(?<=\d)[\s\u00a0\u202f](?=\d)/g, '');

test('ремонт: счёт за этап один, последний ли это этап, спрашивают, пауза не теряет срок, отказ снимает всё', async () => {
  const s = await keep(Stand.of('repair', ['manager', 'foreman', 'owner'], { examples: false }));
  const { manager, foreman, owner } = s.as;
  const client = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' });
  const place = await s.add('repair_objects', { rob_name: 'Садовая 5', rob_client: [client], rob_status: 'work', rob_manager: manager.id, rob_foreman: foreman.id, rob_start: day(-3), rob_sum: 5_000_00 }, manager);
  const stage = async (name: string, more: Data = {}) => s.add('repair_stages', { rst_name: name, rst_object: [place], rst_who: foreman.id, rst_status: 'work', rst_sum: 1_000_00, ...more }, manager);
  const accept = async (id: string, name: string) => {
    await s.edit('repair_stages', id, { rst_status: 'ready', rst_photo: [await photo(s, foreman)] }, foreman);
    await s.done(manager, `принимает ли он этап: ${name}`, { rac_said: 'yes' });
  };
  const one = await stage('Демонтаж');
  await accept(one, 'Демонтаж');
  assert.deepEqual([(await s.rows('payments')).length, (await row(s, 'repair_stages', one)).rst_billed], [1, true]);
  // Открытых этапов нет, но этот не последний: объект остаётся в работе.
  await s.done(manager, 'сдаёт объект: Садовая 5', { rac_sure: 'more' });
  assert.equal((await row(s, 'repair_objects', place)).rob_status, 'work');
  // Прораб случайно вернул принятый этап в работу, и его приняли снова: второго счёта нет.
  await s.edit('repair_stages', one, { rst_status: 'work' }, foreman);
  await accept(one, 'Демонтаж');
  assert.equal((await s.rows('payments')).length, 1);

  // Пауза: в день срока не спрашивают, а вернулись к работе, и вопрос пришёл.
  const two = await stage('Стяжка', { rst_until: day(0) });
  await s.edit('repair_objects', place, { rob_status: 'pause' }, manager);
  await s.tick();
  assert.deepEqual(await titles(s, foreman), []);
  await s.edit('repair_objects', place, { rob_status: 'work' }, manager);
  assert.match((await s.task(foreman, 'отмечает, готов ли этап: Стяжка')).title, /Садовая 5/);

  // Чек без плана расходов, но больше суммы договора: решает управляющий. Ошиблись: лишнее уходит из расходов объекта.
  const spend = (sum: number) => s.start('repair_cost', { spd_for: [place], spd_what: 'Плитка', spd_kind: 'stuff', spd_sum: sum }, foreman);
  await spend(50_000_00);
  await s.decide(owner, 'согласует расход сверх плана', false);
  assert.deepEqual([(await row(s, 'repair_objects', place)).rob_spent ?? null, await s.money()], [null, []]);
  await spend(3_000_00);
  const fix = (sum: number) => s.start('repair_cost_fix', { spx_for: [place], spx_sum: sum, spx_why: 'Лишний ноль' }, foreman);
  await fix(4_000_00);
  assert.equal((await row(s, 'repair_objects', place)).rob_spent, 3_000_00, 'больше, чем записано, не убавить');
  await fix(2_700_00);
  assert.equal((await row(s, 'repair_objects', place)).rob_spent, 300_00);
  await s.done(owner, 'исправляет расход в финансах', { spx_done: true });

  // Цену доп. работы прораб не видит даже в своей заявке.
  await s.start('repair_extra', { rxw_object: [place], rxw_what: 'Тёплый пол' }, foreman);
  await s.done(manager, 'называет цену и срок: Тёплый пол', { rxw_sum: 1_234_00, rxw_until: day(9), rxw_days: 0 });
  const [extra] = (await s.requests()).filter((r) => r.process === 'repair_extra');
  const eyes = await seen(foreman, extra.id);
  assert.ok(!/1234/.test(eyes), eyes.slice(0, 2500));
  assert.ok(/1234/.test(await seen(manager, extra.id)));
  await s.done(manager, 'узнаёт, согласен ли заказчик', { rxw_said: 'no' });

  // Отказ посреди работ: задачи прораба сняты, он об этом знает, счёт не ждут, а о взятых деньгах спрашивают.
  await s.add('payments', { pm_what: 'Предоплата', pm_client: [client], pm_sum: 2_000_00, pm_status: 'paid', rob_pay: [place] }, manager);
  await s.edit('repair_objects', place, { rob_status: 'lost', rob_why: 'later' }, manager);
  assert.deepEqual([await titles(s, foreman), (await row(s, 'repair_stages', two)).rst_status, (await s.rows('payments'))[0].data.pm_status], [[], 'off', 'cancel']);
  assert.ok((await s.notices(foreman)).some((x) => x.startsWith('Дальше не делаем, заказчик отказался: Садовая 5')));
  await s.done(manager, 'решает, вернуть ли деньги заказчику: Садовая 5', { rff_sum: 1_500_00 });
  assert.deepEqual((await s.money()).at(-1), ['expense', 1_500_00]);
  assert.deepEqual([await titles(s, manager), await s.broken()], [[], []]);
});

test('изделие на заказ: отказ, пока цех работает, не оживает, а на монтаж не дозвонились', async () => {
  const s = await keep(Stand.of('custom_made', ['manager', 'master', 'shopfloor', 'owner']));
  const { manager, shopfloor, owner } = s.as;
  const client = await s.add('clients', { cl_name: 'Пётр', cl_phone: '+77010000003' });
  const order = (name: string) => s.add('made_orders', { mko_name: name, mko_client: [client], mko_manager: manager.id, mko_place: 'Парковая 2', mko_size: '80 на 200', mko_sum: 2_000_00, mko_until: day(9), mko_prepay: 500_00, mko_status: 'sent' }, manager);
  const made = async (name: string): Promise<string> => {
    const id = await order(name);
    await s.edit('made_orders', id, { mko_status: 'pay' }, manager);
    await s.edit('payments', (await s.rows('payments')).at(-1)!.id, { pm_status: 'paid' }, manager);
    await s.done(manager, `проверяет размеры вместе с клиентом: ${name}`, { mmk_ok_said: 'yes' });
    return id;
  };
  const door = await made('Дверь');
  assert.match((await titles(s, shopfloor)).join(), /Дверь/);
  await s.edit('made_orders', door, { mko_status: 'lost', mko_why: 'later' }, manager);
  assert.deepEqual([await titles(s, shopfloor), (await row(s, 'made_orders', door)).mko_status], [[], 'lost']);
  assert.ok((await s.notices(shopfloor)).some((x) => x.startsWith('Не делаем, клиент отказался: Дверь')));
  await s.done(manager, 'решает, вернуть ли деньги клиенту: Дверь', { mff_sum: 500_00 });
  assert.deepEqual(await s.money(), [['income', 500_00], ['expense', 500_00]]);
  // Заказ готов, а клиент не берёт трубку: после третьего раза знает управляющий, и звонят дальше раз в день.
  await made('Шкаф');
  await s.done(shopfloor, 'изготавливает: Шкаф', { mmk_said: 'ready' });
  for (let n = 1; n <= 3; n++) {
    await s.done(manager, 'договаривается о монтаже: Шкаф', { mft_said: 'none' });
    assert.equal((await s.notices(owner)).some((x) => x.startsWith('Заказ готов, а до клиента не дозвониться: Шкаф')), n === 3);
    await wake(s);
  }
  await s.done(manager, 'договаривается о монтаже: Шкаф', { mft_said: 'self' });
  assert.deepEqual(await s.broken(), []);
});

test('ремонт: до заказчика не дозвонились три раза, и объект закрыт с этой причиной', async () => {
  const s = await keep(Stand.of('repair', ['manager', 'foreman', 'owner'], { examples: false }));
  const { manager } = s.as;
  await s.link('repair_link', { rln_name: 'Анна', rln_phone: '+77010000001', rln_place: 'Лесная 1', rln_need: 'Ванная' });
  for (let n = 1; n <= 3; n++) { await s.done(manager, 'договаривается о замере: Лесная 1', { rdl_said: 'none' }); await wake(s); }
  const [lost] = await s.rows('repair_objects');
  assert.deepEqual([lost.data.rob_status, lost.data.rob_why, await titles(s, manager), await s.broken()], ['lost', 'quiet', [], []]);
});

test('выезд: отменили, пока у мастера открыта задача, и отменённый выезд не становится сделанным', async () => {
  const s = await keep(Stand.of('field_service', ['dispatcher', 'master', 'owner'], { examples: false }));
  const { dispatcher, master } = s.as;
  const job = await s.add('field_jobs', { job_name: 'Кран', job_place: 'Садовая 5', job_who: master.id, job_at: soon(20) }, dispatcher);
  await s.tick();
  assert.equal((await s.tasks(master)).length, 1);
  await s.move('field_jobs', job, 'job_at', -0.5);
  await s.tick();
  await s.task(master, 'едет и отмечает, что сделано: Кран');
  await s.edit('field_jobs', job, { job_status: 'cancel' }, dispatcher);
  const off = await row(s, 'field_jobs', job);
  assert.deepEqual([await titles(s, master), await titles(s, dispatcher), off.job_status, off.job_at ?? null], [[], [], 'cancel', null]);
  assert.equal((await s.notices(master)).filter((x) => x.startsWith('Выезд отменили: Кран')).length, 1);
  assert.deepEqual(await s.broken(), []);
});

test('рейс: отменили в пути, водитель не едет, ставка цела при оплате частями, а «не заплатят» закрывает вопрос', async () => {
  const s = await keep(Stand.of('logistics', ['logist', 'driver', 'accountant', 'owner']));
  const { logist, driver, accountant, owner } = s.as;
  const client = await s.add('clients', { cl_name: 'Завод', cl_phone: '+77010000041' }, logist);
  const freight = (name: string, more: Data = {}) => s.add('freights', { frt_name: name, frt_client: [client], frt_driver: driver.id, frt_manager: logist.id, frt_load: soon(1), frt_unload: soon(9), frt_price: 500_00, frt_status: 'find', ...more }, logist);
  const one = await freight('Порт → Центр');
  await s.edit('freights', one, { frt_status: 'plan' }, logist);
  await s.task(driver, 'загружается: Порт → Центр');
  await s.edit('freights', one, { frt_status: 'lost', frt_why: 'other' }, logist);
  assert.deepEqual([await titles(s, driver), (await titles(s, logist)).filter((x) => x.includes('Порт → Центр')), (await row(s, 'freights', one)).frt_status], [[], [], 'lost']);
  assert.ok((await s.notices(driver)).some((x) => x.startsWith('Не едем, рейс сняли: Порт → Центр')));

  const two = await freight('Порт → Сад');
  await s.edit('freights', two, { frt_status: 'there' }, logist);
  await s.done(logist, 'собирает документы по рейсу: Порт → Сад', { fpp_said: 'none' });
  // Из 500 заплатили 200: ставка прежняя, а 300 ждут к сроку.
  await s.done(accountant, 'выставляет счёт клиенту: Порт → Сад', { fpb_paid: 'now', fpb_total: 200_00, fpb_rest: 'wait', fpb_pay: day(3) });
  const now = await row(s, 'freights', two);
  const [, debt] = await s.rows('payments');
  assert.deepEqual([now.frt_price, now.frt_status, debt.data.pm_sum, debt.data.pm_status, await s.money()], [500_00, 'pay', 300_00, 'wait', [['income', 200_00]]]);
  await s.done(accountant, 'отправляет счёт клиенту');
  // Остаток не заплатят: решает управляющий, и рейс закрывается, а не ждёт вечно.
  await s.move('payments', debt.id, 'pm_until', day(-2));
  await s.tick();
  await s.done(accountant, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
  assert.equal((await row(s, 'freights', two)).frt_status, 'pay');
  await s.done(owner, 'решает, что с долгом', { pl_plan: 'off' });
  assert.deepEqual([(await row(s, 'freights', two)).frt_status, (await row(s, 'payments', debt.id)).pm_status], ['done', 'cancel']);
  // Ошибочный чек исправляет сам водитель, деньги в финансах правит управляющий.
  await s.start('freight_cost', { spd_for: [two], spd_what: 'Топливо', spd_kind: 'fuel', spd_sum: 400_00 }, driver);
  await s.start('freight_cost_fix', { spx_for: [two], spx_sum: 360_00, spx_why: 'Лишний ноль' }, driver);
  assert.equal((await row(s, 'freights', two)).frt_spent, 40_00);
  await s.done(owner, 'исправляет расход в финансах', { spx_done: true });
  assert.deepEqual(await s.broken(), []);
});
