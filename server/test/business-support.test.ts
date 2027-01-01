// Процессы каталога про качество и поддержку: настоящие заявки под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { receive } from '../src/core/channels.ts';
import { day, phone, Stand } from './business-kit.ts';

const stands: Stand[] = [];
after(async () => { for (const s of stands) await s.close(); });
const shelf = async (...a: Parameters<typeof Stand.shelf>): Promise<Stand> => { const s = await Stand.shelf(...a); stands.push(s); return s; };
const results = async (s: Stand) => (await s.requests()).map((r) => [r.status, r.result]);

test('чек-лист: всё в порядке, и никого не тревожат; не всё, и управляющий знает; касса не сошлась, и её разбирают', async () => {
  const s = await shelf(['day_open', 'day_close'], ['desk', 'owner'], { numbers: { day_open: { time: '07:45' }, day_close: { time: '22:00' } } });
  const { desk, owner } = s.as;
  const [{ def }] = await s.t.sql`select v.def from process_versions v join config_keys k on k.object_id = v.process_id::text where k.key = 'day_open'`;
  assert.deepEqual([def.start.time, def.start.workdays], ['07:45', true]);
  await s.clock();
  // «Что не так» спрашивают, только когда что-то не отмечено.
  const open = await s.task(desk, 'всё ли готово к открытию');
  assert.notEqual((await desk.post(`/tasks/${open.id}/complete`, { data: { dop_p1: true } })).status, 200);
  await s.done(desk, 'всё ли готово к открытию', { dop_p1: true, dop_p2: true, dop_p3: false, dop_p4: true, dop_wrong: 'Нет молока' });
  await s.done(desk, 'закрывает день', { dcl_p1: false, dcl_p2: true, dcl_p3: true, dcl_p4: true, dcl_cash: 700_00, dcl_wrong: 'В кассе меньше на 20' });
  assert.ok((await s.notices(owner)).includes('К открытию готово не всё: Нет молока'));
  await s.done(owner, 'разбирается после закрытия: В кассе меньше на 20', { dcl_done: 'Нашли возврат' });
  await s.clock();
  await s.done(desk, 'всё ли готово к открытию', { dop_p1: true, dop_p2: true, dop_p3: true, dop_p4: true });
  await s.done(desk, 'закрывает день', { dcl_p1: true, dcl_p2: true, dcl_p3: true, dcl_p4: true, dcl_cash: 900_00 });
  assert.deepEqual((await s.rows('day_checks')).map((r) => [r.data.dch_name, r.data.dch_ok, r.data.dch_who === desk.id, r.data.dch_cash ?? null]), [['Открытие', false, true, null], ['Закрытие', false, true, 700_00], ['Открытие', true, true, null], ['Закрытие', true, true, 900_00]]);
  assert.deepEqual(await s.tasks(owner), []);
  assert.deepEqual(await s.broken(), []);
});

test('утренняя сводка: числа верные и на пустой системе, и на живой', async () => {
  const s = await shelf(['morning'], ['owner']);
  const { owner } = s.as;
  const said = async () => { await s.clock(); return (await s.notices(owner)).filter((x) => x.startsWith('Доброе утро')); };
  assert.match((await said())[0], /без ответа: 0, в работе: 0\. .* на .*0.*Просрочено оплат: 0 на .*0/);
  await s.add('leads', { ld_name: 'Анна', ld_status: 'new' });
  await s.add('leads', { ld_name: 'Борис', ld_status: 'talk' });
  await s.add('payments', { pm_what: 'Аренда', pm_sum: 100_00, pm_until: day(3), pm_status: 'wait' });
  await s.add('payments', { pm_what: 'Далёкая', pm_sum: 777_00, pm_until: day(30), pm_status: 'wait' });
  await s.add('payments', { pm_what: 'Долг', pm_sum: 55_00, pm_until: day(-3), pm_status: 'late' });
  await s.add('payments', { pm_what: 'Старая', pm_sum: 33_00, pm_until: day(-3), pm_status: 'paid' });
  const [text] = await said();
  assert.match(text, /без ответа: 1, в работе: 1\. За неделю ждём оплат на [^.]*100[^.]*(\.00)?.*Просрочено оплат: 1 на [^.]*55/);
  assert.ok(!text.includes('777') && !text.includes('88'), text);
  assert.deepEqual(await s.broken(), []);
});

test('происшествие: сразу известно, причина найдена, повторилось, и её ищут снова', async () => {
  const s = await shelf(['incident'], ['owner', 'manager'], { numbers: { incident: { days: 10 } } });
  const { owner, manager, author } = s.as;
  const doer = await s.t.user({ roles: [], name: 'Электрик' });
  await s.start('incident', { inr_what: 'Искрит розетка', inr_where: 'Кухня', inr_at: new Date().toISOString(), inr_hurt: true }, author);
  assert.ok((await s.notices(owner)).some((x) => x.startsWith('СРОЧНО, есть пострадавшие')));
  await s.done(manager, 'что сделали сразу', { inr_did: 'Отключили свет' });
  const fix = async (what: string) => { await s.done(owner, 'находит причину', { inr_why: 'Старая проводка', inr_change: what, inr_doer: doer.id, inr_until: day(3) }); await s.done(doer, `чтобы не повторилось: ${what}`, { inr_done: 'Готово' }); await s.skip(); };
  await fix('Поменять розетку');
  await s.done(owner, 'не повторилось ли', { inr_again: 'yes' });
  await fix('Поменять проводку');
  await s.done(owner, 'не повторилось ли', { inr_again: 'no' });
  const [r] = await s.rows('incidents');
  assert.deepEqual([r.data.inc_status, r.data.inc_change, r.data.inc_did, r.data.inc_hurt], ['done', 'Поменять проводку', 'Отключили свет', true]);
  assert.deepEqual([(await results(s)).map((x) => x[0]), await s.broken()], [['done'], []]);
});

test('выборочная проверка: доля своя, замечание исправляет тот, кто делал', async () => {
  const s = await shelf(['spot_check'], ['owner'], { numbers: { spot_check: { share: 100 } } });
  const { owner } = s.as;
  const master = await s.t.user({ roles: [], name: 'Мастер' });
  const job = await s.add('jobs', { jbs_name: 'Покраска', jbs_who: master.id });
  await s.edit('jobs', job, { jbs_status: 'done' });
  await s.done(owner, 'проверяет работу: Покраска', { spc_said: 'bad', spc_note: 'Подтёки у двери' });
  assert.equal((await s.rows('jobs'))[0].data.jbs_mark, 'bad');
  await s.done(master, 'исправляет: Покраска. Подтёки у двери', { spc_done: 'Перекрасил' });
  await s.done(owner, 'проверяет работу: Покраска', { spc_said: 'good' });
  const good = await s.add('jobs', { jbs_name: 'Плитка', jbs_status: 'done' });
  await s.done(owner, 'проверяет работу: Плитка', { spc_said: 'good' });
  // Проверенную работу поправили и снова отметили готовой: второй проверки нет.
  await s.edit('jobs', good, { jbs_status: 'work' });
  await s.edit('jobs', good, { jbs_status: 'done' });
  assert.deepEqual((await s.rows('jobs')).map((r) => r.data.jbs_mark), ['fixed', 'good']);
  assert.deepEqual([(await s.requests()).length, await s.broken()], [2, []]);

  // Обычная доля: проверяют не всё.
  const few = await shelf(['spot_check'], ['owner'], { numbers: { spot_check: { share: 1 } } });
  for (let i = 0; i < 6; i++) await few.add('jobs', { jbs_name: `Работа ${i}`, jbs_status: 'done' });
  assert.ok((await few.tasks(few.as.owner)).length < 6);
});

test('вопрос клиента: по ссылке и из переписки, трудный отвечает старший, клиент один', async () => {
  const s = await shelf(['ticket', 'ticket_chat'], ['manager', 'owner'], { numbers: { ticket: { reply: 4 } } });
  const { manager, owner } = s.as;
  const ask = async (what: string) => assert.equal((await s.link('ticket', { tkt_name: 'Анна', tkt_phone: '+77010000001', tkt_what: what })).status, 200);
  await ask('Когда вы открыты?');
  await s.done(manager, 'отвечает на вопрос', { tkt_said: 'done', tkt_answer: 'С девяти до восьми' });
  // Писать пока некуда, поэтому звонит человек, и номер у него перед глазами.
  assert.ok(JSON.stringify(await s.task(manager, 'звонит и отвечает')).includes('С девяти до восьми'));
  await s.done(manager, 'звонит и отвечает');
  const line = phone();
  await ask('Почему вырос счёт?');
  await s.done(manager, 'отвечает на вопрос', { tkt_said: 'up' });
  await s.done(owner, 'отвечает на трудный вопрос', { tkt_answer: 'Добавили доставку, вернём разницу' });
  assert.deepEqual(line.sent.map((x) => [x.to, x.text.split('\n')[0]]), [['77010000001', 'Добавили доставку, вернём разницу']]);
  const list = await s.rows('tickets');
  assert.deepEqual(list.map((r) => [r.data.tck_status, r.data.tck_answer, r.data.tck_who]), [['done', 'С девяти до восьми', manager.id], ['done', 'Добавили доставку, вернём разницу', manager.id]]);
  assert.deepEqual([(await s.rows('clients')).length, list[0].data.tck_client], [1, list[1].data.tck_client]);

  // Человек написал сам: ответ уходит в ту же переписку, а второе сообщение второй заявки не заводит.
  const write = async (text: string, n: number) => { await s.t.sql.begin((tx) => receive(tx, { channel: 'probe', address: '+77010000007', name: 'Виктор', text, externalId: `in-${n}` } as never)); await s.rest(); };
  await write('Делаете доставку?', 1);
  await write('Алло', 2);
  await s.done(manager, 'отвечает на вопрос: Виктор', { tkt_said: 'done', tkt_answer: 'Да, каждый день' });
  line.off();
  assert.equal(line.sent.at(-1)!.text.split('\n')[0], 'Да, каждый день');
  assert.deepEqual((await s.requests()).map((r) => [r.process, r.status]), [['ticket', 'done'], ['ticket', 'done'], ['ticket_chat', 'done']]);
  assert.deepEqual(await s.broken(), []);
});

test('сломалось или нужно: починку делают сразу, покупку сначала разрешают, закрывает тот, кто просил', async () => {
  const s = await shelf(['broken'], ['owner', 'helper'], { numbers: { broken: { days: 1 } } });
  const { owner, helper, author } = s.as;
  await s.start('broken', { brk_kind: 'fix', brk_what: 'Принтер', brk_where: 'Второй этаж', brk_stop: true }, author);
  assert.deepEqual(await s.tasks(owner), []);
  assert.ok((await s.notices(helper)).some((x) => x.startsWith('СРОЧНО')));
  await s.done(helper, 'решает: Принтер', { brk_done: 'Поменял картридж' });
  await s.decide(author, 'проверяет, всё ли работает', false, 'Опять жуёт бумагу');
  await s.done(helper, 'решает: Принтер', { brk_done: 'Почистил' });
  await s.decide(author, 'проверяет, всё ли работает', true);
  await s.start('broken', { brk_kind: 'buy', brk_what: 'Второй монитор' }, author);
  assert.deepEqual(await s.tasks(helper), []);
  await s.decide(owner, 'разрешает', false, 'Пока без него');
  assert.deepEqual((await results(s)).map((x) => x[0]), ['done', 'failed']);
  assert.deepEqual(await s.broken(), []);
});

test('обслуживание: заранее, с оплатой, новая дата сама; сломанное видно управляющему', async () => {
  const s = await shelf(['maintenance'], ['owner', 'helper', 'accountant']);
  const { owner, helper, accountant } = s.as;
  const keeper = await s.t.user({ roles: [], name: 'Кто следит' });
  await s.add('gear', { ger_name: 'Кондиционер', ger_next: day(5), ger_months: 6, ger_care: keeper.id });
  await s.add('gear', { ger_name: 'Станок', ger_next: day(2) });
  await s.add('gear', { ger_name: 'Старый чайник', ger_next: day(2), ger_status: 'gone' });
  await s.tick();
  await s.done(keeper, 'обслуживает', { mnt_did: 'Почистили фильтр', mnt_state: 'good', mnt_cost: 50_00 });
  await s.done(accountant, 'оплачивает обслуживание');
  await s.done(helper, 'обслуживает', { mnt_did: 'Стучит', mnt_state: 'fix' });
  assert.ok((await s.notices(owner)).some((x) => x === 'Нужен ремонт: Станок. Стучит'));
  const [cool, bench] = await s.rows('gear');
  const months = (iso: string) => (new Date(iso).getUTCFullYear() - new Date(day(0)).getUTCFullYear()) * 12 + new Date(iso).getUTCMonth() - new Date(day(0)).getUTCMonth();
  // Период не указан: даты наугад нет, и об этом сказано в итоге.
  assert.deepEqual([months(cool.data.ger_next), cool.data.ger_last, bench.data.ger_next ?? null, bench.data.ger_last, bench.data.ger_status], [6, day(0), null, day(0), 'fix']);
  assert.ok((await results(s)).some(([, text]) => text === 'Обслужили. Период не указан, поэтому следующей даты нет'));
  assert.deepEqual([await s.money(), (await s.requests()).length, await s.broken()], [[['expense', 50_00]], 2, []]);
});

test('вещь: свободную выдали, напомнили, вернули; потерянную видит управляющий', async () => {
  const s = await shelf(['gear_out'], ['owner'], { bases: ['gear'] });
  const { owner, author } = s.as;
  const user = await s.t.user({ roles: [], name: 'Получатель' });
  const item = await s.add('gear', { ger_name: 'Ноутбук' });
  const give = (more = {}) => s.start('gear_out', { gro_what: [item], gro_who: user.id, ...more }, author);
  const state = async () => { const { data } = (await s.rows('gear'))[0]; return [data.ger_status, data.ger_who ?? null, data.ger_back ?? null]; };
  await give({ gro_until: day(2) });
  assert.deepEqual(await state(), ['out', user.id, day(2)]);
  await assert.rejects(give(), 'выданную второй раз не выдать');
  await s.done(user, 'вещь на руках', { gro_seen: 'Да' });
  await s.skip();
  assert.ok((await s.notices(user)).some((x) => x === 'Сегодня нужно вернуть: Ноутбук'));
  await s.done(author, 'принимает вещь назад', { gro_said: 'good' });
  assert.deepEqual([await state(), (await results(s))[0][0]], [['free', null, null], 'done']);
  // Вернули раньше срока: в день возврата уже никого не тревожат.
  await give({ gro_until: day(5) });
  await s.done(user, 'вещь на руках');
  await s.done(author, 'принимает вещь назад', { gro_said: 'bad', gro_why: 'Разбит экран' });
  assert.equal((await state())[0], 'fix');
  await s.skip();
  assert.equal((await s.notices(user)).filter((x) => x.startsWith('Сегодня нужно вернуть')).length, 1);
  await s.edit('gear', item, { ger_status: 'free' });
  await give({ gro_until: day(5) });
  await s.done(user, 'вещь на руках');
  await s.done(author, 'принимает вещь назад', { gro_said: 'lost', gro_why: 'Забыл в такси' });
  assert.equal((await state())[0], 'gone');
  await s.skip();
  const told = await s.notices(owner);
  assert.ok(told.some((x) => x.startsWith('Вернули повреждённым: Ноутбук')) && told.some((x) => x.startsWith('Потеряли: Ноутбук')));
  // Отдали насовсем: вещь числится за человеком, и возвращать её никого не просят.
  await s.add('gear', { ger_name: 'Ключ', ger_status: 'free' });
  await s.start('gear_out', { gro_what: [(await s.rows('gear'))[1].id], gro_who: user.id }, author);
  await s.done(user, 'вещь на руках');
  assert.deepEqual([await s.tasks(author), (await s.rows('gear'))[1].data.ger_status], [[], 'out']);
  assert.deepEqual([(await results(s)).map((x) => x[0]), (await results(s)).at(-1)![1], await s.broken()], [['done', 'done', 'done', 'done'], 'Выдано насовсем', []]);
});
