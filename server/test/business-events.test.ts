// Праздники: от заявки и сметы до чек-листа, расчёта с подрядчиками и приглашения через год. Всё под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, phone, Stand } from './business-kit.ts';
import { answer, due, figures, screens, wake } from './business-deals-kit.ts';

const stands: Stand[] = [];
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const open = async (): Promise<Stand> => { await clear(); const s = await Stand.of('events', ['manager', 'party_host', 'owner']); stands.push(s); return s; };
after(clear);
const party = async (s: Stand) => (await s.rows('parties')).at(-1)!;
const state = async (s: Stand) => (await s.rows('parties')).map((r) => r.data.pty_status);
const bills = async (s: Stand) => (await s.rows('payments')).map((p) => [p.data.pm_what, p.data.pm_sum, p.data.pm_status, p.data.pm_until]);

test('праздник: заявка с сайта, смета, предоплата, подрядчики, остаток, чек-лист, расчёт и приглашение через год', async () => {
  const s = await open();
  const { manager, party_host: host, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const dj = await s.add('contractors', { pct_name: 'Диджей Макс', pct_kind: 'music', pct_phone: '+77010000050' }, host);
  await s.edit('contractors', dj, { pct_price: 'от 300' }, manager);
  // День уже занят другим праздником: менеджер видит это в задаче.
  await s.add('parties', { pty_name: 'Свадьба: Олег', pty_day: day(20), pty_status: 'sure' });
  const sent = await s.link('party_link', { pyl_name: 'Анна', pyl_phone: '+77010000001', pyl_kind: 'birth', pyl_day: day(20), pyl_guests: 30, pyl_wish: 'Фокусник', pyl_from: 'advice', pyl_agree: true });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  await s.done(manager, 'Других праздников в этот день: 1', { pyl_said: 'talk', pyl_when: day(30), pyl_time: '18:00', pyl_people: 30, pyl_place: 'Кафе «Угол»', pyl_note: 'Фокусник' });
  const card = await party(s);
  assert.deepEqual([card.data.pty_name, card.data.pty_status, card.data.pty_day, (await s.rows('clients')).length], ['День рождения: Анна', 'talk', day(30), 1]);

  // Без строк и суммы смета не уходит. Потом менеджер вписывает строки, а сумма складывается сама.
  await s.done(manager, 'Строки сметы впишите на странице', { pyf_pre: 200_00 });
  const line = (data: object) => s.add('party_lines', { ptl_party: [card.id], ...data }, manager);
  await line({ ptl_name: 'Ведущий и музыка', ptl_who: [dj], ptl_price: '400', ptl_cost: '300', ptl_hour: '17:00' });
  await line({ ptl_name: 'Меню', ptl_state: 'own', ptl_count: 30, ptl_price: '20' });
  await s.done(manager, 'Проверьте числа', { pyf_menu: 'Фуршет', pyf_pre: 200_00, pyf_until: day(2) });
  assert.deepEqual([(await party(s)).data.pty_sum, (await party(s)).data.pty_gain], [1000_00, 700_00]);
  await s.done(manager, 'узнаёт ответ на смету', { pyt_said: 'change', pyt_wish: 'Без фуршета' });
  await s.done(manager, 'Клиент просит изменить: Без фуршета', { pyf_menu: 'Ужин', pyf_sum: 900_00, pyf_pre: 200_00, pyf_until: day(2) });
  await answer(s, 'party_offer', { pyt_said: 'yes' });
  assert.deepEqual([(await party(s)).data.pty_status, await bills(s), (await s.tasks(manager)).length], ['hold', [['Предоплата: День рождения: Анна', 200_00, 'wait', day(2)]], 1]);
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, manager);
  assert.deepEqual([(await party(s)).data.pty_status, await s.money(), await s.tasks(manager)], ['sure', [['income', 200_00]], []]);

  // Координатор не видит денег.
  const [seen] = (await s.rows('parties', host)).slice(-1);
  const [part] = await s.rows('party_lines', host);
  assert.deepEqual([Object.keys(seen.data).filter((k) => /sum|pre|paid|left|cost|gain/.test(k)), Object.keys(part.data).filter((k) => /price|sum|cost/.test(k)), (await s.rows('contractors', host))[0].data.pct_price], [[], [], undefined]);

  // Неделя до праздника.
  await s.edit('parties', card.id, { pty_day: day(6) }, manager);
  await s.tick();
  await s.done(host, 'звонит подрядчикам', { pyw_said: 'some', pyw_day: day(1) });
  await wake(s);
  await s.done(host, 'Ещё не подтвердили: 1', { pyw_said: 'all' });
  assert.deepEqual((await s.rows('party_lines')).map((l) => l.data.ptl_state), ['sure', 'own']);
  // Три дня: гостей больше, остаток выставлен без уже оплаченного.
  await s.edit('parties', card.id, { pty_day: day(2) }, manager);
  await s.tick();
  await s.done(manager, 'уточняет с клиентом гостей, меню и время', { pyz_guests: 35, pyz_time: '18:00', pyz_where: 'Кафе «Угол»', pyz_menu: 'Ужин', pyz_sum: 1000_00 });
  await s.done(manager, 'просит оплатить остаток', {});
  assert.deepEqual((await bills(s)).at(-1), ['Остаток: День рождения: Анна', 800_00, 'wait', day(1)]);
  // Срок остатка прошёл: менеджер узнаёт, когда заплатят, и записывает новый день.
  await due(s, 'payments', (await s.rows('payments')).at(-1)!.id, 'pm_until');
  await s.done(manager, 'узнаёт, когда придёт оплата: Анна', { pl_said: 'promise', pl_day: day(1) });
  assert.deepEqual((await bills(s)).at(-1), ['Остаток: День рождения: Анна', 800_00, 'wait', day(1)]);
  assert.ok((await s.notices(host)).some((x) => /Гостей: 35/.test(x)));
  // День передвинули: детали уточняют заново, но второго счёта на остаток нет.
  const again = async () => { await s.done(manager, 'уточняет с клиентом гостей, меню и время', { pyz_guests: 35, pyz_time: '18:00', pyz_where: 'Кафе «Угол»', pyz_menu: 'Ужин', pyz_sum: 1000_00 }); assert.equal((await bills(s)).length, 2); };
  // Накануне и сам день.
  await s.edit('parties', card.id, { pty_day: day(1) }, manager);
  await s.tick();
  await again();
  await s.done(host, 'проверяет, всё ли готово к завтрашнему дню', { pyd_place: true, pyd_wrong: 'Нет скатертей' });
  assert.ok((await s.notices(owner)).some((x) => /готово не всё.*Нет скатертей/.test(x)));
  await s.edit('parties', card.id, { pty_day: day(0) }, manager);
  await wake(s);
  await s.done(host, 'проводит праздник: День рождения: Анна', { pyd_met: true, pyd_guests: true, pyd_plan: true, pyd_clean: true });
  assert.deepEqual([(await party(s)).data.pty_status, (await s.rows('clients'))[0].data.cl_last], ['done', day(0)]);
  await s.edit('payments', (await s.rows('payments'))[1].id, { pm_status: 'paid' }, manager);
  if ((await s.tasks(manager)).length) await again();
  // На следующий день.
  await s.move('parties', card.id, 'pty_day', day(-1));
  await s.tick();
  await s.done(manager, 'рассчитывается с подрядчиками', { pya_sum: 300_00 });
  await s.done(manager, 'узнаёт, всё ли понравилось', { pya_mark: 'bad', pya_words: 'Громко' });
  assert.ok((await s.notices(owner)).some((x) => /недоволен праздником.*Громко/.test(x)));
  assert.deepEqual([await s.money(), (await s.rows('party_lines')).map((l) => l.data.ptl_state)], [[['income', 200_00], ['income', 800_00], ['expense', 300_00]], ['paid', 'own']]);
  // Почти год спустя зовут снова.
  const tel = phone();
  await s.move('parties', card.id, 'pty_day', day(-300));
  await s.tick();
  assert.ok(tel.sent.some((m) => m.text.startsWith('Здравствуйте! Почти год назад')), JSON.stringify(tel.sent));
  tel.off();
  assert.deepEqual([await s.broken(), await s.tasks(manager)], [[], []]);
  assert.deepEqual([Object.keys(await screens(s, manager)), Object.keys(await screens(s, host))], [['Праздники'], ['Подготовка праздников']]);
  assert.ok((await screens(s, owner))['Праздники в цифрах']);
  // В отчёте праздники этого года, а триста дней назад почти всегда год прошлый.
  await s.move('parties', card.id, 'pty_day', day(0));
  assert.ok((await figures(owner))['Сколько приносят праздники'].rows.length);
});

test('праздник по телефону: без предоплаты, отказ, дата без денег и отмена с возвратом', async () => {
  const s = await open();
  const { manager, party_host: host } = s.as;
  await s.start('party_new', { pyn_name: 'Борис', pyn_phone: '+77010000002', pyn_kind: 'corp', pyn_day: day(40), pyn_guests: 50 }, manager);
  await s.done(manager, 'собирает смету: Корпоратив: Борис', { pyf_sum: 500_00 });
  await s.done(manager, 'узнаёт ответ на смету', { pyt_said: 'yes' });
  assert.deepEqual([await state(s), await bills(s)], [['sure'], []], 'без предоплаты дата подтверждена сразу');
  // Отменили: подрядчиков отменяет координатор, возвращать нечего.
  const first = await party(s);
  await s.add('party_lines', { ptl_party: [first.id], ptl_name: 'Зал', ptl_state: 'sure' }, manager);
  await s.edit('parties', first.id, { pty_status: 'cancel' }, manager);
  await s.done(host, 'отменяет подрядчиков', {});
  assert.deepEqual([await s.tasks(manager), await s.money()], [[], []]);

  // Предоплату не внесли: подождали, потом отпустили дату.
  await s.start('party_new', { pyn_client: [(await s.rows('clients'))[0].id], pyn_kind: 'feast', pyn_day: day(50) }, manager);
  await s.done(manager, 'собирает смету: Банкет или кейтеринг: Борис', { pyf_sum: 500_00, pyf_pre: 100_00, pyf_until: day(1) });
  await s.done(manager, 'узнаёт ответ на смету', { pyt_said: 'yes' });
  await s.done(manager, 'просит предоплату', {});
  await wake(s); await wake(s);
  assert.deepEqual([(await s.tasks(manager)).length, (await s.rows('payments')).at(-1)!.data.pm_until], [1, undefined], 'без срока счёт не попадёт и в общую просрочку: дважды не спросят');
  await s.done(manager, 'решает, что с датой', { pyh_said: 'paid' });
  assert.deepEqual([(await state(s)).at(-1), await s.money()], ['sure', [['income', 100_00]]]);
  // А потом отменили: деньги вернули один раз.
  await s.edit('parties', (await party(s)).id, { pty_status: 'cancel' }, manager);
  await s.done(manager, 'решает, вернуть ли деньги за отменённый праздник', { pyo_sum: 100_00 });
  assert.deepEqual((await s.money()).at(-1), ['expense', 100_00]);

  // Отказ от сметы: причина записана, и второй задачи нет.
  await s.start('party_new', { pyn_name: 'Вера', pyn_phone: '+77010000003', pyn_kind: 'kids' }, manager);
  await s.done(manager, 'собирает смету', { pyf_sum: 90_00 });
  await s.done(manager, 'узнаёт ответ на смету', { pyt_said: 'no', pyt_why: 'price' });
  assert.deepEqual([(await party(s)).data.pty_status, (await party(s)).data.pty_why, await s.tasks(manager), await s.broken()], ['cancel', 'price', [], []]);
  // Отменили, пока собирали смету: задача закрылась сама.
  await s.start('party_new', { pyn_name: 'Глеб', pyn_phone: '+77010000004', pyn_kind: 'kids' }, manager);
  await s.edit('parties', (await party(s)).id, { pty_status: 'cancel' }, manager);
  assert.deepEqual([await s.tasks(manager), await s.broken()], [[], []]);
});
