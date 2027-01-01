// Отдел продаж: заявка, следующий шаг, предложение со скидкой, работа после продажи и деньги. Всё под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { due, figures, letters, screens, until, wake } from './business-deals-kit.ts';
import { day, ok, Stand } from './business-kit.ts';
import type { Client } from './helpers.ts';

const stands: Stand[] = [];
const shop = async (): Promise<Stand> => { const x = await Stand.of('sales', ['manager', 'owner', 'maker']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });

const LEAD = { dn_name: 'Анна Петрова', dn_phone: '+77010000001', dn_need: 'Вывеска для кафе', dn_from: 'maps', dn_agree: true };
const deals = async (s: Stand, who?: Client) => (await s.rows('deals', who)).map((r) => r.data);

test('заявка по ссылке: сделка сразу у менеджера, следующий шаг приходит в свой день, у отказа есть причина', async () => {
  const s = await shop();
  const { manager, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  assert.equal((await s.link('deal_lead', LEAD)).status, 200);
  const [client] = await s.rows('clients');
  const [first] = await deals(s);
  assert.deepEqual([first.de_stage, first.de_who, first.de_client, first.de_from], ['new', manager.id, [client.id], 'maps']);
  assert.deepEqual([client.data.cl_name, client.data.cl_agree, client.data.de_active], ['Анна Петрова', true, 1]);
  await s.done(manager, 'звонит по заявке: Анна Петрова', { dn_said: 'talk', dn_what: 'Вывеска', dn_sum: 200_000_00, dn_step: 'Прислать эскиз', dn_day: day(3) });
  const [talk] = await deals(s);
  assert.deepEqual([talk.de_name, talk.de_stage, talk.de_sum, talk.de_step, talk.de_day], ['Вывеска: Анна Петрова', 'talk', 200_000_00, 'Прислать эскиз', day(3)]);
  await s.tick();
  assert.deepEqual(await s.tasks(manager), [], 'раньше назначенного дня не тревожат');

  // Второй менеджер нанят позже. Знакомый клиент всё равно попадает к своему, новый ко второму по очереди.
  const second = await s.t.user({ roles: ['manager'], name: 'Второй' });
  assert.equal((await s.link('deal_lead', { ...LEAD, dn_need: 'Меню', dn_agree: false })).status, 200);
  assert.equal((await s.link('deal_lead', { ...LEAD, dn_name: 'Олег', dn_phone: '+77010000002' })).status, 200);
  assert.deepEqual((await deals(s)).map((d) => d.de_who), [manager.id, manager.id, second.id]);
  assert.equal((await s.rows('clients')).length, 2, 'второй Анны с тем же телефоном нет');
  // Чужие сделки и телефоны закрыты, управляющий видит всё.
  assert.deepEqual([(await deals(s, manager)).length, (await deals(s, second)).length, (await deals(s, owner)).length], [2, 1, 3]);
  assert.deepEqual((await s.rows('clients', second)).map((r) => r.data.cl_name), ['Олег']);

  // День наступил: новый шаг, потом отказ. Дальше тишина.
  const id = (await s.rows('deals'))[0].id;
  await due(s, 'deals', id, 'de_day');
  await s.done(manager, 'ведёт сделку дальше: Вывеска: Анна Петрова. Прислать эскиз', { dx_said: 'next', dx_step: 'Созвониться после выставки', dx_day: day(0) });
  assert.deepEqual([(await deals(s))[0].de_step, (await deals(s))[0].de_day], ['Созвониться после выставки', day(1)], 'сегодня уже напомнили, следующая задача придёт завтра');
  await due(s, 'deals', id, 'de_day');
  assert.notEqual((await manager.post(`/tasks/${(await s.task(manager, 'ведёт сделку дальше')).id}/complete`, { data: { dx_said: 'lost' } })).status, 200, 'без причины отказ не записать');
  await s.done(manager, 'ведёт сделку дальше', { dx_said: 'lost', dx_why: 'price' });
  const lost = (await deals(s))[0];
  assert.deepEqual([lost.de_stage, lost.de_why, lost.de_closed], ['lost', 'price', day(0)]);
  assert.deepEqual(await s.money(), []);

  // Не дозвонились три раза: сделка закрыта сама, и видно почему.
  for (let i = 0; i < 3; i++) { await s.done(second, 'звонит по заявке: Олег', { dn_said: 'none' }); await wake(s); }
  assert.deepEqual(await s.tasks(second), []);
  assert.deepEqual([(await deals(s))[2].de_stage, (await deals(s))[2].de_why], ['lost', 'silent']);
  // Перетащить карточку в «Проиграна» без причины нельзя: иначе отчёт об отказах пустой.
  const menu = (await s.rows('deals'))[1];
  assert.equal((await manager.patch(`/rows/${menu.id}`, { version: menu.version, data: await s.keyed('deals', { de_stage: 'lost' }) })).status, 400);
  assert.deepEqual(await s.broken(), []);
});

test('клиент позвонил сам: чужого клиента менеджер не заберёт, а управляющий может передать сделку', async () => {
  const s = await shop();
  const { manager } = s.as;
  const second = await s.t.user({ roles: ['manager'], name: 'Вера' });
  const call = { dm_name: 'ТОО «Рассвет»', dm_phone: '+77010000003', dm_what: 'Печать каталогов', dm_sum: 90_000_00, dm_step: 'Отправить расчёт', dm_day: day(2) };
  await s.start('deal_new', call, manager);
  await s.start('deal_new', { ...call, dm_what: 'Ещё каталоги' }, second);
  assert.deepEqual((await deals(s)).map((d) => [d.de_name, d.de_who]), [['Печать каталогов', manager.id], ['Ещё каталоги', manager.id]]);
  assert.equal((await s.rows('clients')).length, 1);
  assert.match((await s.requests()).at(-1)!.result!, /ведёт другой сотрудник/);
  // Сделку передали: теперь её видит новый менеджер, и задачи приходят ему.
  const [row] = await s.rows('deals');
  await s.edit('deals', row.id, { de_who: second.id }, s.as.owner);
  assert.deepEqual((await deals(s, second)).map((d) => d.de_name), ['Печать каталогов']);
  await s.move('deals', row.id, 'de_day', day(-1));
  await s.tick();
  await s.done(second, 'ведёт сделку дальше: Печать каталогов', { dx_said: 'next', dx_step: 'Позвонить', dx_day: day(5) });
  assert.deepEqual(await s.broken(), []);
});

test('предложение: обычная скидка идёт сразу, большую решает управляющий, клиент получает файл или менеджер узнаёт, что писать некуда', async () => {
  const s = await shop();
  const { manager, owner } = s.as;
  await s.start('deal_new', { dm_name: 'Рустам', dm_phone: '+77010000004', dm_what: 'Стенд на выставку', dm_step: 'Прислать предложение', dm_day: day(1) }, manager);
  const [{ id }] = await s.rows('deals');
  const offer = { df_deal: [id], df_what: 'Стенд 3 × 2 метра, сборка и разборка', df_sum: 100_000_00 };
  // Скидка 5 %: согласие не нужно. Почта и мессенджеры не подключены, поэтому файл отправляет менеджер.
  await s.start('deal_offer', { ...offer, df_cut: 5 }, manager);
  await until(s, 'предложение собрано', async () => (await s.tasks(manager)).length === 1);
  assert.deepEqual(await s.tasks(owner), []);
  const [first] = await deals(s);
  assert.deepEqual([first.de_stage, first.de_sum, first.de_offer, first.de_step, first.de_day], ['offer', 95_000_00, offer.df_what, 'Узнать, что клиент решил по предложению', day(3)]);
  assert.equal(first.de_till, day(14), 'цена действует две недели, если не сказали иначе');
  const [doc] = await s.t.sql`select title, status, pdf_id from documents`;
  assert.deepEqual([doc.status, !!doc.pdf_id, /^Предложение № /.test(doc.title)], ['ready', true, true]);
  await s.done(manager, 'отправляет предложение клиенту: Рустам');

  // Скидка 30 %: отказ возвращает менеджеру, 20 % согласовали. Пока решают, цена в сделке прежняя.
  const line = letters();
  await s.start('deal_offer', { ...offer, df_cut: 30, df_why: 'Постоянный клиент' }, manager);
  assert.match(JSON.stringify(await s.task(owner, 'согласует скидку 30 %')), /Постоянный клиент/);
  await s.decide(owner, 'согласует скидку 30 %', false, 'Не больше двадцати');
  assert.equal((await deals(s))[0].de_sum, 95_000_00);
  await s.done(manager, 'меняет скидку, её не согласовали', { df_sum: 100_000_00, df_cut: 20, df_why: 'Постоянный клиент' });
  await s.decide(owner, 'согласует скидку 20 %', true);
  await until(s, 'предложение ушло', async () => line.sent.length === 1);
  assert.equal((await deals(s))[0].de_sum, 80_000_00);
  assert.match(line.sent[0].text, /^Здравствуйте! Отправляем предложение\. Цена: 80/);
  assert.equal(line.sent[0].files, 1, 'файл приложен');
  assert.deepEqual(await s.tasks(manager), []);
  // Ошибка в скидке заканчивается понятно и ничего не портит.
  await s.start('deal_offer', { ...offer, df_cut: 100 }, manager);
  assert.match((await s.requests()).at(-1)!.result!, /от 0 до 99/);
  // Через три дня спросят, что решили. Договорились: сумма уже стоит.
  await s.move('deals', id, 'de_day', day(-1));
  await s.tick();
  await s.done(manager, 'Узнать, что клиент решил по предложению', { dx_said: 'won', dx_sum: 80_000_00 });
  assert.equal((await deals(s))[0].de_stage, 'won');
  assert.deepEqual(await s.broken(), []);
});

test('сделку выиграли: доход один, исполнитель получает обещанное без цены, вопрос возвращается менеджеру, долг и давний клиент не забыты', async () => {
  const s = await shop();
  const { manager, maker, owner } = s.as;
  const call = async (what: string, phone: string) => { await s.start('deal_new', { dm_name: what, dm_phone: phone, dm_what: what, dm_need: 'Две машины', dm_sum: 50_000_00, dm_step: 'Позвонить', dm_day: day(5) }, manager); return (await s.rows('deals')).at(-1)!.id; };
  const id = await call('Настройка техники', '+77010000005');
  // Менеджер сам перетащил карточку в «Выиграна».
  await s.edit('deals', id, { de_stage: 'won' }, manager);
  await s.done(manager, 'записывает, как клиент платит: Настройка техники', { dw_paid: 'now', dw_sum: 50_000_00, dw_more: 'work' });
  assert.deepEqual(await s.money(), [['income', 50_000_00]]);
  assert.deepEqual((await s.rows('payments', manager)).map((r) => [r.data.pm_what, r.data.pm_status, r.data.pm_booked]), [['Настройка техники', 'paid', 50_000_00]]);
  await s.done(manager, 'передаёт в работу: Настройка техники', { dh_what: 'Настроить две машины', dh_until: day(4) });
  await s.done(maker, 'смотрит, всё ли понятно', { dh_clear: 'no', dh_ask: 'Какой адрес?' });
  await s.done(manager, 'передаёт в работу: Настройка техники. Какой адрес?', { dh_what: 'Настроить две машины, Абая 10', dh_until: day(4) });
  await s.done(maker, 'смотрит, всё ли понятно', { dh_clear: 'yes' });
  assert.deepEqual([(await deals(s))[0].de_work, (await deals(s))[0].de_doer, (await deals(s))[0].de_until], ['doing', maker.id, day(4)]);
  // Исполнитель видит, что обещали, но не видит цены, клиентов и сделок.
  const job = await s.task(maker, 'делает: Настройка техники');
  const all = JSON.stringify([await ok(maker.get(`/tasks/${job.id}`)), await ok(maker.get(`/requests/${job.request?.id ?? job.requestId}`))]);
  assert.ok(all.includes('Абая 10') && !all.includes('5000000') && !all.includes('+7701'), all.slice(0, 400));
  for (const base of ['clients', 'deals', 'payments']) assert.notEqual((await maker.post(`/bases/${await s.base(base)}/query`, {})).status, 200, base);
  await s.done(maker, 'делает: Настройка техники', { dh_result: 'Настроено' });
  assert.equal((await deals(s))[0].de_work, 'ready');
  assert.ok((await s.notices(manager)).some((x) => x.startsWith('Готово: Настройка техники')));
  // Исполнителю деньги и отчёты закрыты, управляющему открыты.
  assert.notEqual((await maker.get('/finance/operations')).status, 200);
  assert.equal((await owner.get('/finance/operations')).status, 200);

  // Оплатят позже: срок прошёл, менеджер спрашивает, заплатили, доход записан один раз.
  const later = await call('Обучение', '+77010000006');
  await s.edit('deals', later, { de_stage: 'won' }, manager);
  await s.done(manager, 'записывает, как клиент платит: Обучение', { dw_paid: 'later', dw_sum: 20_000_00, dw_until: day(2), dw_more: 'done' });
  assert.equal((await s.money()).length, 1);
  await s.move('payments', (await s.rows('payments'))[1].id, 'pm_until', day(-2));
  await s.tick();
  await s.done(manager, 'узнаёт, когда придёт оплата: Обучение', { pl_said: 'paid' });
  assert.deepEqual(await s.money(), [['income', 50_000_00], ['income', 20_000_00]]);

  // Три месяца тишины: зовут того, с кем сейчас ничего не идёт.
  const clients = await s.rows('clients');
  for (const c of clients) { assert.equal(c.data.cl_last, day(0)); await s.move('clients', c.id, 'cl_last', day(-90)); }
  await s.start('deal_new', { dm_client: [clients[0].id], dm_what: 'Ещё одна машина', dm_step: 'Позвонить', dm_day: day(5) }, manager);
  await s.tick();
  await s.done(manager, 'зовёт клиента, который давно не был: Обучение', { cbc_said: 'no' });
  assert.deepEqual(await s.tasks(manager), []);
  assert.deepEqual(await s.broken(), []);
});

test('первый экран у каждого свой, а отчёты управляющего отвечают на его вопросы', async () => {
  const s = await shop();
  const { manager, maker, owner } = s.as;
  await s.link('deal_lead', LEAD);
  await s.done(manager, 'звонит по заявке', { dn_said: 'no', dn_why: 'other' });
  await s.start('deal_new', { dm_name: 'Рустам', dm_phone: '+77010000004', dm_what: 'Стенд', dm_sum: 70_000_00, dm_step: 'Позвонить', dm_day: day(1) }, manager);
  await s.edit('deals', (await s.rows('deals'))[1].id, { de_stage: 'won' }, manager);
  assert.deepEqual(await screens(s, manager), { 'Мои сделки': ['tasks', 'start', 'board', 'sold', 'won', 'open'] });
  assert.deepEqual(await screens(s, maker), {}, 'исполнителю хватает своих задач на главной');
  assert.ok('Продажи сегодня' in (await screens(s, owner)));
  assert.deepEqual(Object.keys(await figures(manager)).sort(), ['Воронка сделок', 'Почему проигрываем']);
  const all = await figures(owner);
  assert.deepEqual(all['Почему проигрываем'].rows.map((r) => [r.label, r.cells[0][0].v]), [['Выбрали других', 1]]);
  assert.deepEqual(all['Продажи по менеджерам'].rows.map((r) => r.cells.map((c) => c[0]?.v ?? 0)), [[70_000, 1, 1]]);
  assert.deepEqual(all['Откуда приходят сделки'].rows.map((r) => r.label).sort(), ['Карты и поиск', 'Не заполнено']);
});
