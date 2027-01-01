// Подбор персонала: вакансия, отклик, показ заказчику, собеседование, выход, счёт, гарантия и запас под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { answer, due, figures, letters, screens, wake } from './business-deals-kit.ts';
import { day, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const agency = async (): Promise<Stand> => { const x = await Stand.of('recruitment', ['recruiter', 'manager', 'owner']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });
const one = async (s: Stand, base: string, n = 0) => (await s.rows(base))[n].data;
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
/** Собеседование уже прошло: напомнили, и с тех пор прошло четыре часа. */
async function met(s: Stand): Promise<void> {
  await s.tick();
  await s.done(s.as.recruiter, 'напоминает о собеседовании');
  await s.move('applications', (await s.rows('applications')).find((r) => r.data.apl_step === 'meet')!.id, 'apl_meet', -4);
  await s.tick();
}

test('вакансия заказчика до конца гарантии: счёт в первый день, замена бесплатно, гарантия прошла', async () => {
  const s = await agency();
  const { recruiter, manager, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  await s.start('vacancy_new', { hrv_for: 'client', hrv_name: 'Кофейня', hrv_phone: '+77010000001', hrv_what: 'Бариста', hrv_terms: 'Центр, 2 через 2', hrv_need: 'Опыт от года', hrv_count: 1, hrv_fee: 60_000_00, hrv_days: 90, hrv_who: recruiter.id }, manager);
  await s.done(recruiter, 'начинает поиск: Бариста');
  const [job] = await s.rows('vacancies');
  assert.deepEqual([job.data.vac_who, job.data.vac_left, (await one(s, 'clients')).vac_open_count], [recruiter.id, 1, 1]);
  assert.ok(!('vac_fee' in (await s.rows('vacancies', recruiter))[0].data), 'вознаграждение рекрутеру не видно');

  const apply = { hrl_job: [job.id], hrl_name: 'Асем', hrl_phone: '+77010000010', hrl_text: 'Два года в кофейне', hrl_rule: true };
  const sent = await s.link('apply_link', apply);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  // Откликнулся второй раз: ни второй карточки, ни второй заявки.
  await s.link('apply_link', apply);
  assert.deepEqual([(await s.rows('candidates')).length, (await s.rows('applications')).length], [1, 1]);
  await s.done(recruiter, 'смотрит резюме и говорит с человеком: Асем: Бариста', { hrt_said: 'show', hrt_note: 'Два года опыта, выйдет сразу' });
  const app = async (n = 0) => (await s.rows('applications'))[n].data;
  assert.deepEqual([(await app()).apl_step, (await app()).apl_wait], ['show', 'client']);
  await s.done(manager, 'узнаёт у заказчика, встретится ли он', { hrs_said: 'think', hrs_day: day(2) });
  await wake(s);
  const page = await answer(s, 'apply_show', { hrs_said: 'meet', hrs_when: 'Завтра после обеда' });
  assert.ok(page.includes('Два года опыта') && !page.includes('Асем') && !page.includes('77010000010'), page);
  await s.done(recruiter, 'Удобно: Завтра после обеда', { hrs_deal: 'ok', hrs_at: at(5), hrs_place: 'Абая 10' });
  await met(s);
  await s.done(recruiter, 'узнаёт у обеих сторон', { hrm_said: 'more', hrm_at: at(8), hrm_place: 'Абая 10' });
  await met(s);
  await s.done(recruiter, 'узнаёт у обеих сторон', { hrm_said: 'take', hrm_first: day(0) });
  assert.equal((await app()).apl_step, 'offer');
  await s.tick();
  await s.done(recruiter, 'проверяет, вышел ли человек на работу', { hrd_said: 'yes' });
  assert.deepEqual([(await app()).apl_step, (await app()).apl_safe, (await one(s, 'vacancies')).vac_status, (await one(s, 'vacancies')).vac_took, (await one(s, 'candidates')).cdt_status], ['start', day(90), 'done', 0, 'take']);
  assert.deepEqual((await s.rows('payments')).map((r) => [r.data.pm_what, r.data.pm_sum]), [['Подбор: Асем: Бариста', 60_000_00]]);
  await s.done(manager, 'отправляет счёт заказчику');
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, manager);
  assert.deepEqual(await s.money(), [['income', 60_000_00]]);

  // Через неделю человек ушёл: вакансия снова открыта, замена выходит без счёта.
  const [{ id }] = await s.rows('applications');
  await s.move('applications', id, 'apl_day', day(-8));
  await s.edit('applications', id, { apl_said: 'Работает' }, recruiter);
  await s.tick();
  await s.done(recruiter, 'спрашивает кандидата и того, кто его взял', { hrg_said: 'gone', hrg_why: 'time' });
  assert.deepEqual([(await app()).apl_step, (await one(s, 'vacancies')).vac_status, (await one(s, 'vacancies')).vac_free, (await one(s, 'vacancies')).vac_left], ['gone', 'search', 1, 1]);
  await s.start('apply_new', { hrl_job: [job.id], hrl_name: 'Марат', hrl_phone: '+77010000011' }, recruiter);
  await s.done(recruiter, 'смотрит резюме и говорит с человеком: Марат', { hrt_said: 'show', hrt_note: 'Опыт пять лет' });
  await s.done(manager, 'узнаёт у заказчика', { hrs_said: 'meet', hrs_when: 'Сегодня' });
  await s.done(recruiter, 'договаривается о собеседовании', { hrs_deal: 'ok', hrs_at: at(4), hrs_place: 'Абая 10' });
  await met(s);
  await s.done(recruiter, 'узнаёт у обеих сторон', { hrm_said: 'take', hrm_first: day(0) });
  await s.tick();
  await s.done(recruiter, 'проверяет, вышел ли человек', { hrd_said: 'yes' });
  assert.deepEqual([(await s.rows('payments')).length, (await one(s, 'vacancies')).vac_free, (await one(s, 'vacancies')).vac_status], [1, 0, 'done']);
  assert.ok((await s.notices(manager)).some((x) => x.includes('счёта нет: Марат')));
  const second = (await s.rows('applications'))[1];
  await s.move('applications', second.id, 'apl_day', day(-7));
  await s.edit('applications', second.id, { apl_said: 'Хвалят' }, recruiter);
  await s.tick();
  await s.done(recruiter, 'спрашивает кандидата', { hrg_said: 'risk', hrg_note: 'Далеко ездить' });
  assert.ok((await s.notices(manager)).some((x) => x.includes('Могут расстаться')));
  await wake(s);
  await s.done(recruiter, 'спрашивает кандидата', { hrg_said: 'ok' });
  await s.move('applications', second.id, 'apl_safe', day(5));
  await wake(s);
  await s.done(recruiter, 'спрашивает кандидата', { hrg_said: 'ok' });
  await wake(s);
  assert.equal((await app(1)).apl_step, 'safe');
  await s.done(manager, 'звонит заказчику: гарантия прошла', { hrg_heard: 'Нужен ещё повар' });
  assert.deepEqual(await s.broken(), []);

  assert.deepEqual(Object.keys(await screens(s, recruiter)), ['Мои кандидаты']);
  assert.deepEqual(Object.keys(await screens(s, manager)), ['Вакансии и заказчики']);
  assert.ok('Подбор сегодня' in (await screens(s, owner)));
  assert.ok('Сколько дней закрываем вакансию' in (await figures(owner)));
  // Рекрутер читает все заявки о подборе, но ни вознаграждения, ни телефона заказчика в них нет.
  for (const { id: request, process } of await s.requests()) {
    const card = await recruiter.get(`/requests/${request}`);
    if (['vacancy_new', 'apply_start'].includes(process)) assert.equal(card.status, 200, process);
    if (card.status === 200) assert.ok(!/6000000|60.000|77010000001/.test(JSON.stringify(card.body)), `${process}: ${JSON.stringify(card.body).match(/.{80}(6000000|60.000|77010000001).{40}/)?.[0]}`);
  }
  // Телефон кандидата знает рекрутер, а телефон заказчика менеджер.
  assert.ok(!JSON.stringify(await s.rows('candidates', manager)).includes('7701000001') && !JSON.stringify(await s.rows('clients', recruiter)).includes('77010000001'));
});

test('ищем себе: решает управляющий, счёта нет, отказы вежливые, запас напоминает о себе и умеет забыть', async () => {
  const s = await agency();
  const { recruiter, owner } = s.as;
  await s.start('vacancy_new', { hrv_for: 'own', hrv_what: 'Бухгалтер', hrv_terms: 'Офис', hrv_count: 2, hrv_who: recruiter.id }, owner);
  await s.done(recruiter, 'начинает поиск');
  const [job] = await s.rows('vacancies');
  for (const [i, name] of ['Асем', 'Болат', 'Вера', 'Гульнар'].entries()) await s.start('apply_new', { hrl_job: [job.id], hrl_name: name, hrl_phone: `+7701000002${i}`, hrl_from: 'advice' }, recruiter);
  await s.done(recruiter, 'говорит с человеком: Асем', { hrt_said: 'no', hrt_why: 'skill' });
  await s.done(recruiter, 'вежливо сообщает об отказе: Асем');
  const line = letters();
  await s.done(recruiter, 'говорит с человеком: Болат', { hrt_said: 'keep', hrt_rule: true });
  assert.match(line.sent[0].text, /^Здравствуйте! Спасибо, что откликнулись/);
  line.off();
  await s.done(recruiter, 'говорит с человеком: Вера', { hrt_said: 'show', hrt_note: 'Сильный кандидат' });
  await s.done(owner, 'решает, встретиться ли с кандидатом: Вера', { hrs_said: 'meet', hrs_when: 'В среду' });
  await s.edit('candidates', (await s.rows('candidates'))[2].id, { rcp_agree: true }, recruiter);
  await s.done(recruiter, 'договаривается о собеседовании', { hrs_deal: 'no', hrs_cause: 'other', hrs_keep: true });
  await s.done(recruiter, 'говорит с человеком: Гульнар', { hrt_said: 'show', hrt_note: 'Десять лет опыта' });
  await s.done(owner, 'решает, встретиться ли с кандидатом: Гульнар', { hrs_said: 'meet', hrs_when: 'Сегодня' });
  await s.done(recruiter, 'договаривается о собеседовании', { hrs_deal: 'ok', hrs_at: at(3), hrs_place: 'Офис' });
  await met(s);
  await s.done(recruiter, 'узнаёт у обеих сторон', { hrm_said: 'take', hrm_first: day(0) });
  await s.tick();
  await s.done(recruiter, 'проверяет, вышел ли человек', { hrd_said: 'yes' });
  const list = async () => (await s.rows('applications')).map((r) => [r.data.apl_step, r.data.apl_why ?? null]);
  assert.deepEqual(await list(), [['no', 'skill'], ['keep', null], ['no', 'other'], ['start', null]]);
  assert.deepEqual([(await one(s, 'vacancies')).vac_status, (await one(s, 'vacancies')).vac_left, (await s.rows('payments')).length, (await one(s, 'applications', 3)).apl_safe ?? null], ['search', 1, 0, null]);
  assert.deepEqual((await figures(recruiter))['Почему не взяли'].rows.map((r) => r.label).sort(), ['Выбрал другую работу', 'Не хватает опыта']);

  // Запас: через полгода задача, интересно, а второй просит удалить данные.
  const people = await s.rows('candidates');
  await s.move('candidates', people[1].id, 'rcp_next', day(0));
  await s.move('candidates', people[2].id, 'rcp_next', day(0));
  await s.tick();
  await s.done(recruiter, 'спрашивает, интересны ли человеку предложения: Болат', { hrb_said: 'next', hrb_day: day(90) });
  await s.done(recruiter, 'спрашивает, интересны ли человеку предложения: Вера', { hrb_said: 'erase' });
  const [, bolat, vera] = (await s.rows('candidates')).map((r) => r.data);
  assert.deepEqual([bolat.rcp_next, vera.cdt_name, vera.cdt_phone ?? null, vera.cdt_status], [day(90), 'Данные удалены', null, 'no']);
  assert.ok(due);
  assert.deepEqual(await s.broken(), []);
});

test('сумму не вписали: менеджер впишет, и счёт уйдёт; встреча задним числом не зависает; в запас только по решению и с разрешением', async () => {
  const s = await agency();
  const { recruiter, manager } = s.as;
  const vacancy = { hrv_for: 'client', hrv_name: 'Кофейня', hrv_email: 'cafe@example.com', hrv_what: 'Бариста', hrv_terms: 'Центр', hrv_count: 3, hrv_days: 90, hrv_who: recruiter.id };
  assert.equal((await manager.post(`/processes/${await s.process('vacancy_new')}/start`, { data: vacancy })).status, 400, 'без суммы не отправить');
  await s.start('vacancy_new', { ...vacancy, hrv_fee: 0 }, manager);
  await s.done(recruiter, 'начинает поиск');
  const [job] = await s.rows('vacancies');
  await s.edit('vacancies', job.id, { vac_fee: null }, manager);
  for (const [i, name] of ['Асем', 'Болат', 'Вера'].entries()) await s.start('apply_new', { hrl_job: [job.id], hrl_name: name, hrl_email: `p${i}@example.com` }, recruiter);
  const talk = async (name: string, hrs_at: string) => {
    await s.done(recruiter, `говорит с человеком: ${name}`, { hrt_said: 'show', hrt_note: 'Хороший' });
    await s.done(manager, `узнаёт у заказчика, встретится ли он с кандидатом: ${name}`, { hrs_said: 'meet', hrs_when: 'Сегодня' });
    await s.done(recruiter, `договаривается о собеседовании: ${name}`, { hrs_deal: 'ok', hrs_at, hrs_place: 'Абая 10' });
  };
  // Записали через час после встречи: спрашивают сразу, а напоминание о прошедшем не уходит.
  await talk('Асем', at(-4));
  await s.tick();
  assert.deepEqual((await s.tasks(recruiter)).filter((x) => x.title.includes('Напоминает о собеседовании')), []);
  await s.done(recruiter, 'узнаёт у обеих сторон, как прошло собеседование: Асем', { hrm_said: 'take', hrm_first: day(0) });
  await s.tick();
  await s.done(recruiter, 'проверяет, вышел ли человек', { hrd_said: 'yes' });
  await s.done(manager, 'вписывает, сколько заказчик платит за человека', { hrd_fee: 60_000_00 });
  assert.deepEqual((await s.rows('payments')).map((r) => r.data.pm_sum), [60_000_00]);
  // Не пришёл: через полгода о нём не напомнят. Оставить просят, но разрешения нет: тоже. Разрешил: в запасе.
  for (const [name, n] of [['Болат', 1], ['Вера', 2]] as const) {
    await talk(name, at(-4));
    await s.tick();
    if (n === 2) await s.edit('candidates', (await s.rows('candidates'))[2].id, { rcp_agree: true }, recruiter);
    await s.done(recruiter, `узнаёт у обеих сторон, как прошло собеседование: ${name}`, { hrm_said: 'self', hrm_why: 'miss', hrm_keep: true });
  }
  assert.deepEqual((await s.rows('candidates')).map((r) => [r.data.cdt_status, !!r.data.rcp_next]), [['take', false], ['no', false], ['keep', true]]);
  assert.deepEqual(await s.broken(), []);
});
