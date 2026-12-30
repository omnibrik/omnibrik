// Люди: приём, отпуск, увольнение и всё, что держится на человеке: диалоги, смены, роли, решения руководителя.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { newSlot } from '@crm/shared/slots';
import { channelsIdle, receive, registerChannel, type Incoming } from '../src/core/channels.ts';
import { emit } from '../src/core/events.ts';
import { approvedHours } from '../src/modules/cabinet/sheet.ts';
import { closeOutside } from '../src/modules/cabinet/time.ts';
import { dialogTick } from '../src/modules/talk/events.ts';
import type { Client } from './helpers.ts';
import { body, dateIn, ok, put, workdays } from './shifts-kit.ts';
import { publishDef, testApp, type TestApp } from './talk-kit.ts';

let t: TestApp;
let sales: string;
/** Сегодня по часам компании этого теста: по часам другого пояса ночью уже завтра. */
const today = () => dateIn('Europe/London');
const grant = (roleId: string, object: string, objectId: string, rights: unknown) =>
  t.sql`insert into grants (role_id, object, object_id, rights) values (${roleId}, ${object}, ${objectId}, ${t.sql.json(rights as never)}) on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
const role = async (name: string, ...grants: [object: string, id: string, rights: unknown][]) => {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (key, name) values (${name}, ${name}) returning id`;
  for (const g of grants) await grant(r.id, ...g);
  return r.id;
};
let seen = new Map<string, number>();
/** Новые уведомления с прошлого вопроса: текст и ссылка. */
const told = async (u: Client): Promise<string[]> => {
  const all = (await t.sql<{ text: string; link: string | null }[]>`select text, link from notifications where user_id = ${u.id} order by created_at, id`).map((n) => `${n.text} → ${n.link}`);
  const from = seen.get(u.id) ?? 0;
  seen = new Map(seen).set(u.id, all.length);
  return all.slice(from);
};
let n = 0;
const write = (m: Partial<Incoming> = {}) => t.sql.begin((tx) => receive(tx, { channel: 'chat', externalId: `m${++n}`, address: `chat-${n}`, name: 'Клиент', text: 'Здравствуйте', ...m })) as unknown as ReturnType<typeof receive>;
const settle = async () => { for (let i = 0; i < 3; i++) { await t.settle(); await channelsIdle(); } };
const away = (u: Client, from: string | null, until: string | null) => t.sql`update users set away_from = ${from}, away_until = ${until} where id = ${u.id}`;
const holder = async (id: string) => (await t.sql<{ name: string | null }[]>`select u.name from dialogs d left join users u on u.id = d.assignee_id where d.id = ${id}`)[0].name;

before(async () => {
  t = await testApp();
  await workdays(t, 'Europe/London');
  registerChannel({ id: 'chat', name: 'Чат', icon: 'message-circle', address: 'id', limits: { text: 1000, files: 3, fileSize: 1e7 }, send: async () => ({ externalId: `x${++n}` }) });
  sales = await t.id('roles', 'sales');
});
after(() => t.close());

test('клиент написал, а «Входящие» никому не открыты: узнаёт администратор', async () => {
  const d = await write({ name: 'Первый клиент' });
  await settle();
  assert.deepEqual(await told(t.admin), [`Написал клиент: Первый клиент → /inbox/${d.dialogId}`]);
});

test('уволенный с открытыми диалогами: их видят коллеги, о ждущем клиенте узнают, у заместителя они сразу его', async () => {
  await grant(sales, 'inbox', '*', { scope: 'own' });
  const ann = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Анна' });
  const bob = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Борис' });
  const eva = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Ева' });
  const d = await write({ name: 'Пётр' });
  const quiet = await write({ name: 'Молчун' });
  for (const x of [d, quiet]) ok(await ann.post(`/inbox/${x.dialogId}/take`));
  await t.sql`update dialogs set waiting_since = null where id = ${quiet.dialogId}`;
  await settle();
  await told(bob);
  assert.deepEqual(ok(await bob.get('/inbox?search=Пётр')).items, [], 'пока диалог ведёт Анна, он ему закрыт');
  const work = ok(await t.admin.get(`/users/${ann.id}/work`));
  assert.equal(work.dialogs, 2, 'об этом предупреждают до увольнения');
  ok(await t.admin.post(`/users/${ann.id}/dismiss`));
  await settle();
  assert.equal(await holder(d.dialogId), null);
  assert.equal(ok(await bob.get('/inbox?search=Пётр')).items.length, 1);
  assert.equal(ok(await bob.get('/inbox?search=Молчун')).items.length, 1);
  assert.deepEqual(await told(bob), [`Клиент ждёт ответа, а диалог никто не ведёт: Пётр → /inbox/${d.dialogId}`], 'о том, кто не ждёт, не пишем');

  ok(await bob.post(`/inbox/${d.dialogId}/take`));
  ok(await t.admin.put(`/users/${bob.id}/away`, { from: null, until: null, substituteId: eva.id }));
  await told(eva);
  ok(await t.admin.post(`/users/${bob.id}/block`));
  await settle();
  assert.equal(await holder(d.dialogId), 'Ева');
  assert.deepEqual(await told(eva), [`Диалог с клиентом теперь ведёте вы: Пётр → /inbox/${d.dialogId}`]);
  ok(await t.admin.post(`/users/${eva.id}/dismiss`));
});

test('ушёл в отпуск, а клиент ждёт: диалог в ту же минуту получает заместитель, остальные остаются у хозяина', async () => {
  const kim = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Ким' });
  const lev = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Лев' });
  const [waits, calm] = [await write({ name: 'Срочный' }), await write({ name: 'Спокойный' })];
  for (const x of [waits, calm]) ok(await kim.post(`/inbox/${x.dialogId}/take`));
  await t.sql`update dialogs set waiting_since = null where id = ${calm.dialogId}`;
  await settle();
  await told(lev);
  ok(await t.admin.put(`/users/${kim.id}/away`, { from: today(), until: addDays(today(), 5), substituteId: lev.id }));
  await told(lev);
  // Проверка идёт раз в минуту на подключение, поэтому каждый раз даём ей как будто новое.
  await dialogTick(new Proxy(t.sql, {}));
  assert.deepEqual([await holder(waits.dialogId), await holder(calm.dialogId)], ['Лев', 'Ким']);
  assert.deepEqual(await told(lev), [`Диалог с клиентом теперь ведёте вы: Срочный → /inbox/${waits.dialogId}`]);
  await dialogTick(new Proxy(t.sql, {}));
  assert.deepEqual(await told(lev), [], 'второй раз не пишем');
});

test('диалог передали команде: клиент ждёт, и команда об этом узнаёт, а чужая нет', async () => {
  const [mia, tom] = [await t.user({ roles: ['sales'], team: 'Команда 2', name: 'Мия' }), await t.user({ roles: ['sales'], team: 'Команда 3', name: 'Том' })];
  const d = await write({ name: 'Ольга' });
  await settle();
  for (const x of [mia, tom]) await told(x);
  ok(await t.admin.post(`/inbox/${d.dialogId}/pass`, { teamId: await t.id('teams', 'Команда 2') }));
  await settle();
  assert.match((await told(mia))[0], /передаёт команде «Команда 2» диалог: Ольга → \/inbox\//);
  assert.deepEqual(await told(tom), []);
});

test('ответ не дошёл, а его автор уже ушёл: узнаёт тот, кто ведёт диалог', async () => {
  const [pat, ron] = [await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Пат' }), await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Рон' })];
  const d = await write({ name: 'Виктор' });
  ok(await pat.post(`/inbox/${d.dialogId}/messages`, { text: 'Ответ' }));
  await settle();
  ok(await t.admin.post(`/inbox/${d.dialogId}/pass`, { userId: ron.id }));
  ok(await t.admin.post(`/users/${pat.id}/dismiss`));
  await told(ron);
  const [m] = await t.sql<{ id: string }[]>`update client_messages set status = 'failed', error = 'Нет связи' where dialog_id = ${d.dialogId} and not incoming returning id`;
  await t.sql.begin((tx) => emit(tx, 'client_failed', { messageId: m.id }));
  await settle();
  assert.deepEqual(await told(ron), [`Сообщение клиенту не дошло: Виктор. Нет связи → /inbox/${d.dialogId}`]);
});

test('уволенный с будущими сменами: ведущий график узнаёт, сколько их и с какого дня', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 4', name: 'Лида' });
  ok(await t.admin.patch(`/teams/${await t.id('teams', 'Команда 4')}`, { leadId: lead.id }));
  assert.deepEqual(await told(lead), ['Вы теперь руководите командой «Команда 4»: её заявки и решения приходят вам → null']);
  const ira = await t.user({ roles: ['junior'], team: 'Команда 4', name: 'Ира' });
  const [a, b] = [addDays(today(), 3), addDays(today(), 4)];
  await put(t.admin, body(ira.id, a, '09:00', '18:00'), body(ira.id, b, '09:00', '18:00'));
  await settle();
  await told(lead);
  assert.equal(ok(await t.admin.get(`/users/${ira.id}/work`)).shifts, 2);
  ok(await t.admin.post(`/users/${ira.id}/dismiss`));
  await settle();
  const [one, ...rest] = await told(lead);
  assert.match(one, /^Ира: вход закрыт, а в графике остались смены: 2\. Ближайшая .+\. Поставьте на них других → \/shifts\?day=\d{4}/);
  assert.ok(one.endsWith(a));
  assert.deepEqual(rest, []);
});

test('уволили посреди смены: смена закрыта, часы ждут одобрения и видны бухгалтеру', async () => {
  ok(await t.admin.put('/settings/time', { activity: false, shifts: true, off: [], maxShift: 14 }));
  const gus = await t.user({ roles: ['junior'], team: 'Команда 4', name: 'Гус' });
  ok(await gus.post('/time/shift', { act: 'start' }));
  // День смены берётся тот, в котором она началась по часам компании.
  await t.sql`update work_shifts set started_at = now() - interval '2 hours 20 seconds' where user_id = ${gus.id}`;
  ok(await t.admin.post(`/users/${gus.id}/dismiss`));
  const [s] = await t.sql`select ended_at is not null as ended, forgotten, round(extract(epoch from ended_at - started_at) / 60)::int as minutes, day from work_shifts where user_id = ${gus.id}`;
  assert.deepEqual([s.ended, s.forgotten, s.minutes], [true, true, 120]);
  assert.equal((await approvedHours(t.sql, gus.id, s.day, s.day)).waiting, 2);
});

test('вход роли закрылся по часам посреди смены: кнопку уже не нажать, и смену заканчивает система этой минутой', async () => {
  const [{ id: junior }] = await t.sql<{ id: string }[]>`select id from roles where key = 'junior'`;
  const uma = await t.user({ roles: ['junior'], team: 'Команда 4', name: 'Ума' });
  ok(await uma.post('/time/shift', { act: 'start' }));
  // Час, который кончился пять минут назад по часам компании.
  const clock = (ms: number) => new Date(Date.now() + ms).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' });
  await t.sql`update work_shifts set started_at = now() - interval '65 minutes' where user_id = ${uma.id}`;
  assert.equal(await closeOutside(t.sql), 0, 'правила часов нет, и ничего не закрывается');
  const signin = ok(await t.admin.get('/settings/signin')).settings;
  ok(await t.admin.put('/settings/signin', { ...signin, rules: { [junior]: { second: false, since: null, ips: [], hours: { days: [1, 2, 3, 4, 5, 6, 7], from: clock(-120 * 60_000), to: clock(-5 * 60_000) } } } }));
  assert.equal((await uma.post('/time/shift', { act: 'end' })).status, 403);
  await told(uma);
  await closeOutside(t.sql);
  const [s] = await t.sql`select forgotten, round(extract(epoch from now() - ended_at) / 60)::int as ago, extract(epoch from ended_at - started_at) / 60 > 55 as long from work_shifts where user_id = ${uma.id}`;
  assert.ok(s.ago >= 4 && s.ago <= 6, `закончилась ${s.ago} минут назад`);
  assert.deepEqual([s.forgotten, s.long], [true, true]);
  assert.match((await told(uma))[0], /^Вход для вашей роли закрылся по часам, и система закончила вашу смену/);
  await t.sql`delete from settings where key = 'signin'`;
});

test('все руководители в отпуске: просьбу об исправлении часов видят и администраторы', async () => {
  const [lead, max] = [await t.user({ roles: ['lead'], team: 'Команда 5', name: 'Глеб' }), await t.user({ roles: ['junior'], team: 'Команда 5', name: 'Макс' })];
  ok(await t.admin.patch(`/teams/${await t.id('teams', 'Команда 5')}`, { leadId: lead.id }));
  await away(lead, addDays(today(), -1), addDays(today(), 20));
  for (const x of [lead, t.admin]) await told(x);
  ok(await max.post('/time/fixes', { day: addDays(today(), -1), from: '09:00', to: '12:00', reason: 'Забыл нажать' }));
  assert.equal((await told(lead)).length, 1);
  assert.match((await told(t.admin))[0], /^Макс просит исправить время .* → \/me\/team$/);
  await away(lead, null, null);
  ok(await max.post('/time/fixes', { day: addDays(today(), -2), from: '09:00', to: '12:00', reason: 'Забыл нажать' }));
  assert.equal((await told(lead)).length, 1);
  assert.deepEqual(await told(t.admin), [], 'руководитель на месте: администратора не тревожим');
});

test('две просьбы на соседние дни пересекаются: вторую не одобрить, одни часы не оплатят дважды', async () => {
  const [lead, zoe] = [await t.user({ roles: ['lead'], team: 'Команда 7', name: 'Захар' }), await t.user({ roles: ['junior'], team: 'Команда 7', name: 'Зоя' })];
  ok(await t.admin.patch(`/teams/${await t.id('teams', 'Команда 7')}`, { leadId: lead.id }));
  const night = ok(await zoe.post('/time/fixes', { day: addDays(today(), -3), from: '20:00', to: '04:00', reason: 'Ночная' }));
  const morning = ok(await zoe.post('/time/fixes', { day: addDays(today(), -2), from: '02:00', to: '10:00', reason: 'Утренняя' }));
  ok(await lead.post(`/time/fixes/${night.id}/approve`));
  const no = await lead.post(`/time/fixes/${morning.id}/approve`);
  assert.deepEqual([no.status, no.body.error.message], [400, 'Это время пересекается с другой сменой']);
  assert.deepEqual((await t.sql`select minutes from work_approvals where user_id = ${zoe.id}`).map((x) => x.minutes), [480]);
  ok(await lead.post(`/time/fixes/${morning.id}/decline`, { answer: 'Проверьте время' }));
});

test('своя заявка: обычно руководитель подтверждает её сам, по решению компании только другой человек', async () => {
  const boss = await t.user({ roles: ['lead'], team: 'Команда 8', name: 'Игорь' });
  ok(await t.admin.patch(`/teams/${await t.id('teams', 'Команда 8')}`, { leadId: boss.id }));
  const step = (id: string, who: object) => ({ id, kind: 'approval', who, action: 'подтверждает', mode: 'one', reject: null, form: [], due: null, late: 'remind', watchers: [] }) as never;
  const [byLead, byRole] = [await publishDef(t, [step('ok', { kind: 'lead' })]), await publishDef(t, [step('ok', { kind: 'role', roleId: await t.id('roles', 'findir'), team: 'any' })])];
  const [fin, fin2] = [await t.user({ roles: ['findir', 'lead'], name: 'Фин Один' }), await t.user({ roles: ['findir'], name: 'Фин Два' })];
  const begin = async (u: Client, process: string) => {
    const { requestId } = ok(await u.post(`/processes/${process}/start`, { data: {} }));
    await settle();
    const [k] = await t.sql<{ id: string; assignee_id: string | null }[]>`select id, assignee_id from tasks where request_id = ${requestId} and status = 'open'`;
    return { ...k, requestId };
  };
  const usual = await begin(boss, byLead);
  assert.equal(usual.assignee_id, boss.id);
  ok(await boss.post(`/tasks/${usual.id}/decide`, { ok: true }));

  ok(await t.admin.put('/choices/ownApprove', { value: false }));
  const next = await begin(boss, byLead);
  assert.equal(next.assignee_id, t.admin.id, 'над ним никого, решает администратор');
  const { assignee_id } = await begin(fin, byRole);
  assert.equal(assignee_id, fin2.id, 'из двух с этой ролью остаётся тот, кто заявку не создавал');
  // Задачу передали автору: подтвердить он её всё равно не может.
  ok(await t.admin.post(`/tasks/${next.id}/reassign`, { userId: boss.id }));
  const no = await boss.post(`/tasks/${next.id}/decide`, { ok: true });
  assert.deepEqual([no.status, no.body.error.message], [403, 'Эту заявку создали вы, поэтому подтверждает её другой человек. Передайте задачу ему']);
  // Второй сотрудник с этой ролью уволен: заявка не достаётся её автору.
  const own = await begin(fin, byRole);
  ok(await t.admin.post(`/users/${fin2.id}/dismiss`));
  await settle();
  const [k] = await t.sql<{ assignee_id: string | null }[]>`select assignee_id from tasks where id = ${own.id}`;
  assert.notEqual(k.assignee_id, fin.id);
  await t.sql`delete from settings where key = 'choices'`;
});

test('отпуск передумали или сменили заместителя: прежний об этом знает, одно и то же дважды не приходит', async () => {
  const [gala, dima, eva] = [await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Галя' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Дима' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Ева Б.' })];
  const plan = (substituteId: string | null, from: string | null = today()) => t.admin.put(`/users/${gala.id}/away`, { from, until: from && addDays(today(), 5), substituteId });
  ok(await plan(dima.id));
  assert.equal((await told(dima)).length, 1);
  assert.equal((await told(gala)).length, 1);
  ok(await plan(dima.id));
  assert.deepEqual([await told(dima), await told(gala)], [[], []], 'сохранили то же самое');
  ok(await plan(eva.id));
  assert.deepEqual(await told(dima), ['Галя на время отпуска выбирает другого заместителя. Новые задачи к вам не перейдут, а начатые остаются у вас → null']);
  assert.match((await told(eva))[0], /^Галя в отпуске/);
  assert.deepEqual(await told(gala), ['На время отпуска вас заменяет Ева Б. → /me/away']);
  ok(await t.admin.post(`/users/${eva.id}/block`));
  assert.deepEqual(await told(gala), ['Ева Б. не сможет заменить вас в отпуске. Выберите другого заместителя → /me/away']);
  ok(await t.admin.post(`/users/${eva.id}/return`));
  ok(await plan(eva.id, null));
  assert.deepEqual(await told(eva), ['Отпуск отменён: Галя. Новые задачи к вам не перейдут, а начатые остаются у вас → null']);
  assert.deepEqual(await told(gala), ['Ваш отпуск отменён → /me/away']);
});

test('руководителя перевели в другую команду: прежняя не остаётся без руководителя молча', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 6', name: 'Нора' });
  ok(await t.admin.patch(`/teams/${await t.id('teams', 'Команда 6')}`, { leadId: lead.id }));
  await told(t.admin);
  ok(await t.admin.patch(`/users/${lead.id}`, { teamId: await t.id('teams', 'Команда 1') }));
  assert.deepEqual(await told(t.admin), ['Команда «Команда 6» осталась без руководителя. Назначьте нового → /people/teams']);
});

test('роль с деньгами всех компаний не выдаст тот, кому открыта одна', async () => {
  const [{ id: main }] = await t.sql<{ id: string }[]>`select id from companies limit 1`;
  const staff = await role('Кадры одной компании', ['cap', 'users', true], ['cap', 'finance_view', true], ['companies', '*', { only: [main] }]);
  const wide = await role('Деньги всех', ['cap', 'finance_view', true]);
  const same = await role('Деньги одной', ['cap', 'finance_view', true], ['companies', '*', { only: [main] }]);
  void staff;
  const u = await t.user({ roles: ['Кадры одной компании'], name: 'Кадровик' });
  const { roles } = ok(await u.get('/users'));
  assert.match(roles[wide], /шире ваших прав/);
  assert.equal(roles[same], null);
  assert.equal((await u.post('/users', { name: 'Иван Тест', roleIds: [wide] })).status, 403);
  ok(await u.post('/users', { name: 'Иван Тест', roleIds: [same] }));
});

test('удалить роль нельзя, пока она где-то открывает доступ; старое объявление после удаления можно исправить', async () => {
  const [old, junior] = [await role('Старая'), await t.id('roles', 'junior')];
  const section = ok(await t.admin.post('/knowledge/sections', { name: 'Для старых', readers: { roles: [old] }, writers: {} }));
  const news = ok(await t.admin.post('/news', { title: 'Давно вышло', text: 'Текст', audience: { roles: [old, junior] }, when: 'now' }));
  const [need] = await t.sql<{ id: string }[]>`insert into shift_needs (name, role_id, days, from_at, to_at, people) values ('Касса', ${old}, '{1,2}', '09:00', '18:00', 1) returning id`;
  assert.deepEqual(ok(await t.admin.get(`/roles/${old}`)).places, ['сколько людей нужно на смене «Касса»', 'раздел базы знаний «Для старых»']);
  const no = await t.admin.post(`/roles/${old}/delete`, {});
  assert.equal(no.status, 409);
  assert.match(no.body.error.message, /раздел базы знаний «Для старых»/);
  ok(await t.admin.patch(`/knowledge/sections/${section.id}`, { readers: { roles: [junior] } }));
  await t.sql`delete from shift_needs where id = ${need.id}`;
  ok(await t.admin.post(`/roles/${old}/delete`, {}));
  const { audience, rev } = ok(await t.admin.get(`/news/${news.id}`));
  assert.deepEqual(audience.roles, [junior]);
  ok(await t.admin.patch(`/news/${news.id}`, { title: 'Давно вышло', text: 'Исправили опечатку', audience, rev, when: 'now' }));
});

test('замена главной для удалённой роли не мешает сохранить меню', async () => {
  const old = await role('Гость меню');
  const [{ id: sectionId }] = await t.sql<{ id: string }[]>`select id from sections where archived_at is null limit 1`;
  const { config } = ok(await t.admin.get('/menu'));
  ok(await t.admin.put('/menu', { items: config.items, homes: [{ roleId: old, sectionId }] }));
  ok(await t.admin.post(`/roles/${old}/delete`, {}));
  const next = ok(await t.admin.get('/menu')).config;
  assert.deepEqual(next.homes, []);
  ok(await t.admin.put('/menu', { items: next.items, homes: next.homes }));
});

test('уволенный вернулся: отпуск, указанный до увольнения, его больше не касается, а после блокировки остаётся', async () => {
  const day = today();
  const [rita, tim] = [await t.user({ roles: ['junior'], team: 'Команда 7', name: 'Рита' }), await t.user({ roles: ['junior'], team: 'Команда 7', name: 'Тим' })];
  ok(await t.admin.put(`/users/${rita.id}/away`, { from: day, until: addDays(day, 40), substituteId: tim.id }));
  const until = async () => (await t.sql<{ until: string | null }[]>`select away_until as until from users where id = ${rita.id}`)[0].until;
  ok(await t.admin.post(`/users/${rita.id}/block`));
  ok(await t.admin.post(`/users/${rita.id}/return`));
  assert.equal(await until(), addDays(day, 40));
  ok(await t.admin.post(`/users/${rita.id}/dismiss`));
  ok(await t.admin.post(`/users/${rita.id}/return`));
  assert.equal(await until(), null);
});

test('удалённая роль не остаётся в настройках: они сохраняются дальше, а получателей и мастеров сначала выбирают заново', async () => {
  const old = await role('Уходящая');
  const server = async (roles: string[]) => { const { rules } = ok(await t.admin.get('/settings/server')); return t.admin.put('/settings/server', { ...rules, warn: { ...rules.warn, roles } }); };
  const hours = { activity: true, shifts: true, maxShift: 14 };
  ok(await t.admin.put('/settings/time', { ...hours, off: [old] }));
  ok(await t.admin.put('/learning/settings', { off: [old] }));
  const { settings } = ok(await t.admin.get('/settings/cabinet'));
  ok(await t.admin.put('/settings/cabinet', { ...settings, roles: { [old]: { blocks: { learning: 'hidden' }, fields: {} } } }));
  ok(await server([old]));
  const base = ok(await t.admin.post('/bases', { name: 'Приём' })).id;
  const by = ok(await t.admin.post(`/bases/${base}/fields`, { name: 'Мастер', type: 'user' })).id;
  const slot = { ...newSlot(), by, roles: [old] };
  const at = ok(await t.admin.post(`/bases/${base}/fields`, { name: 'Время', type: 'datetime', slot })).id;
  await t.sql`insert into deductions (name, percent, scope, role_id) values ('Форма', 5, 'role', ${old})`;
  assert.deepEqual(ok(await t.admin.get(`/roles/${old}`)).places, ['удержание «Форма»', 'кому сообщать о неполадках сервера', 'к кому записывают в поле «Время»']);
  assert.equal((await t.admin.post(`/roles/${old}/delete`, {})).status, 409);

  ok(await server([]));
  ok(await t.admin.patch(`/fields/${at}`, { slot: { ...slot, roles: [] } }));
  await t.sql`delete from deductions`;
  ok(await t.admin.post(`/roles/${old}/delete`, {}));
  assert.deepEqual(ok(await t.admin.get('/learning/settings')).off, []);
  assert.deepEqual(ok(await t.admin.get('/settings/time')).settings.off, []);
  const cabinet = ok(await t.admin.get('/settings/cabinet')).settings;
  assert.deepEqual(cabinet.roles, {});
  ok(await t.admin.put('/settings/cabinet', cabinet));
});

test('команду нельзя убрать в архив, пока на неё идут письма, диалоги или объявление', async () => {
  const team = ok(await t.admin.post('/teams', { name: 'Старый отдел' })).id;
  const rule = { id: 'r1', channel: null, words: 'опт', to: { kind: 'team', teamId: team } };
  await t.sql`insert into settings (key, value) values ('inbox', ${t.sql.json({ assign: { mode: 'manual', roleId: null, rules: [rule] } } as never)}) on conflict (key) do update set value = excluded.value`;
  const news = ok(await t.admin.post('/news', { title: 'Отделу', text: 'Текст', audience: { teams: [team] }, when: new Date(Date.now() + 86_400_000).toISOString() }));
  const no = await t.admin.post(`/teams/${team}/archive`);
  assert.deepEqual([no.status, no.body.error.message], [409, 'Команда ещё указана здесь: кому достаются диалоги во «Входящих», неопубликованное объявление «Отделу». Сначала выберите там другую команду']);
  await t.sql`delete from settings where key = 'inbox'`;
  await t.sql`delete from news where id = ${news.id}`;
  ok(await t.admin.post(`/teams/${team}/archive`));
});
