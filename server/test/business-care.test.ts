// Процессы каталога про общие дела, клиентов и запись: настоящие заявки под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, phone, Stand } from './business-kit.ts';

const stands: Stand[] = [];
after(async () => { for (const s of stands) await s.close(); });
const shelf = async (...a: Parameters<typeof Stand.shelf>): Promise<Stand> => { const s = await Stand.shelf(...a); stands.push(s); return s; };
const results = async (s: Stand) => (await s.requests()).map((r) => [r.process, r.status]);

test('проект и встреча: дела уходят людям поручениями, каждое со своим сроком', async () => {
  const s = await shelf(['errand', 'project_start', 'meeting'], ['owner'], { numbers: { project_start: { limit: 100 } } });
  const { owner, author } = s.as;
  const [lead, one] = [await s.t.user({ roles: [], name: 'Ведущий' }), await s.t.user({ roles: [], name: 'Исполнитель' })];
  await s.start('project_start', { prj_name: 'Новый сайт', prj_goal: 'Заявки каждый день', prj_until: day(30), prj_lead: lead.id }, author);
  // Бюджет не назвали: без согласия такой проект не начнётся.
  await s.decide(owner, 'утверждает проект', true);
  assert.equal((await s.rows('projects'))[0].data.ap_status, 'plan');
  await s.done(lead, 'раздаёт первые дела', { prt_task: 'Тексты', prt_who: one.id, prt_day: day(3), prt_more: true });
  // Форма открылась снова пустой: прежнее дело второй раз не уйдёт.
  const again = await s.task(lead, 'раздаёт первые дела');
  assert.notEqual((await lead.post(`/tasks/${again.id}/complete`, { data: { prt_who: one.id, prt_day: day(3), prt_more: false } })).status, 200);
  await s.done(lead, 'раздаёт первые дела', { prt_task: 'Фото', prt_who: one.id, prt_day: day(5), prt_more: false });
  assert.deepEqual((await s.tasks(one)).map((t) => /Новый сайт: (\S+?)[».]*$/.exec(t.title)?.[1] ?? t.title).sort(), ['Тексты', 'Фото']);
  const [p] = await s.rows('projects');
  assert.deepEqual([p.data.ap_status, p.data.ap_manager], ['work', lead.id]);
  await s.start('project_start', { prj_name: 'Мелочь', prj_goal: 'Быстро', prj_until: day(3), prj_lead: lead.id, prj_budget: 99_00 }, author);
  assert.deepEqual(await s.tasks(owner), []);

  await s.start('meeting', { mee_what: 'План на март', mee_day: day(0), mee_said: 'Открываем второй зал', mee_tasks: true }, author);
  await s.done(author, 'записывает поручение', { met_task: 'Найти мебель', met_who: one.id, met_day: day(7), met_more: false });
  await s.done(one, 'выполняет поручение: Найти мебель', { er_result: 'Нашёл' });
  await s.decide(author, 'принимает результат', true);
  await s.start('meeting', { mee_what: 'Просто поговорили', mee_day: day(0), mee_said: 'Ничего не меняем' }, author);
  assert.deepEqual((await s.rows('meeting_notes')).map((r) => r.data.mno_topic), ['План на март', 'Просто поговорили']);
  assert.deepEqual(await s.broken(), []);
});

test('публикация: проверили, дождались дня, вышла; неделя команды: каждый ответил, на помеху отозвались', async () => {
  const s = await shelf(['publication', 'week_answer', 'week_report'], ['owner'], { numbers: { week_report: { day: 4, time: '16:30' } } });
  const { owner, author } = s.as;
  const writer = await s.t.user({ roles: [], name: 'Автор' });
  await s.start('publication', { pbl_what: 'Весеннее меню', pbl_where: 'social', pbl_day: day(4), pbl_who: writer.id }, author);
  await s.done(writer, 'готовит публикацию', { pbl_text: 'Черновик' });
  await s.decide(owner, 'проверяет публикацию', false, 'Нет цен');
  await s.done(writer, 'готовит публикацию', { pbl_text: 'С ценами' });
  await s.decide(owner, 'проверяет публикацию', true);
  assert.deepEqual([(await s.rows('posts'))[0].data.pst_status, await s.tasks(writer)], ['ready', []]);
  await s.skip();
  await s.done(writer, 'публикует сегодня', { pbl_link: 'https://example.com/1' });
  const [post] = await s.rows('posts');
  assert.deepEqual([post.data.pst_status, post.data.pst_text, post.data.pst_link], ['out', 'С ценами', 'https://example.com/1']);

  const [{ def }] = await s.t.sql`select v.def from process_versions v join config_keys k on k.object_id = v.process_id::text where k.key = 'week_report'`;
  assert.deepEqual([def.start.days, def.start.time], [[4], '16:30']);
  await s.add('staff', { st_name: 'Автор', st_user: writer.id, st_status: 'works' });
  await s.add('staff', { st_name: 'Без входа', st_status: 'works' });
  const gone = await s.t.user({ roles: [], name: 'Ушёл' });
  await s.add('staff', { st_name: 'Ушёл', st_user: gone.id, st_status: 'dismissed' });
  await s.clock();
  await s.done(writer, 'рассказывает о своей неделе', { wka_did: 'Меню', wka_next: 'Афиша', wka_stuck: 'Нет фотографа' });
  await s.done(owner, 'решает, чем помочь', { wka_said: 'Нашли на среду' });
  assert.ok((await s.notices(writer)).some((x) => x.includes('Нашли на среду')));
  assert.deepEqual((await s.rows('week_reports')).map((r) => [r.data.wrp_name, r.data.wrp_stuck, r.data.wrp_help]), [['Автор', 'Нет фотографа', 'Нашли на среду']]);
  assert.deepEqual([await s.tasks(gone), await s.broken()], [[], []]);
});

test('новый клиент: познакомились, спросили через неделю, недовольного удержали', async () => {
  const s = await shelf(['client_start', 'birthday_client'], ['owner', 'manager'], { numbers: { client_start: { days: 7 } }, bases: ['clients'] });
  const { owner, manager, author } = s.as;
  const guide = await s.t.user({ roles: [], name: 'Лена' });
  const client = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001', cl_agree: true, cl_born: `1990${day(0).slice(4)}` });
  const start = () => s.start('client_start', { cls_client: [client], cls_what: 'Кухня', cls_who: guide.id, cls_ask: 'Размеры' }, author);
  await start();
  await s.done(guide, 'звонит и знакомится');
  await s.done(guide, 'договаривается о начале', { cls_deal: 'Замер в среду' });
  assert.equal((await s.rows('clients'))[0].data.clw_deal, 'Замер в среду');
  assert.deepEqual(await s.tasks(guide), []);
  await s.skip();
  await s.done(guide, 'всё ли в порядке', { cls_mood: 'risk', cls_note: 'Долго ждёт' });
  await s.done(owner, 'как удержать клиента: Анна. Долго ждёт', { cls_done: 'Сдвинули замер' });
  const line = phone();
  await start();
  await s.done(guide, 'договаривается о начале', { cls_deal: 'Ждём' });
  // Поздравление: сообщением, а кто не разрешал писать, того не трогают.
  await s.add('clients', { cl_name: 'Борис', cl_phone: '+77010000002', cl_born: `1990${day(0).slice(4)}` });
  await s.tick();
  line.off();
  assert.deepEqual(line.sent.map((x) => x.text.slice(0, 40)), ['Здравствуйте! Спасибо, что выбрали нас. ', 'Анна, с днём рождения! Здоровья, радости']);
  assert.ok(line.sent[0].text.includes('Лена'));
  assert.deepEqual([await s.tasks(manager), await s.broken()], [[], []]);
});

test('возврат: деньги с согласия, замена без денег, отказ объясняют; счёт клиенту доходит до «Оплат»', async () => {
  const s = await shelf(['refund', 'payment_bill', 'payment_in'], ['owner', 'accountant', 'manager'], { numbers: { refund: { limit: 50 } }, bases: ['clients'] });
  const { owner, accountant, manager, author } = s.as;
  const client = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' });
  const back = (more: object) => s.start('refund', { rfd_client: [client], rfd_what: 'Куртка', rfd_why: 'bad', rfd_want: 'money', ...more }, author);
  await back({ rfd_sum: 49_00 });
  await s.done(accountant, 'возвращает');
  await s.done(author, 'сообщает клиенту, что деньги вернули');
  await back({ rfd_sum: 50_00 });
  await s.decide(owner, 'решает о возврате', false, 'Прошёл год');
  await s.done(author, 'объясняет клиенту, почему отказали');
  // Замену согласуют всегда: суммы в ней нет, а стоит она тоже денег.
  await back({ rfd_want: 'swap' });
  await s.decide(owner, 'решает о возврате', true);
  await s.done(author, 'заменяет или переделывает', { rfd_done: 'Дали новую' });
  assert.deepEqual((await s.rows('returns')).map((r) => r.data.rfn_status), ['done', 'no', 'done']);
  assert.deepEqual(await s.money(), [['expense', 49_00]]);
  assert.deepEqual((await results(s)).map((x) => x[1]), ['done', 'failed', 'done']);

  await s.start('payment_bill', { pb_client: [client], pb_what: 'Пошив', pb_sum: 300_00, pb_until: day(5) }, author);
  await s.done(manager, 'отправляет счёт');
  const [bill] = await s.rows('payments');
  assert.deepEqual([bill.data.pm_status, bill.data.pm_until, bill.data.pm_client], ['wait', day(5), [client]]);
  const line = phone();
  await s.start('payment_bill', { pb_client: [client], pb_what: 'Доставка', pb_sum: 10_00, pb_until: day(5) }, author);
  line.off();
  assert.match(line.sent[0].text, /Счёт на .*10.*Доставка/);
  await s.edit('payments', bill.id, { pm_status: 'paid' });
  assert.deepEqual([(await s.money()).at(-1), await s.broken()], [['income', 300_00], []]);
});

test('анкета: ответы у того же клиента, о здоровье знают без имён, лишним оно не видно', async () => {
  const s = await shelf(['intake'], ['master'], { bases: ['intake_forms'] });
  const { master, author } = s.as;
  const send = async (more = {}) => { const r = await s.link('intake', { int_name: 'Анна', int_phone: '+77010000001', int_want: 'Болит спина', int_rule: true, ...more }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
  await send({ int_health: 'Аллергия на йод' });
  // Мама записала ребёнка со своего телефона: это другой клиент.
  await send({ int_name: 'Мира' });
  await send({ int_want: 'Снова спина' });
  assert.equal((await s.link('intake', { int_name: 'Анна', int_phone: '+77010000001', int_want: 'x', int_rule: false })).status === 200, false);
  const [a, b, c] = await s.rows('intake_forms');
  assert.deepEqual([(await s.rows('clients')).map((r) => r.data.cl_name), a.data.itk_client, b.data.itk_client?.[0] === a.data.itk_client[0]], [['Анна', 'Мира'], c.data.itk_client, false]);
  const told = await s.notices(master);
  assert.deepEqual(told.filter((x) => x.includes('важное о здоровье')).length, 1);
  assert.ok(told.every((x) => !x.includes('Анна') && !x.includes('йод')));
  assert.ok((await s.rows('intake_forms', author)).every((r) => !('itk_health' in r.data) && !('itk_want' in r.data)), 'без права на личные данные ответов не видно');
  assert.deepEqual(await s.broken(), []);
});

test('мероприятие: мест не раздали больше, чем есть, второй раз не записали, напомнили каждому', async () => {
  const s = await shelf(['event_join', 'event_remind'], ['manager']);
  const { manager } = s.as;
  const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const event = await s.add('happenings', { hpn_name: 'Мастер-класс', hpn_at: at(60), hpn_where: 'Большой зал', hpn_left: 2, hpn_open: true });
  const other = await s.add('happenings', { hpn_name: 'Закрытая встреча', hpn_at: at(60), hpn_left: 5 });
  const join = (name: string, tel: string, to = event) => s.link('event_join', { evj_event: [to], evj_name: name, evj_phone: tel });
  assert.equal((await join('Анна', '+77010000001')).status, 200);
  assert.equal((await join('Анна', '+77010000001')).status, 200);
  assert.equal((await join('Борис', '+77010000002')).status, 200);
  assert.equal((await join('Вера', '+77010000003')).status, 200);
  assert.notEqual((await join('Глеб', '+77010000004', other)).status, 200, 'закрытого в списке нет');
  assert.deepEqual((await s.rows('event_guests')).map((r) => [r.data.egu_name, r.data.egu_status]), [['Анна', 'yes'], ['Борис', 'yes'], ['Вера', 'wait']]);
  assert.equal((await s.rows('happenings'))[0].data.hpn_left, 0);
  assert.equal((await s.notices(manager)).filter((x) => x.startsWith('Мест не хватило')).length, 1);
  assert.deepEqual((await s.requests()).map((r) => r.result), ['Вы записаны. Ждём вас', 'Вы уже записаны, ждём вас', 'Вы записаны. Ждём вас', 'Мест уже нет. Мы записали вас в лист ожидания и позвоним, если место освободится']);
  await s.tick();
  assert.equal((await s.requests()).length, 4, 'напоминать ещё рано');
  await s.move('happenings', event, 'hpn_at', 20);
  await s.tick();
  // Писать некуда: звонит менеджер, и видно, сколько звонков.
  await s.done(manager, 'до которых не дошло напоминание: 2');
  assert.deepEqual((await s.rows('event_guests')).map((r) => r.data.egu_ring ?? null), [true, true, null]);

  const talk = await s.add('happenings', { hpn_name: 'Вебинар', hpn_at: at(20), hpn_left: 5, hpn_open: true, hpn_where: 'Ссылка' });
  await s.rest();
  const line = phone();
  await join('Дина', '+77010000005', talk);
  await s.move('happenings', talk, 'hpn_at', 19);
  await s.tick();
  line.off();
  assert.deepEqual(line.sent.map((x) => [x.to, x.text.includes('Дина') && x.text.includes('Вебинар')]), [['77010000005', true]]);
  assert.deepEqual([await s.tasks(manager), await s.broken()], [[], []]);
});

test('освободилось время: предлагают тем, кто ждёт, а без них никого не тревожат', async () => {
  const s = await shelf(['waitlist', 'visit_cancel'], ['desk']);
  const { desk } = s.as;
  const hours = (n: number) => { const d = new Date(Date.now() + n * 3_600_000); d.setUTCMinutes(0, 0, 0); return d.toISOString(); };
  const visit = async (name: string, at: string) => { const id = await s.add('visits', { vi_name: name }); await s.move('visits', id, 'vi_at', at); return id; };
  const [first, second, past] = [await visit('Анна', hours(48)), await visit('Борис', hours(50)), await visit('Вера', hours(-48))];
  await s.edit('visits', first, { vi_status: 'cancel' });
  assert.deepEqual(await s.tasks(desk), []);
  // В лист ожидания пишет ресепшен сам: право дал каталог.
  const waiting = await s.add('waiting_list', { wtl_name: 'Дина', wtl_want: 'Стрижка, вечером' }, desk);
  await s.edit('visits', past, { vi_status: 'cancel' });
  assert.deepEqual(await s.tasks(desk), [], 'прошедшее время предлагать поздно');
  await s.edit('visits', second, { vi_status: 'cancel' });
  await s.done(desk, 'Ждут: 1', { wtf_said: 'yes', wtf_who: [waiting] });
  assert.equal((await s.rows('waiting_list'))[0].data.wtl_status, 'done');
  assert.deepEqual(await s.broken(), []);
});
