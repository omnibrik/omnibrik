// Отдел продаж, когда всё идёт не по плану: чужой должник, поздняя скидка, отказ после победы, часть денег, ноль, ошибка в сумме, клиент без телефона.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, Stand } from './business-kit.ts';
import type { Client } from './helpers.ts';

const stands: Stand[] = [];
const shop = async (): Promise<Stand> => { const x = await Stand.of('sales', ['manager', 'owner', 'maker']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });

const DEAL = { dm_name: 'Рустам', dm_phone: '+77010000001', dm_what: 'Стенд', dm_sum: 100_000_00, dm_step: 'Позвонить', dm_day: day(3) };
const pays = async (s: Stand) => (await s.rows('payments')).map((r) => [r.data.pm_sum, r.data.pm_status]);
/** Сделка выиграна, и записано, как платят. */
const won = async (s: Stand, who: Client, name: string, paid: object): Promise<string> => {
  const [{ id }] = (await s.rows('deals')).filter((r) => r.data.de_name === name);
  await s.edit('deals', id, { de_stage: 'won' }, who);
  await s.done(who, `записывает, как клиент платит: ${name}`, { dw_more: 'done', ...paid });
  return id;
};

test('каждый ведёт своих: просрочка и давний клиент приходят тому, чей это клиент, а второй менеджер о них не узнаёт', async () => {
  const s = await shop();
  const { manager } = s.as;
  const second = await s.t.user({ roles: ['manager'], name: 'Вера' });
  await s.start('deal_new', DEAL, manager);
  await won(s, manager, 'Стенд', { dw_paid: 'later', dw_sum: 100_000_00, dw_until: day(2) });
  const [bill] = await s.rows('payments');
  await s.move('payments', bill.id, 'pm_until', day(-2));
  const [client] = await s.rows('clients');
  await s.move('clients', client.id, 'cl_last', day(-90));
  await s.tick();
  assert.deepEqual([(await s.tasks(manager)).length, await s.tasks(second), await s.notices(second)], [2, [], []]);
  await s.done(manager, 'зовёт клиента, который давно не был', { cbc_said: 'no' });
  // Заплатил половину: пришедшее в доходе, остаток ждём до новой даты, и обе строки видит тот же менеджер.
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'part', pl_part: 40_000_00, pl_day: day(5) });
  assert.deepEqual([await pays(s), await s.money()], [[[60_000_00, 'wait'], [40_000_00, 'paid']], [['income', 40_000_00]]]);
  assert.deepEqual([(await s.rows('payments', manager)).length, await s.rows('payments', second)], [2, []]);
  assert.deepEqual(await s.broken(), []);
});

test('скидку согласовали поздно: выигранная сделка назад не возвращается, и деньги второй раз не берут', async () => {
  const s = await shop();
  const { manager, owner } = s.as;
  await s.start('deal_new', DEAL, manager);
  const [{ id }] = await s.rows('deals');
  await s.start('deal_offer', { df_deal: [id], df_what: 'Стенд под ключ', df_sum: 100_000_00, df_cut: 30, df_why: 'Просит', df_till: day(14) }, manager);
  await won(s, manager, 'Стенд', { dw_paid: 'now', dw_sum: 100_000_00 });
  await s.decide(owner, 'согласует скидку 30 %', true);
  const [deal] = await s.rows('deals');
  assert.deepEqual([deal.data.de_stage, deal.data.de_sum, await s.tasks(manager), await s.money()], ['won', 100_000_00, [], [['income', 100_000_00]]]);
  assert.ok((await s.notices(manager)).some((x) => x.startsWith('Предложение не отправили, сделку уже решили')), JSON.stringify(await s.notices(manager)));
  assert.deepEqual((await s.requests()).filter((r) => r.process === 'deal_offer').map((r) => r.result), ['Сделку уже решили']);
});

test('клиент передумал после победы: счёт закрыт, работа снята, вернуть можно не больше полученного и один раз', async () => {
  const s = await shop();
  const { manager, owner, maker } = s.as;
  await s.start('deal_new', DEAL, manager);
  const id = await won(s, manager, 'Стенд', { dw_paid: 'part', dw_sum: 100_000_00, dw_part: 30_000_00, dw_until: day(5), dw_more: 'work' });
  assert.deepEqual(await pays(s), [[30_000_00, 'paid'], [70_000_00, 'wait']]);
  await s.done(manager, 'передаёт в работу', { dh_what: 'Собрать стенд', dh_until: day(4), dh_who: maker.id });
  await s.done(maker, 'смотрит, всё ли понятно', { dh_clear: 'yes' });
  assert.equal((await s.tasks(maker)).length, 1);
  await s.edit('deals', id, { de_stage: 'lost', de_why: 'mind' }, manager);
  assert.deepEqual([await pays(s), await s.tasks(maker)], [[[30_000_00, 'paid'], [70_000_00, 'cancel']], []]);
  assert.ok((await s.notices(maker)).some((x) => x.startsWith('Делать больше не нужно, сделку отменили')));
  // Лишний ноль не проходит: задача возвращается с подсказкой.
  await s.done(manager, 'решает, сколько вернуть клиенту: Стенд', { dz_sum: 300_000_00 });
  assert.match((await s.task(manager, 'решает, сколько вернуть клиенту')).title, /Вернуть можно не больше этой суммы/);
  await s.done(manager, 'решает, сколько вернуть клиенту', { dz_sum: 30_000_00, dz_why: 'Не начали' });
  await s.done(owner, 'возвращает клиенту');
  assert.deepEqual(await s.money(), [['income', 30_000_00], ['expense', 30_000_00]]);
  // Сделка ожила и снова сорвалась: возвращать уже нечего, и никого об этом не спрашивают.
  await s.edit('deals', id, { de_stage: 'talk', de_day: day(3) }, manager);
  await s.edit('deals', id, { de_stage: 'lost', de_why: 'mind' }, manager);
  assert.deepEqual([await s.tasks(manager), (await s.rows('deals'))[0].data.de_gave], [[], 30_000_00]);
  assert.deepEqual(await s.broken(), []);
});

test('ноль не ломает заявку, исправленная оплата доходит до финансов, а клиента без телефона заводят по почте', async () => {
  const s = await shop();
  const { manager, owner } = s.as;
  const mail = { ...DEAL, dm_phone: undefined, dm_email: 'rustam@example.com' };
  const nobody = await manager.post(`/processes/${await s.process('deal_new')}/start`, { data: { ...DEAL, dm_phone: undefined } });
  assert.equal(nobody.status, 400, 'ни телефона, ни почты');
  await s.start('deal_new', mail, manager);
  await s.start('deal_new', { ...mail, dm_name: 'Рустам Ким', dm_what: 'Вывеска' }, manager);
  const clients = await s.rows('clients');
  assert.deepEqual(clients.map((r) => [r.data.cl_name, r.data.cl_email, r.data.de_active]), [['Рустам', 'rustam@example.com', 2]]);
  await won(s, manager, 'Стенд', { dw_paid: 'now', dw_sum: 0 });
  assert.deepEqual([await s.rows('payments'), await s.broken()], [[], []]);
  await won(s, manager, 'Вывеска', { dw_paid: 'now', dw_sum: 100_000_00 });
  const [{ id }] = await s.rows('payments');
  await s.edit('payments', id, { pm_sum: 10_000_00 }, manager);
  await s.done(owner, 'исправляет доход: Вывеска', { pf_done: true });
  assert.equal((await s.rows('payments'))[0].data.pm_booked, 10_000_00);
  assert.deepEqual(await s.broken(), []);
});
