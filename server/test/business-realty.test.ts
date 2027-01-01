// Агентство недвижимости: заявка, подбор, показ, бронь и комиссия под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { due, figures, letters, screens, wake } from './business-deals-kit.ts';
import { day, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const office = async (): Promise<Stand> => { const x = await Stand.of('realty', ['realtor', 'owner']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });

const BUYER = { hl_name: 'Анна', hl_phone: '+77010000001', hl_side: ['buy'], hl_budget: 30_000_000_00, hl_want: 'Две комнаты, тихий двор', hl_from: 'ads' };
const later = { hl_step: 'Показать две квартиры', hl_day: day(3) };

test('заявка покупателя: агент звонит, подходящие объекты находятся сами, чуть дороже бюджета тоже, а чужое не видно', async () => {
  const s = await office();
  const { realtor, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const home = (name: string, price: number, more = {}) => s.add('homes', { ho_name: name, ho_price: price, ho_deal: 'sell', ho_status: 'open', ...more }, owner);
  await home('Абая 10', 32_000_000_00, { ho_rooms: 2, ho_area: 'Центр' });
  await home('Дорогой дом', 60_000_000_00);
  await home('В аренду', 300_000_00, { ho_deal: 'let' });
  await home('Ещё готовим', 20_000_000_00, { ho_status: 'prep' });
  assert.equal((await s.link('home_lead', BUYER)).status, 200);
  const one = async () => (await s.rows('clients'))[0].data;
  assert.deepEqual([(await one()).rb_stage, (await one()).rb_budget, (await one()).cl_from], ['new', 30_000_000_00, 'ads']);
  await s.done(realtor, 'звонит по заявке: Анна', { hl_said: 'talk', hl_budget: 30_000_000_00, hl_rooms: 2, hl_area: 'Центр', ...later });
  assert.deepEqual([(await one()).rb_stage, (await one()).rb_rooms, (await one()).rb_step, (await one()).rb_day], ['look', 2, 'Показать две квартиры', day(3)]);
  const told = async () => (await s.notices(realtor)).filter((x) => x.startsWith('Подходит клиенту Анна'));
  assert.equal((await told()).length, 1, JSON.stringify(await s.notices(realtor)));
  assert.match((await told())[0], /Абая 10, 32.000.000\. Центр/);

  // Второй агент: чужих клиентов не видит, объекты видит все, телефон собственника закрыт вместе с клиентом.
  const second = await s.t.user({ roles: ['realtor'], name: 'Вера' });
  assert.deepEqual(await s.rows('clients', second), []);
  assert.equal((await s.rows('homes', second)).length, 4);
  assert.equal((await s.rows('clients', owner)).length, 1);
  // Тот же покупатель обратился снова: второй карточки нет, и звонит тот же агент.
  await s.link('home_lead', { ...BUYER, hl_want: 'И гараж' });
  assert.equal((await s.rows('clients')).length, 1);
  assert.deepEqual(await s.tasks(second), []);
  await s.done(realtor, 'звонит по заявке: Анна', { hl_said: 'no', hl_why: 'other' });
  assert.deepEqual([(await one()).rb_stage, (await one()).rb_why], ['lost', 'other']);
  // Отказался: день наступил, а задачи нет.
  await due(s, 'clients', (await s.rows('clients'))[0].id, 'rb_day');
  assert.deepEqual(await s.tasks(realtor), []);
  assert.deepEqual(await s.broken(), []);
});

test('собственник позвонил сам: объект заведён, покупатели под него найдены, договор не заканчивается молча', async () => {
  const s = await office();
  const { realtor, owner } = s.as;
  const second = await s.t.user({ roles: ['realtor'], name: 'Вера' });
  const buyer = { hc_name: 'Олег', hc_phone: '+77010000002', hc_side: ['buy'], hc_budget: 20_000_000_00, hc_step: 'Подобрать', hc_day: day(2) };
  await s.start('home_client', buyer, second);
  await s.start('home_client', { ...buyer, hc_name: 'Без денег', hc_phone: '+77010000003', hc_budget: 5_000_000_00 }, second);
  // Чужого покупателя первый агент себе не забирает.
  await s.start('home_client', { ...buyer, hc_name: 'Олег Ким' }, realtor);
  assert.match((await s.requests()).at(-1)!.result!, /ведёт другой агент/);
  assert.equal((await s.rows('clients')).length, 2);
  await s.start('home_client', { hc_name: 'Марат', hc_phone: '+77010000004', hc_side: ['sell'], hc_home: 'Сатпаева 5', hc_step: 'Осмотреть', hc_day: day(1) }, realtor);
  const [home] = await s.rows('homes');
  const seller = (await s.rows('clients')).at(-1)!;
  assert.deepEqual([home.data.ho_name, home.data.ho_status, home.data.ho_deal, home.data.ho_owner, home.data.ho_who], ['Сатпаева 5', 'prep', 'sell', [seller.id], realtor.id]);
  // Собственнику тоже назначен следующий шаг.
  await due(s, 'clients', seller.id, 'rb_day');
  await s.done(realtor, 'связывается с клиентом: Марат. Осмотреть', { hn_said: 'rest' });
  // Объект готов: покупателя с подходящим бюджетом узнаёт его агент, а не все подряд.
  await s.edit('homes', home.id, { ho_price: 21_000_000_00, ho_rooms: 2, ho_until: day(60), ho_status: 'open' }, realtor);
  const news = (await s.notices(second)).filter((x) => x.startsWith('Подходящий объект'));
  assert.deepEqual([news.length, /Сатпаева 5.*под эту цену: 1, например Олег/.test(news[0])], [1, true]);
  assert.ok(!(await s.notices(realtor)).some((x) => x.startsWith('Подходящий объект')));
  // Чужой объект агент поправить не может.
  assert.notEqual((await second.patch(`/rows/${home.id}`, { version: 2, data: await s.keyed('homes', { ho_price: 1 }) })).status, 200);
  // Договор: за две недели задача агенту объекта. Продлили, и через новый срок спросят снова. Не продлили: снят.
  await s.edit('homes', home.id, { ho_until: day(10) }, realtor);
  await s.tick();
  await s.done(realtor, 'продлевает договор с собственником: Сатпаева 5', { ht_said: 'next', ht_day: day(90), ht_price: 20_500_000_00 });
  assert.deepEqual([(await s.rows('homes'))[0].data.ho_until, (await s.rows('homes'))[0].data.ho_price], [day(90), 20_500_000_00]);
  await s.edit('homes', home.id, { ho_until: day(5) }, realtor);
  await s.tick();
  await s.done(realtor, 'продлевает договор с собственником', { ht_said: 'off' });
  assert.equal((await s.rows('homes'))[0].data.ho_status, 'off');
  assert.ok(owner);
  assert.deepEqual(await s.broken(), []);
});

test('показ, отзыв собственнику, бронь на двоих, срыв и комиссия', async () => {
  const s = await office();
  const { realtor, owner } = s.as;
  const second = await s.t.user({ roles: ['realtor'], name: 'Вера' });
  await s.start('home_client', { hc_name: 'Марат', hc_phone: '+77010000004', hc_side: ['sell'], hc_home: 'Сатпаева 5', hc_step: 'Осмотреть', hc_day: day(9) }, second);
  await s.start('home_client', { hc_name: 'Олег', hc_phone: '+77010000002', hc_side: ['buy'], hc_budget: 25_000_000_00, hc_step: 'Подобрать', hc_day: day(9) }, realtor);
  const [home] = await s.rows('homes');
  const [seller, buyer] = await s.rows('clients');
  const show = { hs_client: [buyer.id], hs_home: [home.id], hs_at: new Date(Date.now() + 3 * 86_400_000).toISOString() };
  assert.notEqual((await realtor.post(`/processes/${await s.process('home_show')}/start`, { data: show })).status, 200, 'на объект, который ещё не показывают, показ не назначить');
  await s.edit('homes', home.id, { ho_price: 24_000_000_00, ho_status: 'open' }, second);
  await s.start('home_show', show, realtor);
  const [visit] = await s.rows('showings');
  assert.deepEqual([visit.data.sh_name, visit.data.sh_who, visit.data.sh_status], ['Сатпаева 5, Олег', realtor.id, 'wait']);
  assert.equal((await s.rows('clients'))[1].data.rb_stage, 'show');
  assert.ok((await s.notices(second)).some((x) => x.startsWith('Ваш объект покажут')));
  assert.deepEqual(await s.rows('showings', second), []);
  // Накануне писать некуда: агент звонит сам.
  await s.move('showings', visit.id, 'sh_at', 23);
  await s.tick();
  await s.done(realtor, 'подтверждает показ с клиентом: Сатпаева 5, Олег', { hq_said: 'yes' });
  assert.equal((await s.rows('showings'))[0].data.sh_status, 'sure');
  await s.move('showings', visit.id, 'sh_at', -2);
  await s.tick();
  const line = letters();
  await s.done(realtor, 'записывает, как прошёл показ', { hf_said: 'done', hf_what: 'Нравится, но дорого', hf_minus: ['price'], hf_tell: 'Квартира понравилась, просят скидку.', hf_step: 'Обсудить цену', hf_day: day(2) });
  assert.deepEqual(line.sent.map((x) => [x.to, x.text]), [['77010000004', 'Здравствуйте! Показали ваш объект: Сатпаева 5. Квартира понравилась, просят скидку.']]);
  line.off();
  assert.deepEqual([(await s.rows('homes'))[0].data.ho_shown, (await s.rows('clients'))[1].data.rb_step], [1, 'Обсудить цену']);
  // Не пришёл: собственнику ничего не уходит, а следующий шаг всё равно назначен.
  await s.start('home_show', show, realtor);
  await s.move('showings', (await s.rows('showings'))[1].id, 'sh_at', -2);
  await s.tick();
  await s.done(realtor, 'записывает, как прошёл показ', { hf_said: 'missed', hf_step: 'Перезвонить', hf_day: day(1) });
  assert.equal((await s.rows('showings'))[1].data.sh_status, 'missed');

  // Бронь: второму агенту объект уже не предложат.
  const deal = { hd_home: [home.id], hd_client: [buyer.id], hd_price: 23_500_000_00, hd_fee: 700_000_00, hd_payer: 'owner', hd_until: day(5) };
  await s.start('home_deal', deal, realtor);
  assert.deepEqual([(await s.rows('homes'))[0].data.ho_status, (await s.rows('homes'))[0].data.ho_hold, (await s.rows('clients'))[1].data.rb_stage], ['hold', day(5), 'deal']);
  assert.notEqual((await second.post(`/processes/${await s.process('home_deal')}/start`, { data: deal })).status, 200);
  await s.done(realtor, 'ведёт сделку до подписания: Сатпаева 5', { hd_said: 'more', hd_more: day(9) });
  assert.equal((await s.rows('homes'))[0].data.ho_hold, day(9));
  const dueDay = (await s.t.sql`select due_at from tasks where status = 'open' order by created_at desc limit 1`)[0].due_at as Date;
  assert.ok(dueDay.getTime() > Date.now() + 8 * 86_400_000, 'срок задачи сдвинулся вместе с бронью');
  await s.done(realtor, 'ведёт сделку до подписания', { hd_said: 'off', hd_why: 'Не дали кредит' });
  assert.deepEqual([(await s.rows('homes'))[0].data.ho_status, (await s.rows('homes'))[0].data.ho_hold ?? null, (await s.rows('clients'))[1].data.rb_stage], ['open', null, 'look']);
  assert.ok((await s.notices(owner)).some((x) => x === 'Сделка сорвалась: Сатпаева 5. Не дали кредит'));
  assert.deepEqual(await s.money(), []);

  // Подписали, комиссию заплатит собственник: долг виден агенту, а деньги в финансах один раз.
  await s.start('home_deal', deal, realtor);
  await s.done(realtor, 'ведёт сделку до подписания', { hd_said: 'sign', hd_how: 'wait', hd_due: day(3) });
  const [fee] = await s.rows('payments', realtor);
  assert.deepEqual([fee.data.pm_what, fee.data.pm_client, fee.data.pm_sum, fee.data.pm_status], ['Комиссия: Сатпаева 5', [seller.id], 700_000_00, 'wait']);
  assert.deepEqual(await s.rows('payments', second), [], 'комиссию коллеги другой агент не видит');
  assert.deepEqual([(await s.rows('homes'))[0].data.ho_status, (await s.rows('homes'))[0].data.ho_price, (await s.rows('clients'))[1].data.rb_stage], ['done', 23_500_000_00, 'won']);
  await s.move('payments', fee.id, 'pm_until', day(-2));
  await s.tick();
  await s.done(realtor, 'узнаёт, когда придёт оплата', { pl_said: 'paid' });
  assert.deepEqual(await s.money(), [['income', 700_000_00]]);
  assert.notEqual((await realtor.get('/finance/operations')).status, 200);
  assert.deepEqual(await s.broken(), []);

  assert.deepEqual(Object.keys(await screens(s, realtor)), ['Мои показы и клиенты']);
  assert.ok('Агентство сегодня' in (await screens(s, owner)));
  const all = await figures(owner);
  assert.deepEqual(all['Что смущает покупателей'].rows.map((r) => r.label), ['Цена']);
  assert.deepEqual(all['Комиссия по агентам'].rows.map((r) => r.cells.map((c) => c[0]?.v ?? 0)), [[700_000, 0]]);
});

test('не дозвонились до продавца три раза: заявка закрыта, и видно почему', async () => {
  const s = await office();
  await s.link('home_lead', { hl_name: 'Дана', hl_phone: '+77010000008', hl_side: ['let'] });
  for (let i = 0; i < 3; i++) { await s.done(s.as.realtor, 'звонит по заявке: Дана', { hl_said: 'none' }); await wake(s); }
  assert.deepEqual([await s.tasks(s.as.realtor), (await s.rows('clients'))[0].data.rb_why ?? null, (await s.requests())[0].result], [[], 'silent', 'Не дозвонились за три раза']);
  assert.deepEqual(await s.broken(), []);
});
