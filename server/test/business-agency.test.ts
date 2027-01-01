// Агентство, студия, разработка: заявка, смета и согласие, платежи по частям, задача, доп. работа, срок и сдача под людьми нужных ролей.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, test } from 'node:test';
import { calc } from '@crm/shared/expr';
import type { ConfigDoc } from '@crm/shared/config/doc';
import { inLang } from '../src/core/lang.ts';
import { answer, due, figures, letters, screens, wake } from './business-deals-kit.ts';
import { day, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const studio = async (roles = ['manager', 'maker', 'owner']): Promise<Stand> => { const x = await Stand.of('agency', roles); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });
const one = async (s: Stand, base: string, n = 0) => (await s.rows(base))[n].data;
const offer = (id: string, more: object = {}) => ({ [`${id}_what`]: 'Сайт кофейни', [`${id}_text`]: 'Пять страниц и запись', [`${id}_sum`]: 100_000_00, [`${id}_first`]: 40_000_00, [`${id}_count`]: 3, [`${id}_day`]: day(20), [`${id}_till`]: day(2), ...more });

test('месяц словами: на языке компании, без лишней точки', () => {
  assert.deepEqual([calc('месяц("2027-05-31")', () => null), calc('month({d})', () => null), inLang('en', () => calc('текст("Rent: "; month("2027-05-01"))', () => null))], ['май 2027', null, 'Rent: May 2027']);
});

test('заявка по ссылке, смета, клиент согласился сам по ссылке: проект открыт, платежи дают ровно всю сумму', async () => {
  const s = await studio();
  const { manager, maker, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  assert.equal((await s.link('project_lead', { agm_name: 'Ким', agm_phone: '+77010000001', agw_want: 'Сайт', agw_from: 'advice', agw_agree: true })).status, 200);
  await s.done(manager, 'звонит по заявке', { agw_said: 'talk', agw_more: 'Нужна запись' });
  assert.deepEqual([(await one(s, 'clients')).ag_state, (await one(s, 'clients')).cl_from, (await one(s, 'leads')).ld_status], ['talks', 'advice', 'talk']);
  // Предоплата больше суммы: задача возвращается с подсказкой.
  await s.done(manager, 'готовит смету: Ким. Сайт Нужна запись', offer('agm', { agm_first: 200_000_00 }));
  await s.done(manager, 'Проверьте числа', offer('agm'));
  // Писать некуда, и менеджер знает об этом. Пожелание клиента возвращает смету в работу.
  await s.task(manager, 'Написать клиенту некуда, свяжитесь с ним сами');
  // Заявку подал клиент, но ссылку передаёт тот, кто с ним работает, а не администратор.
  assert.deepEqual((await s.notices(s.t.admin)).filter((x) => x.includes('Передайте ссылку')), []);
  const page = await answer(s, 'project_lead', { agm_said: 'change', agm_wish: 'Дешевле' });
  assert.ok(/100.000/.test(page) && page.includes('Пять страниц') && !page.includes('+7701') && !page.includes('Не отвечают'), page);
  assert.ok((await s.notices(manager)).some((x) => x.includes('Клиент ответил по смете')));
  await s.done(manager, 'Дешевле', offer('agm', { agm_sum: 90_000_01 }));
  await answer(s, 'project_lead', { agm_said: 'yes' });
  // Ответ клиента закрыл и задачу менеджера. Осталось сказать о первом платеже: писать некуда.
  await s.done(manager, 'говорит клиенту о первом платеже');
  assert.deepEqual(await s.tasks(manager), []);
  const p = await one(s, 'projects');
  assert.deepEqual([p.ap_name, p.ap_status, p.ap_budget, p.ap_manager, p.apx_total, p.apx_left], ['Сайт кофейни', 'work', 90_000_01, manager.id, 90_000_01, 90_000_01]);
  const pays = (await s.rows('payments')).map((r) => r.data);
  assert.deepEqual(pays.map((x) => [x.pm_what, x.pm_sum, x.pm_status]), [['Сайт кофейни: предоплата', 40_000_00, 'wait'], ['Сайт кофейни: 1 из 3', 16_666_67, 'wait'], ['Сайт кофейни: 2 из 3', 16_666_67, 'wait'], ['Сайт кофейни: 3 из 3', 16_666_67, 'wait']]);
  assert.equal(pays.reduce((n, x) => n + x.pm_sum, 0), 90_000_01);
  assert.equal(pays[1].pm_until, day(20));
  assert.deepEqual([(await one(s, 'clients')).ag_state, (await one(s, 'leads')).ld_status], ['works', 'won']);

  // Оплата: один доход, а в проекте видно, сколько осталось.
  const [first] = await s.rows('payments');
  await s.edit('payments', first.id, { pm_status: 'paid' }, manager);
  assert.deepEqual(await s.money(), [['income', 40_000_00]]);
  assert.equal((await one(s, 'projects')).apx_left, 50_000_01);
  await s.edit('payments', first.id, { pm_paid: day(-1) }, manager);
  assert.equal((await s.money()).length, 1);

  // Специалист видит проект и клиента, но не деньги и не телефон.
  const seen = JSON.stringify([await s.rows('projects', maker), await s.rows('clients', maker)]);
  assert.ok(seen.includes('Сайт кофейни') && seen.includes('Ким') && !seen.includes('9000001') && !seen.includes('5000001') && !seen.includes('77010000001'), seen);
  assert.notEqual((await maker.post(`/bases/${await s.base('payments')}/query`, {})).status, 200);
  assert.deepEqual(Object.keys(await screens(s, manager)), ['Проекты и клиенты']);
  assert.deepEqual(Object.keys(await screens(s, maker)), ['Моя работа по проектам']);
  assert.ok('Проекты в цифрах' in (await screens(s, owner)));
  assert.ok('Доплаты по проектам' in (await figures(owner)));
  assert.deepEqual(await s.broken(), []);
});

test('клиент позвонил: думает, отказался. Второй раз клиент не заводится, причина видна в отчёте', async () => {
  const s = await studio();
  const { manager } = s.as;
  await s.start('project_new', { agm_name: 'Дана', agm_phone: '+77010000002', agn_want: 'Логотип' }, manager);
  await s.done(manager, 'готовит смету: Дана. Логотип', offer('agm', { agm_what: 'Логотип', agm_first: undefined, agm_count: 1 }));
  await s.done(manager, 'узнаёт ответ по смете: Логотип', { agm_said: 'think', agm_day: day(3) });
  assert.deepEqual(await s.tasks(manager), []);
  await wake(s);
  await s.done(manager, 'узнаёт ответ по смете', { agm_said: 'no', agm_why: 'quiet' });
  assert.deepEqual([(await one(s, 'leads')).ld_status, (await one(s, 'leads')).ld_why, (await s.rows('projects')).length, (await s.rows('payments')).length], ['lost', 'Не отвечают', 0, 0]);
  const [{ id }] = await s.rows('clients');
  await s.start('project_new', { agm_client: [id], agn_want: 'Вывеска' }, manager);
  assert.deepEqual([(await one(s, 'leads', 1)).ld_name, (await one(s, 'leads', 1)).ld_phone, (await s.rows('clients')).length], ['Дана', '+77010000002', 1]);
  // Заплатят всё сразу: предоплата на всю сумму, остатка нет.
  await s.done(manager, 'готовит смету: Дана. Вывеска', offer('agm', { agm_what: 'Вывеска', agm_first: 100_000_00 }));
  await s.done(manager, 'узнаёт ответ по смете', { agm_said: 'yes' });
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum]), [['Вывеска: предоплата', 100_000_00]]);
  await s.done(manager, 'говорит клиенту о первом платеже');
  assert.deepEqual((await figures(manager))['Почему не начали проект'].rows.map((r) => r.label), ['Не отвечают']);
  // Не дозвонились три раза: заявка закрылась сама.
  await s.link('project_lead', { agm_name: 'Тихий', agm_phone: '+77010000009', agw_want: 'Ролик' });
  for (let i = 0; i < 3; i++) { await s.done(manager, 'звонит по заявке', { agw_said: 'none' }); await wake(s); }
  assert.deepEqual([(await one(s, 'leads', 2)).ld_status, (await one(s, 'leads', 2)).ld_why, await s.tasks(manager)], ['lost', 'Не отвечают', []]);
  assert.deepEqual(await s.broken(), []);
});

test('задача, доп. работа с согласием, срок сдвинулся, сдача с замечаниями: последний платёж выставлен сам', async () => {
  const s = await studio();
  const { manager, maker, owner } = s.as;
  const client = await s.add('clients', { cl_name: 'Ким', cl_phone: '+77010000001' }, manager);
  const id = await s.add('projects', { ap_name: 'Сайт', ap_client: [client], ap_manager: manager.id, ap_budget: 100_000_00, ap_until: day(20), ap_status: 'work' }, manager);
  await s.start('project_task', { project: [id], tk_who: maker.id, tk_what: 'Главная страница' }, manager);
  await s.done(maker, 'делает: Главная страница', { tk_result: 'Готово' });
  await s.decide(manager, 'принимает результат', false, 'Мелкий шрифт');
  await s.done(maker, 'делает: Главная страница', { tk_result: 'Крупнее' });
  await s.decide(manager, 'принимает результат', true);

  // Специалист заметил лишнее, цену называет менеджер.
  await s.start('project_extra', { adx_project: [id], adx_what: 'Перевод на английский' }, maker);
  await s.done(manager, 'решает, как делаем доп. работу', { adx_kind: 'paid', adx_sum: 20_000_00, adx_days: 5 });
  await s.done(manager, 'узнаёт, согласен ли клиент', { adx_said: 'yes' });
  const p = async () => (await one(s, 'projects'));
  assert.deepEqual([(await p()).apx_extra, (await p()).apx_total, (await p()).ap_until], [20_000_00, 120_000_00, day(25)]);
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum, r.data.pm_until]), [['Сайт: Перевод на английский', 20_000_00, day(5)]]);
  assert.ok((await s.notices(maker)).some((x) => x.includes('можно начинать: Перевод на английский')));
  await s.start('project_extra', { adx_project: [id], adx_what: 'Поменять цвет' }, maker);
  await s.done(manager, 'решает, как делаем доп. работу: Поменять цвет', { adx_kind: 'free', adx_days: 0 });
  await s.start('project_extra', { adx_project: [id], adx_what: 'Мобильное приложение' }, maker);
  await s.done(manager, 'решает, как делаем', { adx_kind: 'paid', adx_sum: 900_000_00 });
  await s.done(manager, 'узнаёт, согласен ли клиент', { adx_said: 'no', adx_why: 'price' });
  assert.ok((await s.notices(maker)).some((x) => x.includes('клиент не согласен: Мобильное приложение')));
  assert.deepEqual([(await p()).apx_extra, (await s.rows('payments')).length], [20_000_00, 1]);

  await s.start('project_bill', { adb_project: [id], adb_for: 'Хостинг', adb_sum: 5_000_00, adb_until: day(1) }, manager);
  await s.done(manager, 'отправляет счёт клиенту: Сайт, Хостинг');

  // Срок сдвигается: клиент узнаёт сразу, а без связи менеджер получает задачу.
  await s.move('projects', id, 'ap_until', day(1));
  await s.tick();
  await s.done(manager, 'проверяет, успеваем ли: Сайт', { add_said: 'later', add_day: day(9) });
  await s.done(manager, 'сообщает клиенту новый срок');
  assert.equal((await p()).ap_until, day(9));
  await s.move('projects', id, 'ap_until', day(2));
  await s.tick();
  await s.done(manager, 'проверяет, успеваем ли', { add_said: 'ready' });
  const line = letters();
  await s.done(manager, 'показывает результат клиенту', { adc_said: 'fix', adc_wish: 'Опечатка в меню' });
  await s.done(manager, 'раздаёт правки по проекту: Сайт. Опечатка в меню');
  assert.equal((await p()).ap_status, 'work');
  await s.edit('projects', id, { ap_status: 'review' }, manager);
  assert.match(line.sent[0].text, /Проект «Сайт» готов/);
  line.off();
  await s.done(manager, 'показывает результат клиенту', { adc_said: 'yes' });
  assert.deepEqual([(await p()).ap_status, (await one(s, 'clients')).cl_last], ['done', day(0)]);
  // Остаток, на который ещё не было счёта, выставлен один раз и ровно: 120 000 минус 20 000 и 5 000.
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum]), [['Сайт: Перевод на английский', 20_000_00], ['Сайт: Хостинг', 5_000_00], ['Сайт: последний платёж', 95_000_00]]);
  // Просрочка: спрашивает менеджер, об отказе узнаёт управляющий.
  await due(s, 'payments', (await s.rows('payments'))[2].id, 'pm_until');
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
  assert.ok((await s.notices(owner)).some((x) => x.includes('отказался платить')));
  assert.deepEqual(await s.broken(), []);
});

test('агентство версии 1.3.0: прежние процессы целы, рядом появились новые, и они идут на прежних проектах', async () => {
  const old = JSON.parse(readFileSync(resolve(import.meta.dirname, 'templates-1.3.0.json'), 'utf8')).agency as ConfigDoc;
  const s = await Stand.empty();
  stands.push(s);
  await s.install({ doc: old });
  const boss = await s.person('head');
  const manager = await s.person('manager');
  const client = await s.add('clients', { ac_name: 'Ким', ac_phone: '+77010000001', ac_status: 'works' }, manager);
  const id = await s.add('projects', { ap_name: 'Сайт', ap_client: [client], ap_manager: manager.id, ap_budget: 100_000_00, ap_status: 'work' }, manager);
  await s.start('invoice', { project: [id], iv_sum: 30_000_00, iv_for: 'Аванс' }, manager);
  await s.install({ templateId: 'agency' });
  assert.deepEqual(await s.issues(), []);
  // Начатый до установки счёт доходит до конца по-старому, и доход один.
  await s.decide(boss, 'согласует счёт', true);
  await s.done(manager, 'отправляет счёт клиенту');
  await s.done(boss, 'отмечает, что оплата пришла');
  assert.deepEqual(await s.money(), [['income', 30_000_00]]);
  await s.start('project_extra', { adx_project: [id], adx_what: 'Перевод' }, manager);
  await s.done(manager, 'решает, как делаем', { adx_kind: 'paid', adx_sum: 10_000_00, adx_days: 0 });
  await s.done(manager, 'узнаёт, согласен ли клиент', { adx_said: 'yes' });
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, manager);
  assert.deepEqual(await s.money(), [['income', 30_000_00], ['income', 10_000_00]]);
  assert.deepEqual([(await one(s, 'projects')).apx_total, (await s.rows('clients')).length], [110_000_00, 1]);
  assert.deepEqual(await s.broken(), []);
});

test('клиент знает, как платить, до согласия и после; счёт берётся из плана; отменённый проект денег не просит, а полученное возвращают', async () => {
  const s = await studio();
  const { manager, owner } = s.as;
  const line = letters();
  await s.start('project_new', { agm_name: 'Ким', agm_phone: '+77010000001', agn_want: 'Сайт' }, manager);
  await s.done(manager, 'готовит смету', offer('agm'));
  assert.match(line.sent[0].text, /Предоплата 40.000 в течение трёх дней, остаток 60.000 частями раз в месяц, всего частей: 3, первая до .*, всего 100.000\. Сдадим до/);
  await answer(s, 'project_new', { agm_said: 'yes' });
  assert.match(line.sent[1].text, /Первый платёж: 40.000, оплатить нужно до/);
  const [{ id }] = await s.rows('projects');
  const [first] = await s.rows('payments');
  // Счёт на предоплату: вторая строка на те же деньги не появляется, а лишнее сверх сметы не проходит.
  await s.start('project_bill', { adb_project: [id], adb_pay: [first.id] }, manager);
  assert.match(line.sent[2].text, /Счёт: Сайт кофейни: предоплата, 40.000/);
  await s.start('project_bill', { adb_project: [id], adb_for: 'Предоплата', adb_sum: 40_000_00, adb_until: day(3) }, manager);
  assert.match((await s.requests()).at(-1)!.result!, /больше, чем «Всего по проекту»/);
  assert.equal((await s.rows('payments')).length, 4);
  await s.edit('payments', first.id, { pm_status: 'paid' }, manager);
  await s.edit('projects', id, { ap_status: 'cancel' }, manager);
  assert.deepEqual((await s.rows('payments')).map((r) => r.data.pm_status), ['paid', 'cancel', 'cancel', 'cancel']);
  await s.done(manager, 'решает, сколько вернуть клиенту: Сайт кофейни', { adf_sum: 25_000_00, adf_why: 'Начали' });
  await s.done(owner, 'возвращает клиенту');
  assert.deepEqual([await s.money(), (await one(s, 'projects')).apx_gave, await s.broken()], [[['income', 40_000_00], ['expense', 25_000_00]], 25_000_00, []]);
  line.off();
});

test('цену доп. работы специалист не видит и в своей заявке, а отменённый проект снимает вопросы по нему', async () => {
  const s = await studio();
  const { manager, maker } = s.as;
  const client = await s.add('clients', { cl_name: 'Ким', cl_phone: '+77010000001' }, manager);
  const id = await s.add('projects', { ap_name: 'Сайт', ap_client: [client], ap_manager: manager.id, ap_budget: 100_000_00, ap_status: 'work', ap_until: day(2) }, manager);
  await s.start('project_extra', { adx_project: [id], adx_what: 'Перевод' }, maker);
  const request = (await s.requests()).find((r) => r.process === 'project_extra')!.id;
  await s.start('project_task', { project: [id], tk_who: maker.id, tk_what: 'Сверстать' }, manager);
  await s.task(maker, 'делает: Сверстать');
  await s.done(manager, 'решает, как делаем', { adx_kind: 'paid', adx_sum: 77_777_00, adx_days: 0 });
  await s.done(manager, 'узнаёт, согласен ли клиент', { adx_said: 'yes' });
  const mine = await maker.get(`/requests/${request}`);
  assert.equal(mine.status, 200);
  assert.ok(!/7777700|77.?777/.test(JSON.stringify(mine.body)), JSON.stringify(mine.body).match(/.{60}77.?777.{40}/)?.[0]);
  assert.match(JSON.stringify((await manager.get(`/requests/${request}`)).body), /7777700/);
  await s.tick();
  await s.task(manager, 'проверяет, успеваем ли: Сайт');
  await s.edit('projects', id, { ap_status: 'review' }, manager);
  await s.task(manager, 'показывает результат клиенту');
  await s.edit('projects', id, { ap_status: 'cancel' }, manager);
  assert.deepEqual([await s.tasks(manager), await s.tasks(maker), (await one(s, 'projects')).ap_status, await s.broken()], [[], [], 'cancel', []]);
});
