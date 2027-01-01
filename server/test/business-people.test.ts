// Процессы каталога про сотрудников и документы: настоящие заявки под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, ok, phone, Stand } from './business-kit.ts';

const stands: Stand[] = [];
after(async () => { for (const s of stands) await s.close(); });
const shelf = async (...a: Parameters<typeof Stand.shelf>): Promise<Stand> => { const s = await Stand.shelf(...a); stands.push(s); return s; };
const results = async (s: Stand) => (await s.requests()).map((r) => [r.status, r.result]);
const last = async (s: Stand) => (await results(s)).at(-1)!;

test('командировка: согласовали, выдали деньги, вернулся и отчитался; без денег бухгалтер не нужен', async () => {
  const s = await shelf(['trip'], ['owner', 'accountant']);
  const { owner, accountant, author } = s.as;
  const go = (more: object) => s.start('trip', { trv_where: 'Астана', trv_why: 'Выставка', trv_from: day(0), trv_to: day(0), ...more }, author);
  await go({ trv_to: day(-3) });
  assert.match((await last(s))[1]!, /раньше первого/);
  await go({ trv_sum: 1000_00 });
  await s.decide(owner, 'согласует поездку', true);
  await s.done(accountant, 'выдаёт');
  assert.deepEqual((await s.rows('trips')).map((r) => [r.data.trp_where, r.data.trp_status, r.data.trp_who]), [['Астана', 'plan', author.id]]);
  await s.done(author, 'чем закончилась поездка', { trv_result: 'Три новых договора', trv_spent: 1200_00 });
  await s.decide(accountant, 'проверяет чеки', true);
  await s.done(accountant, 'доплачивает');
  assert.deepEqual(await s.money(), [['expense', 1000_00], ['expense', 200_00]]);
  // Без денег с собой: чеков нет, и бухгалтера никто не тревожит.
  await go({ trv_where: 'Соседний офис' });
  await s.decide(owner, 'согласует поездку', true);
  await s.done(author, 'чем закончилась поездка', { trv_result: 'Поговорили', trv_spent: 0 });
  assert.deepEqual([await s.tasks(accountant), (await last(s))[0]], [[], 'done']);
  // Потратил свои: их вернут.
  await go({ trv_where: 'Склад' });
  await s.decide(owner, 'согласует поездку', true);
  await s.done(author, 'чем закончилась поездка', { trv_result: 'Забрал образцы', trv_spent: 30_00 });
  await s.decide(accountant, 'проверяет чеки', true);
  await s.done(accountant, 'доплачивает');
  assert.deepEqual((await s.money()).at(-1), ['expense', 30_00]);
  await go({ trv_where: 'Остров' });
  await s.decide(owner, 'согласует поездку', false);
  assert.deepEqual([(await s.rows('trips')).length, (await last(s))[0]], [3, 'failed']);
  assert.deepEqual(await s.broken(), []);
});

test('кандидат: отклик по ссылке, встреча, решение; каждому ответили, даже если писать некуда', async () => {
  const s = await shelf(['candidate'], ['owner']);
  const { owner, author } = s.as;
  const apply = async (name: string, tel: string) => assert.equal((await s.link('candidate', { cad_name: name, cad_phone: tel, cad_job: 'Продавец', cad_rule: true })).status, 200);
  assert.notEqual((await s.link('candidate', { cad_name: 'Без согласия', cad_phone: '+77010000009', cad_job: 'Продавец' })).status, 200);
  const status = async () => (await s.rows('candidates')).map((r) => r.data.cdt_status);
  // Писать пока некуда: об отказе и о встрече говорит человек.
  await apply('Айгуль', '+77010000001');
  await s.done(owner, 'смотрит отклик', { cad_first: 'no' });
  await s.done(owner, 'сообщает об отказе');
  await apply('Борис', '+77010000002');
  await s.done(owner, 'смотрит отклик', { cad_first: 'meet', cad_when: new Date(Date.now() - 60_000).toISOString(), cad_place: 'В магазине' });
  await s.done(owner, 'зовёт на встречу');
  await s.done(owner, 'решает после встречи', { cad_last: 'take', cad_note: 'Есть опыт' });
  await apply('Вера', '+77010000003');
  await s.done(owner, 'смотрит отклик', { cad_first: 'keep' });
  await s.done(owner, 'сообщает, что анкета в запасе');
  assert.deepEqual(await status(), ['no', 'take', 'keep']);
  // Со связью то же самое уходит сообщением, а почему отказали, кандидат не узнаёт.
  const line = phone();
  await apply('Глеб', '+77010000004');
  await s.done(owner, 'смотрит отклик', { cad_first: 'meet', cad_when: new Date(Date.now() - 60_000).toISOString(), cad_place: 'В магазине' });
  await s.done(owner, 'решает после встречи', { cad_last: 'no', cad_note: 'Опоздал на час' });
  // В запас после встречи: об этом тоже пишут, а не молчат.
  await apply('Дина', '+77010000005');
  await s.done(owner, 'смотрит отклик', { cad_first: 'meet', cad_when: new Date(Date.now() - 60_000).toISOString(), cad_place: 'В магазине' });
  await s.done(owner, 'решает после встречи', { cad_last: 'keep', cad_note: 'Нет места' });
  line.off();
  assert.deepEqual(line.sent.map((x) => x.to), ['77010000004', '77010000004', '77010000005', '77010000005']);
  assert.ok(line.sent.every((x) => /Глеб|Дина/.test(x.text) && !/Опоздал|Нет места/.test(x.text)));
  assert.match(line.sent[3].text, /мы сохранили вашу анкету/);
  assert.deepEqual(await s.tasks(owner), []);
  // Срок хранения вышел. Веру за это время взяли, поэтому её анкету удалять не просят.
  await s.edit('candidates', (await s.rows('candidates')).find((r) => r.data.cdt_name === 'Вера')!.id, { cdt_status: 'take' });
  await s.skip();
  assert.deepEqual((await s.tasks(owner)).map((x) => x.title.split(': ')[1]).sort(), ['Айгуль', 'Глеб', 'Дина']);
  assert.notEqual((await author.post(`/bases/${await s.base('candidates')}/query`, {})).status, 200, 'кандидатов видит не каждый');
  assert.deepEqual(await s.broken(), []);
});

test('приём на работу: согласие по ставке, карточка, вход и вопрос через неделю', async () => {
  const s = await shelf(['new_hire', 'probation', 'birthday_staff'], ['owner'], { numbers: { new_hire: { limit: 3000, week: 1 }, probation: { days: 60, more: 10 } } });
  const { owner } = s.as;
  const boss = s.t.admin;
  const helper = await s.t.user({ roles: [], name: 'Наставник' });
  const [{ id: role }] = await s.t.sql`select id from roles where name = 'Роль author'`;
  await s.start('new_hire', { nhr_name: 'Дана Ким', nhr_job: 'Кассир', nhr_rate: 2000_00, nhr_date: day(0), nhr_role: role, nhr_mentor: helper.id }, boss);
  assert.deepEqual(await s.tasks(owner), [], 'ставка ниже порога');
  const [card] = await s.rows('staff');
  assert.deepEqual([card.data.st_name, card.data.st_status, card.data.st_rate, !!card.data.st_user], ['Дана Ким', 'works', 2000_00, true]);
  await s.done(boss, 'готовит всё к первому дню', { nhr_place: true, nhr_keys: true });
  assert.ok((await s.notices(helper)).some((x) => x.startsWith('Сегодня первый день: Дана Ким')));
  await s.skip();
  await s.done(helper, 'как дела у новичка', { nhr_mood: 'hard', nhr_note: 'Не понимает кассу' });
  assert.ok((await s.notices(owner)).some((x) => x.includes('Новичку трудно') && x.includes('Не понимает кассу')));
  // Без входа в CRM и со ставкой выше порога.
  await s.start('new_hire', { nhr_name: 'Егор', nhr_job: 'Повар', nhr_rate: 3000_00, nhr_date: day(0) }, boss);
  await s.decide(owner, 'согласует приём', true);
  assert.equal((await s.rows('staff'))[1].data.st_user ?? null, null);
  await s.done(boss, 'готовит всё к первому дню', {});

  // Испытательный срок: сначала говорит сам человек, потом решает управляющий.
  await s.move('staff', card.id, 'st_hired', day(-60));
  await s.move('staff', (await s.rows('staff'))[1].id, 'st_hired', day(-60));
  await s.tick();
  const dana = await s.enter(card.data.st_user);
  await s.done(dana, 'рассказывает, как идёт работа', { prb_good: 'Клиенты довольны' });
  await s.done(owner, 'остаётся ли Дана', { prb_said: 'more', prb_note: 'Ещё десять дней' });
  await s.done(owner, 'остаётся ли Егор', { prb_said: 'fail', prb_note: 'Не подошли друг другу' });
  await s.skip();
  await s.done(dana, 'рассказывает, как идёт работа', { prb_good: 'Касса сходится' });
  await s.done(owner, 'остаётся ли Дана', { prb_said: 'pass', prb_note: 'Рады' });
  assert.deepEqual((await s.rows('staff')).map((r) => r.data.prn_result), ['pass', 'fail']);

  // День рождения завтра: управляющий знает, а год никто не называет.
  await s.move('staff', card.id, 'st_birth', `1994${day(1).slice(4)}`);
  await s.tick();
  const told = (await s.notices(owner)).filter((x) => x.startsWith('Завтра день рождения'));
  assert.deepEqual(told, ['Завтра день рождения: Дана Ким']);
  assert.deepEqual(await s.broken(), []);
});

test('оценка сотрудника: ответы, разговор, несогласие и итог', async () => {
  const s = await shelf(['staff_review'], []);
  const { author: boss } = s.as;
  const person = await s.t.user({ roles: [], name: 'Жанна' });
  await s.start('staff_review', { rvw_who: person.id, rvw_for: 'Полгода' }, boss);
  await s.done(person, 'отвечает на вопросы', { rvw_proud: 'Новый отдел', rvw_wish: 'Таблицы' });
  await s.done(boss, 'говорит с сотрудником', { rvw_mark: 'good', rvw_deal: 'Курс', rvw_goals: 'Больше продаж' });
  await s.decide(person, 'итоги записаны верно', false, 'Договорились ещё и о ставке');
  await s.done(boss, 'говорит с сотрудником', { rvw_mark: 'good', rvw_deal: 'Курс и ставка', rvw_goals: 'Больше продаж' });
  await s.decide(person, 'итоги записаны верно', true);
  const [r] = await s.rows('staff_talks');
  assert.deepEqual([r.data.stk_name, r.data.stk_who, r.data.stk_talk, r.data.stk_day], ['Жанна', person.id, 'Курс и ставка', day(0)]);
  assert.deepEqual(await s.broken(), []);
});

test('документ: два голоса, замечание, новая версия вместо старой', async () => {
  const s = await shelf(['document_ok'], []);
  const { author } = s.as;
  const [first, second] = [await s.t.user({ roles: [], name: 'Первый' }), await s.t.user({ roles: [], name: 'Вторая' })];
  const [v1, v2] = [await s.file(author), await s.file(author)];
  await s.start('document_ok', { dcs_what: 'График отпусков', dcs_file: [v1], dcs_first: first.id, dcs_second: second.id }, author);
  await s.decide(first, 'согласует документ', true);
  await s.decide(second, 'после первого', false, 'Нет подписи');
  assert.equal((await s.rows('company_papers'))[0].data.cpr_status, 'fix');
  await s.done(author, 'исправляет документ по замечанию', { dcs_file: [v2] });
  await s.decide(first, 'согласует документ', true);
  // Второй открывает уже новую версию.
  assert.equal((await second.get(`/files/${v2}`)).status, 200);
  await s.decide(second, 'после первого', true);
  const [r] = await s.rows('company_papers');
  assert.deepEqual([r.data.cpr_status, r.data.cpr_file, r.data.cpr_day], ['ok', [v2], day(0)]);
  assert.ok((await s.notices(author)).some((x) => x.startsWith('Документ согласован')));
  // Хватает и одного.
  await s.start('document_ok', { dcs_what: 'Меню', dcs_file: [v1], dcs_first: first.id }, author);
  await s.decide(first, 'согласует документ', true);
  assert.equal((await last(s))[0], 'done');
  assert.deepEqual(await s.broken(), []);
});

test('договор: юрист, управляющий, подпись и срок, о котором напомнят', async () => {
  const s = await shelf(['contract_ok', 'contract_end'], ['owner'], { numbers: { contract_ok: { limit: 1000 }, contract_end: { days: 10 } } });
  const { owner, author } = s.as;
  const lawyer = await s.t.user({ roles: [], name: 'Юрист' });
  const file = await s.file(author);
  const go = (more: object) => s.start('contract_ok', { cta_with: 'Дом быта', cta_what: 'Аренда', cta_file: [file], ...more }, author);
  await go({ cta_sum: 5000_00, cta_until: day(300), cta_law: lawyer.id });
  await s.decide(lawyer, 'проверяет текст', false, 'Нет срока оплаты');
  await s.done(author, 'исправляет договор по замечанию', { cta_file: [file] });
  await s.decide(lawyer, 'проверяет текст', true);
  await s.decide(owner, 'согласует договор', false, 'Дорого');
  await s.done(author, 'исправляет договор по замечанию', { cta_file: [file] });
  // Текст изменился, поэтому юрист читает его снова.
  await s.decide(lawyer, 'проверяет текст', true);
  await s.decide(owner, 'согласует договор', true);
  await s.done(author, 'подписывает договор', { cta_said: 'yes', cta_signed: [file] });
  // Мелкий без юриста сразу на подпись, а без суммы решает управляющий.
  await go({ cta_what: 'Вода', cta_sum: 100_00 });
  await s.done(author, 'подписывает договор', { cta_said: 'no' });
  await go({ cta_what: 'О намерениях' });
  await s.decide(owner, 'согласует договор', true);
  await s.done(author, 'подписывает договор', { cta_said: 'yes', cta_signed: [file] });
  const list = await s.rows('contracts');
  assert.deepEqual(list.map((r) => r.data.ctr_status), ['on', 'no', 'on']);
  await s.tick();
  assert.equal((await s.requests()).length, 3, 'напоминать ещё рано');
  await s.move('contracts', list[0].id, 'ctr_until', day(9));
  await s.tick();
  await s.done(author, 'продлевать ли договор', { cte_said: 'next', cte_day: day(8) });
  await s.tick();
  await s.done(author, 'продлевать ли договор', { cte_said: 'off' });
  assert.equal((await s.rows('contracts'))[0].data.ctr_status, 'off');
  assert.deepEqual(await s.broken(), []);
});

test('общая заявка: управляющий решил и назвал, кто сделает', async () => {
  const s = await shelf(['general_request'], ['owner']);
  const { owner, author } = s.as;
  const doer = await s.t.user({ roles: [], name: 'Завхоз' });
  const ask = (what: string) => s.start('general_request', { grq_what: what, grq_until: day(2) }, author);
  const settleWith = async (who: string | null) => { const { id } = await s.task(owner, 'решает по просьбе'); await ok(owner.post(`/tasks/${id}/decide`, { ok: true, data: who ? { grq_who: who } : {} })); await s.rest(); };
  await ask('Новый чайник');
  await settleWith(doer.id);
  await s.done(doer, 'делает: Новый чайник', { grq_done: 'Купил' });
  await s.decide(author, 'проверяет, всё ли сделано', false, 'Он не работает');
  await s.done(doer, 'делает: Новый чайник', { grq_done: 'Поменял' });
  await s.decide(author, 'проверяет, всё ли сделано', true);
  await ask('Повесить афишу');
  await settleWith(null);
  await s.done(author, 'делает: Повесить афишу', { grq_done: 'Готово' });
  await ask('Кофемашина');
  await s.decide(owner, 'решает по просьбе', false, 'Не сейчас');
  assert.deepEqual((await results(s)).map((x) => x[0]), ['done', 'done', 'failed']);
  assert.deepEqual(await s.broken(), []);
});
