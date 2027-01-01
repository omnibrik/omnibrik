// Юристы: обращение, консультация, условия и части оплаты, документы, сроки, новости и закрытие дела под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { answer, figures, letters, screens, wake } from './business-deals-kit.ts';
import { day, ok, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const firm = async (): Promise<Stand> => { const x = await Stand.of('law', ['lawyer', 'helper', 'owner']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });
const one = async (s: Stand, base: string, n = 0) => (await s.rows(base))[n].data;
/** Свободное время юриста, как его видит помощник в задаче. */
const slots = async (s: Stand, who: string): Promise<string[]> => {
  const [{ id: field }] = await s.t.sql`select object_id as id from config_keys where scope = ${`bases/${await s.base('law_cases')}/fields`} and key = 'cas_meet'`;
  const r = await ok<{ days: { times: string[] }[] }>(s.t.admin.get(`/slots?${new URLSearchParams({ field, by: who })}`));
  return r.days.flatMap((d) => d.times);
};
const TERMS = { lat_text: 'Подготовим иск и придём на заседания', lat_sum: 90_000_00, lat_first: 30_000_00, lat_count: 2, lat_day: day(30), lat_docs: 'Паспорт, договор' };

test('от обращения до суда: проверка на конфликт, консультация, согласие, платежи, документы', async () => {
  const s = await firm();
  const { lawyer, helper, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  await s.add('clients', { cl_name: 'ТОО Ромашка', cl_phone: '+77010000050' }, owner);
  assert.equal((await s.link('case_lead', { lal_name: 'Ким', lal_phone: '+77010000001', lal_kind: 'dispute', lal_story: 'Уволили без причины', lal_other: 'Ромашка', lal_from: 'advice' })).status, 200);
  assert.ok((await s.notices(owner)).some((x) => x.includes('конфликта интересов') && x.includes('ТОО Ромашка')));
  const [free] = await slots(s, lawyer.id);
  await s.done(helper, 'звонит по новому обращению', { lal_said: 'talk', lal_who: lawyer.id, lal_at: free });
  assert.deepEqual([(await one(s, 'law_cases')).cas_stage, (await one(s, 'law_cases')).cas_meet, (await one(s, 'law_cases')).cas_who], ['meet', free, lawyer.id]);
  assert.ok(!(await slots(s, lawyer.id)).includes(free), 'время занято');
  // О чём дело, на экране телефона не видно, а помощник не видит и самой сути.
  const texts = [...(await s.requests()).map((r) => r.title), ...(await s.tasks(helper)).map((x) => x.title), ...(await s.notices(lawyer)), ...(await s.notices(helper))];
  assert.ok(!texts.some((x) => x.includes('Уволили') || x.includes('Ромашка')), JSON.stringify(texts));
  const seen = (await s.rows('law_cases', helper))[0].data;
  assert.deepEqual([seen.cas_name, seen.cas_story, seen.cas_other], ['Ким', undefined, undefined]);
  const second = await s.t.user({ roles: ['lawyer'], name: 'Вера' });
  for (const base of ['clients', 'law_cases']) assert.deepEqual(await s.rows(base, second), [], base);
  assert.deepEqual((await s.rows('clients', lawyer)).map((r) => r.data.cl_phone), ['+77010000001']);

  // Накануне напоминание, после встречи решение.
  while ((await s.tasks(helper)).length === 0) await wake(s);
  await s.done(helper, 'напоминает о консультации');
  const [{ id }] = await s.rows('law_cases');
  await s.move('law_cases', id, 'cas_meet', -2);
  await wake(s);
  await s.done(lawyer, 'проводит консультацию', { lam_said: 'think', lam_day: day(3) });
  await wake(s);
  await s.done(lawyer, 'проводит консультацию', { lam_said: 'take', lam_note: 'Есть хорошие шансы' });
  await s.done(lawyer, 'пишет условия для клиента', { ...TERMS, lat_first: 95_000_00 });
  await s.done(lawyer, 'Проверьте числа', TERMS);
  const page = await answer(s, 'case_terms', { lat_said: 'yes' });
  assert.ok(page.includes('Подготовим иск') && !page.includes('Уволили'));
  const c = async () => one(s, 'law_cases');
  assert.deepEqual([(await c()).cas_stage, (await c()).cas_fee, (await c()).cas_left, (await c()).cas_tell], ['docs', 90_000_00, 90_000_00, day(14)]);
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum, r.data.pm_until]), [['Ким: предоплата', 30_000_00, day(3)], ['Ким: 1 из 2', 30_000_00, day(30)], ['Ким: 2 из 2', 30_000_00, (await s.rows('payments'))[2].data.pm_until]]);
  await s.done(helper, 'собирает документы: Ким. Нужно: Паспорт, договор', { lad_said: 'part', lad_miss: 'Договор', lad_day: day(5) });
  const line = letters();
  await wake(s);
  assert.match(line.sent[0].text, /нам нужны от вас: Договор/);
  line.off();
  await s.done(helper, 'собирает документы', { lad_said: 'all' });
  assert.deepEqual([(await c()).cas_stage, (await c()).cas_need ?? null], ['work', null]);
  // Оплату отмечает помощник, гонорара он при этом не видит.
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, helper);
  assert.deepEqual([await s.money(), (await c()).cas_left], [[['income', 30_000_00]], 60_000_00]);
  assert.ok(!('cas_fee' in (await s.rows('law_cases', helper))[0].data));
  assert.deepEqual(await s.broken(), []);
  assert.deepEqual(Object.keys(await screens(s, lawyer)), ['Мои дела и сроки']);
  assert.deepEqual(Object.keys(await screens(s, helper)), ['Обращения и документы']);
  assert.ok('Дела фирмы' in (await screens(s, owner)));
  assert.deepEqual((await figures(owner))['Гонорары по видам дел'].rows.map((r) => r.label), ['Спор или суд']);
});

test('сроки: сделано, перенесли, горит и пропущено. Управляющий узнаёт раньше, чем станет поздно', async () => {
  const s = await firm();
  const { lawyer, owner } = s.as;
  const card = await s.add('law_cases', { cas_name: 'Ким', cas_stage: 'work' }, lawyer);
  const add = (what: string, at: string, more = {}) => s.add('case_dates', { dln_what: what, dln_case: [card], dln_day: at, ...more }, lawyer);
  const row = async (what: string) => (await s.rows('case_dates')).find((r) => r.data.dln_what === what)!.data;
  // До срока десять дней, а вписали только сейчас: задача пришла сразу.
  const first = await add('Подать ответ', day(10));
  assert.equal((await one(s, 'law_cases')).cas_next, day(10));
  await s.tick();
  await s.done(lawyer, 'Подать ответ', { lax_said: 'move', lax_next: day(12) });
  assert.equal((await row('Подать ответ')).dln_day, day(12));
  await s.tick();
  await s.done(lawyer, 'Подать ответ', { lax_said: 'done', lax_note: 'Подали через канцелярию' });
  assert.deepEqual([(await row('Подать ответ')).dln_status, (await one(s, 'law_cases')).cas_next ?? null], ['done', null]);
  assert.equal((await s.requests()).filter((r) => r.status === 'active').length, 0, 'напоминания о сделанном сняты');
  assert.ok(first);

  // Не делает: за три дня знает управляющий, накануне оба, потом срок отмечен пропущенным.
  await add('Заседание', day(9), { dln_hard: true });
  await s.tick();
  await wake(s);
  assert.ok((await s.notices(owner)).some((x) => x.startsWith('Не сделано, а срок') && x.includes('Заседание')));
  await wake(s);
  assert.ok((await s.notices(owner)).some((x) => x.startsWith('ЗАВТРА последний день')) && (await s.notices(lawyer)).some((x) => x.startsWith('ЗАВТРА последний день')));
  await wake(s);
  assert.deepEqual(await s.tasks(lawyer), [], 'день прошёл, и готовиться уже не к чему');
  await s.move('case_dates', (await s.rows('case_dates')).find((r) => r.data.dln_what === 'Заседание')!.id, 'dln_day', day(-1));
  await s.tick();
  assert.equal((await row('Заседание')).dln_status, 'missed');
  assert.deepEqual(await s.tasks(lawyer), []);
  await s.done(owner, 'разбирается с пропущенным сроком', { lap_true: 'ok' });
  assert.equal((await row('Заседание')).dln_status, 'done');

  // Дату поменяли прямо в таблице: прежняя заявка не кричит о старом сроке, за новым следит новая.
  const third = await add('Жалоба', day(8));
  await s.tick();
  await s.edit('case_dates', third, { dln_day: day(13) }, lawyer);
  await s.tick();
  const before = (await s.notices(owner)).filter((x) => x.includes('Жалоба')).length;
  const [old] = await s.t.sql`select id from requests where status = 'active' order by created_at limit 1`;
  await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null and request_id = ${old.id}`;
  await s.rest();
  assert.deepEqual([(await s.notices(owner)).filter((x) => x.includes('Жалоба')).length, (await s.requests()).filter((r) => r.status === 'active').length], [before, 1]);
  // Срок вписали, когда он уже прошёл: он не лежит «Впереди» молча.
  await add('Забытая пошлина', day(-3));
  await s.tick();
  await s.done(owner, 'разбирается с пропущенным сроком', { lap_true: 'bad', lap_plan: 'Просим восстановить' });
  assert.equal((await row('Забытая пошлина')).dln_status, 'missed');
  // Помощнику сроки по делам не открыты.
  assert.notEqual((await s.as.helper.post(`/bases/${await s.base('case_dates')}/query`, {})).status, 200);
  assert.deepEqual(await s.broken(), []);
});

test('новое дело без консультации, перенос и отказ, новости клиенту и закрытие', async () => {
  const s = await firm();
  const { lawyer, helper, owner } = s.as;
  await s.start('case_new', { law_name: 'Дана', law_phone: '+77010000002', law_kind: 'visa', law_who: lawyer.id, law_how: 'terms' }, helper);
  await s.done(lawyer, 'пишет условия для клиента: Дана', { ...TERMS, lat_first: undefined, lat_count: 1, lat_docs: undefined });
  await s.done(lawyer, 'узнаёт, согласен ли клиент', { lat_said: 'yes' });
  await s.done(helper, 'говорит клиенту о первом платеже');
  const c = async (n = 0) => one(s, 'law_cases', n);
  assert.deepEqual([(await c()).cas_stage, (await s.rows('payments')).map((r) => r.data.pm_what)], ['work', ['Дана']]);
  const [{ id }] = await s.rows('law_cases');
  await s.move('law_cases', id, 'cas_tell', day(0));
  await s.edit('law_cases', id, { cas_no: '77-1' }, lawyer);
  await s.tick();
  await s.done(lawyer, 'пишет клиенту, что сделано', { lar_text: 'Анкету подали, ждём ответа', lar_next: day(14) });
  await s.done(lawyer, 'звонит клиенту и рассказывает новости');
  assert.equal((await c()).cas_tell, day(14));
  const extra = await s.add('case_dates', { dln_what: 'Забрать паспорт', dln_case: [id], dln_day: day(40) }, lawyer);
  await s.edit('law_cases', id, { cas_stage: 'done' }, lawyer);
  await s.done(lawyer, 'подводит итог дела', { lac_result: 'Виза получена', lac_given: true });
  assert.deepEqual([(await c()).cas_result, (await c()).cas_closed, (await one(s, 'clients')).cl_last, (await s.rows('case_dates')).find((r) => r.id === extra)!.data.dln_status], ['Виза получена', day(0), day(0), 'off']);
  assert.ok((await s.notices(helper)).some((x) => x.includes('оплачено не всё')));
  await wake(s);
  await s.done(helper, 'спрашивает клиента, доволен ли он работой');

  // Постоянный клиент, второе дело: не пришёл, перенесли, не берём.
  const free = await slots(s, lawyer.id);
  await s.start('case_new', { law_client: [(await s.rows('clients'))[0].id], law_kind: 'job', law_who: lawyer.id, law_how: 'meet', law_at: free[0] }, helper);
  assert.equal((await s.rows('clients')).length, 1);
  const second = (await s.rows('law_cases'))[1];
  while ((await s.tasks(helper)).length === 0) await wake(s);
  await s.done(helper, 'напоминает о консультации');
  await s.move('law_cases', second.id, 'cas_meet', -1);
  await wake(s);
  await s.done(lawyer, 'проводит консультацию', { lam_said: 'move', lam_who: lawyer.id, lam_at: free.at(-1) });
  assert.equal((await c(1)).cas_meet, free.at(-1));
  while ((await s.tasks(helper)).length === 0) await wake(s);
  await s.done(helper, 'напоминает о консультации');
  await s.move('law_cases', second.id, 'cas_meet', -1);
  await wake(s);
  await s.done(lawyer, 'проводит консультацию', { lam_said: 'no', lam_why: 'clash' });
  assert.deepEqual([(await c(1)).cas_stage, (await c(1)).cas_why], ['no', 'clash']);
  assert.ok((await figures(owner))['Почему не берём дела'].rows.some((r) => r.label === 'Конфликт интересов'));
  assert.deepEqual([await s.money(), await s.broken()], [[], []]);
});

test('конфликт интересов ищут и в новом деле, и против идущих дел; отменённая консультация освобождает время', async () => {
  const s = await firm();
  const { lawyer, helper, owner } = s.as;
  await s.add('clients', { cl_name: 'ТОО Рассвет', cl_phone: '+77010000050' }, owner);
  const [free] = await slots(s, lawyer.id);
  await s.start('case_new', { law_name: 'Дана', law_email: 'dana@example.com', law_kind: 'job', law_who: lawyer.id, law_how: 'meet', law_at: free, law_other: 'Рассвет' }, helper);
  const warned = async (words: string) => (await s.notices(owner)).filter((x) => x.includes(words)).length;
  assert.equal(await warned('похожа на вашего клиента «ТОО Рассвет»'), 1);
  // Новый клиент сам стоит другой стороной в деле Даны.
  await s.link('case_lead', { lal_name: 'Рассвет', lal_phone: '+77010000051', lal_kind: 'job', lal_story: 'Нужен юрист' });
  assert.equal(await warned('«Рассвет» похож на другую сторону в деле «Дана»'), 1);
  // Консультация близко, помощник напоминает. Клиент отказался: напоминать не о чем, а время снова свободно.
  while (!(await s.tasks(helper)).some((x) => x.title.includes('консультации') && x.title.includes('Дана'))) await wake(s);
  assert.ok(!(await slots(s, lawyer.id)).includes(free));
  const [{ id }] = (await s.rows('law_cases')).filter((r) => r.data.cas_name === 'Дана');
  await s.edit('law_cases', id, { cas_stage: 'no', cas_why: 'price' }, lawyer);
  assert.deepEqual([(await slots(s, lawyer.id)).includes(free), (await s.tasks(helper)).filter((x) => x.title.includes('Дана'))], [true, []]);
  const off = (await s.rows('law_cases')).find((r) => r.id === id)!.data;
  assert.deepEqual([off.cas_was, off.cas_meet ?? null, await s.broken()], [free, null, []]);
});

test('условия понятны и без предоплаты; дело сняли: счета и сроки закрыты, полученное возвращают', async () => {
  const s = await firm();
  const { lawyer, helper, owner } = s.as;
  const line = letters();
  await s.start('case_new', { law_name: 'Дана', law_phone: '+77010000002', law_kind: 'visa', law_who: lawyer.id, law_how: 'terms' }, helper);
  await s.done(lawyer, 'пишет условия для клиента', { ...TERMS, lat_sum: 100_000_00, lat_first: undefined, lat_count: 1 });
  assert.match(line.sent[0].text, /Оплатить нужно до .*, всего 100.000\. Посмотрите/);
  assert.ok(!line.sent[0].text.includes('редоплата'), line.sent[0].text);
  // Сняли, пока клиент думал: поздний ответ дело не оживит.
  const [{ id }] = await s.rows('law_cases');
  await s.edit('law_cases', id, { cas_stage: 'no', cas_why: 'time' }, lawyer);
  assert.deepEqual([await s.tasks(lawyer), (await s.requests()).filter((r) => r.status === 'active')], [[], []]);
  await s.edit('law_cases', id, { cas_stage: 'terms' }, lawyer);
  await s.done(lawyer, 'пишет условия для клиента', TERMS);
  await answer(s, 'case_terms', { lat_said: 'yes' });
  assert.match(line.sent.at(-2)!.text + line.sent.at(-1)!.text, /Первый платёж: 30.000, оплатить нужно до/);
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, helper);
  await s.add('case_dates', { dln_what: 'Подать документы', dln_case: [id], dln_day: day(40) }, lawyer);
  await s.edit('law_cases', id, { cas_stage: 'no', cas_why: 'time' }, lawyer);
  assert.deepEqual([(await s.rows('payments')).map((r) => r.data.pm_status), (await one(s, 'case_dates')).dln_status, await s.tasks(helper)], [['paid', 'cancel', 'cancel'], 'off', []]);
  await s.done(lawyer, 'решает, сколько вернуть клиенту: Дана', { lao_sum: 20_000_00 });
  await s.done(owner, 'возвращает клиенту');
  assert.deepEqual([await s.money(), await s.broken()], [[['income', 30_000_00], ['expense', 20_000_00]], []]);
  line.off();
});
