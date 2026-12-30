// Сотрудник в Телеграме: привязка, решения по задачам, форма в переписке, уведомления, код для входа. Вместо Телеграма отвечает местный сервер.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { FormField, ProcessDef, Step } from '@crm/shared/process';
import type { MyTelegram, TelegramPage } from '@crm/shared/telegram';
import { config } from '../src/config.ts';
import { codesIdle } from '../src/core/codes.ts';
import { notify } from '../src/core/events.ts';
import { forgetOften } from '../src/modules/telegram/updates.ts';
import { quietUntil } from '../src/modules/telegram/people.ts';
import { Browser, loginOf, setup } from './signin-kit.ts';
import { calm, connect, link, ok, Phone, publishDef, telegram, testApp, type Client, type FakeBot, type Telegram, type TestApp } from './telegram-kit.ts';

let t: TestApp;
let tg: Telegram;
let bot: FakeBot;
let anna: Client;
let boris: Client;
let a: Phone;
let b: Phone;
const url = config.publicUrl;
before(async () => {
  config.publicUrl = 'https://crm.example.com';
  tg = await telegram();
  t = await testApp();
  bot = tg.bot(7001, 'team_bot');
  await connect(t, bot);
  anna = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна Смирнова' });
  boris = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Борис Орлов' });
  a = await link(t, tg, anna, bot, 101, { username: 'anna_s' });
  b = await link(t, tg, boris, bot, 102);
});
after(async () => {
  await t.close();
  await tg.close();
  config.publicUrl = url;
});
beforeEach(() => forgetOften());

const wait = () => calm(t, tg);
const field = (id: string, name: string, type: FormField['type'], more: Partial<FormField> = {}): FormField => ({ id, name, type, ...more });
const approval = (userId: string, more: Partial<Step> = {}): Step => ({ id: 'agree', kind: 'approval', who: { kind: 'user', userId }, action: 'подтверждает платёж', mode: 'one', reject: null, form: [], due: null, late: 'remind', watchers: [], ...more }) as Step;
const task = (userId: string, more: Partial<Step> = {}): Step => ({ id: 'work', kind: 'task', who: { kind: 'user', userId }, action: 'звонит клиенту', form: [], due: null, late: 'remind', watchers: [], ...more }) as Step;
async function start(steps: Step[], extra: Partial<ProcessDef> = {}, data: Record<string, unknown> = {}) {
  const processId = await publishDef(t, steps, extra);
  const r = await ok(t.admin.post(`/processes/${processId}/start`, { data }));
  await wait();
  return { processId, requestId: r.requestId as string, no: r.no as number };
}
const statusOf = async (requestId: string) => (await t.sql`select status from requests where id = ${requestId}`)[0].status;
const taskOf = async (requestId: string) => (await t.sql`select * from tasks where request_id = ${requestId} order by created_at desc limit 1`)[0];

// ——— Привязка ———

test('код действует один раз, десять минут и только у своего бота', async () => {
  const vera = await t.user({ roles: ['junior'], name: 'Вера' });
  const { url: first, qr, until } = await ok(vera.post('/telegram/link', {}));
  assert.match(first, /^https:\/\/t\.me\/team_bot\?start=[\w-]{43}$/);
  assert.match(qr, /^<svg/);
  const minutes = (new Date(until).getTime() - Date.now()) / 60_000;
  assert.ok(minutes > 9 && minutes <= 10.1, `${minutes}`);
  const code = new URL(first).searchParams.get('start')!;
  assert.equal((await t.sql`select 1 from telegram_links where encode(hash, 'escape') like ${`%${code}%`}`).length, 0, 'в базе лежит только хеш');

  const v = new Phone(bot, 201);
  const linked = async () => (await ok<MyTelegram>(vera.get('/telegram/mine'))).link;
  for (const wrong of [`${code}x`, 'x'.repeat(43)]) {
    v.say(`/start ${wrong}`);
    await wait();
    assert.match(v.last.text, /Ссылка устарела или уже использована/);
  }
  assert.equal(await linked(), null);

  await t.sql`update telegram_links set expires_at = now() - interval '1 second' where user_id = ${vera.id}`;
  v.say(`/start ${code}`);
  await wait();
  assert.match(v.last.text, /устарела/);
  assert.equal(await linked(), null);

  // Новая ссылка отменяет прежнюю.
  const second = new URL((await ok(vera.post('/telegram/link', {}))).url).searchParams.get('start')!;
  const third = new URL((await ok(vera.post('/telegram/link', {}))).url).searchParams.get('start')!;
  v.say(`/start ${second}`);
  await wait();
  assert.equal(await linked(), null);
  v.say(`/start ${third}`);
  v.say(`/start ${third}`);
  await wait();
  assert.equal((await linked())!.name, 'Человек 201');
  assert.equal(v.got.filter((c) => /Готово, Вера/.test(c.params.text)).length, 1, 'второй раз тот же код ничего не делает');
});

test('один Телеграм привязан к одному сотруднику, отвязать могут он сам и отдел кадров', async () => {
  const gleb = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Глеб' });
  const code = new URL((await ok(gleb.post('/telegram/link', {}))).url).searchParams.get('start')!;
  a.say(`/start ${code}`);
  await wait();
  assert.match(a.last.text, /уже привязан к другому сотруднику/);
  assert.equal((await ok<MyTelegram>(gleb.get('/telegram/mine'))).link, null);

  const g = await link(t, tg, gleb, bot, 301);
  assert.equal((await boris.del(`/telegram/people/${gleb.id}`)).status, 403);
  await ok(t.admin.del(`/telegram/people/${gleb.id}`));
  assert.equal((await ok<MyTelegram>(gleb.get('/telegram/mine'))).link, null);
  g.say('/menu');
  await wait();
  assert.match(g.last.text, /Этот бот для сотрудников/);
  await link(t, tg, gleb, bot, 301);
  await ok(gleb.del('/telegram/mine'));
  assert.equal((await gleb.del('/telegram/mine')).status, 409);
  // Уволили, а потом завели заново: прежняя запись Телеграм не держит.
  await link(t, tg, gleb, bot, 301);
  await t.sql`update users set status = 'dismissed' where id = ${gleb.id}`;
  await link(t, tg, await t.user({ roles: ['junior'], name: 'Глеб снова' }), bot, 301);
  assert.equal((await t.sql`select 1 from telegram_people where tg_id = 301`).length, 1);
  const log = await t.sql`select action, title from audit_log where entity = 'telegram' and entity_id = ${gleb.id} order by at limit 4`;
  assert.deepEqual(log.map((x) => x.action), ['link', 'unlink', 'link', 'unlink']);
});

test('незнакомцу бот отвечает одно и то же, и недолго', async () => {
  const x = new Phone(bot, 999);
  for (let i = 0; i < 12; i++) x.say(`привет ${i}`);
  await wait();
  assert.equal(x.got.length, 6);
  assert.ok(x.got.every((c) => /Этот бот для сотрудников/.test(c.params.text)));
  x.data('t:y:00000000-0000-4000-8000-000000000000');
  await wait();
  assert.equal((await t.sql`select 1 from telegram_talks where tg_id = 999`).length, 0);
});

// ——— Решения ———

test('подтверждение: двойное нажатие проводит решение один раз, без сумм и имён', async () => {
  const form = [field('sum', 'Сумма', 'money', { currency: 'RUB' }), field('who', 'Клиент', 'text')];
  const r = await start([approval(anna.id), task(boris.id)], { form, title: '{{data.who}}: {{data.sum}}' }, { sum: 1234500, who: 'Пётр Иванов' });
  const m = a.last;
  assert.equal(m.text.split('\n')[0], `Нужно ваше решение: «подтверждает платёж». Заявка № ${r.no}`);
  assert.doesNotMatch(JSON.stringify(m), /Иванов|12\s?345/);
  assert.deepEqual(a.buttons().map((x) => x.text), ['Подтвердить', 'Отказать', 'Открыть в CRM']);
  const { id } = await taskOf(r.requestId);
  assert.equal(a.buttons()[2].url, `https://crm.example.com/tasks/${id}`);

  a.press('Подтвердить', m);
  a.press('Подтвердить', m);
  a.press('Отказать', m);
  await wait();
  const log = await t.sql`select kind from request_log where request_id = ${r.requestId} and step_id = 'agree' and kind in ('approved', 'rejected', 'done')`;
  assert.equal(log.length, 1, JSON.stringify(log));
  assert.equal((await t.sql`select status from tasks where id = ${id}`)[0].status, 'done');
  assert.ok(a.toasts.includes('Подтверждено'));
  assert.equal(a.toasts.filter((x) => /уже закрыта/.test(x)).length, 2);
  // Дальше работает Борис: у него появилась своя задача.
  assert.match(b.last.text, new RegExp(`Новая задача: «звонит клиенту». Заявка № ${r.no}`));
  const [mark] = await t.sql`select user_id, title from audit_log where action = 'telegram' and entity_id = ${r.requestId}`;
  assert.equal(mark.user_id, anna.id);
});

test('чужая задача, увольнение и потеря роли действуют сразу', async () => {
  const eva = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Ева' });
  const e = await link(t, tg, eva, bot, 103);
  const r = await start([approval(eva.id)]);
  const card = e.last;
  const yes = e.buttons(card)[0].callback_data!;
  // Борис подставил чужую кнопку.
  b.data(yes, card.text);
  await wait();
  assert.equal(await statusOf(r.requestId), 'active');

  await t.sql`update users set status = 'blocked' where id = ${eva.id}`;
  e.press('Подтвердить', card);
  e.press('Отказать', card);
  e.say('причина');
  await wait();
  assert.equal(await statusOf(r.requestId), 'active');
  assert.equal((await taskOf(r.requestId)).status, 'open');
  assert.match(e.toasts.at(-1)!, /Вход в CRM для вас закрыт/);
  assert.match(e.last.text, /Вход в CRM для вас закрыт/);

  // Вернули, но без роли: меню и права пусты.
  await t.sql`update users set status = 'active' where id = ${eva.id}`;
  await t.sql`delete from user_roles where user_id = ${eva.id}`;
  e.data('t:o:00000000-0000-4000-8000-000000000000');
  await wait();
  assert.match(e.toasts.at(-1)!, /нет|недоступна/i);
});

test('отказ без причины не принимается', async () => {
  const r = await start([approval(anna.id)]);
  const m = a.last;
  a.press('Отказать', m);
  await wait();
  assert.match(a.last.text, /Почему отказываете/);
  assert.equal(await statusOf(r.requestId), 'active');
  a.message({ photo: [{ file_id: 'nope', width: 1 }] });
  await wait();
  assert.match(a.last.text, /Нужна причина словами/);
  assert.equal((await taskOf(r.requestId)).status, 'open');
  // Отмена ничего не решает, и причина после неё уже не причина.
  a.press('Отмена', a.got.at(-2)!.params);
  await wait();
  a.say('Не сходится сумма');
  await wait();
  assert.equal((await taskOf(r.requestId)).status, 'open');
  assert.match(a.last.text, /Не понял/);

  a.press('Отказать', m);
  await wait();
  a.say('Не сходится сумма');
  await wait();
  const done = await taskOf(r.requestId);
  assert.equal(done.status, 'rejected');
  assert.match(a.got.at(-1)!.params.text, /Отказ принят/);
  assert.equal((await t.sql`select 1 from request_log where request_id = ${r.requestId} and data ->> 'comment' = 'Не сходится сумма'`).length, 1);
});

test('форма из пяти вопросов завершает задачу, назад и ошибка ничего не ломают', async () => {
  const form = [
    field('name', 'Имя', 'text', { required: true }), field('count', 'Сколько', 'number', { required: true }), field('sum', 'Сумма', 'money', { currency: 'RUB' }),
    field('day', 'Когда', 'date', { required: true }), field('way', 'Способ', 'list', { required: true, options: [{ id: 'card', label: 'Картой' }, { id: 'cash', label: 'Наличными' }] }),
  ];
  const r = await start([task(anna.id, { form })]);
  a.press('Готово');
  await wait();
  assert.match(a.last.text, /Вопрос 1 из 5\. Имя/);
  a.say('Ольга');
  await wait();
  assert.match(a.last.text, /Вопрос 2 из 5\. Сколько/);
  const old = a.last;
  a.say('много');
  await wait();
  assert.match(a.last.text, /Вопрос 2 из 5/);
  a.say('12');
  await wait();
  a.press('Назад');
  await wait();
  assert.match(a.last.text, /Вопрос 2 из 5/);
  a.say('15');
  await wait();
  assert.match(a.last.text, /Вопрос 3 из 5\. Сумма/);
  a.press('Пропустить');
  await wait();
  // Кнопка под прошлым вопросом уже не действует.
  a.press('Отмена', old);
  await wait();
  assert.match(a.toasts.at(-1)!, /уже ответили/);
  a.say('25.12.2026');
  await wait();
  a.press('Наличными');
  await wait();
  assert.match(a.last.text, /Проверьте ответы:\nИмя: Ольга\nСколько: 15\nСумма: не заполнено\nКогда: 25\.12\.2026\nСпособ: Наличными/);
  assert.equal((await taskOf(r.requestId)).status, 'open');
  const send = a.last;
  a.press('Отправить', send);
  a.press('Отправить', send);
  await wait();
  assert.equal((await taskOf(r.requestId)).status, 'done');
  const [{ data }] = await t.sql`select data from requests where id = ${r.requestId}`;
  assert.deepEqual(data, { name: 'Ольга', count: 15, day: '2026-12-25', way: 'cash' });
});

test('файл из переписки попадает в форму', async () => {
  const r = await start([task(anna.id, { form: [field('scan', 'Чек', 'file', { required: true })] })]);
  a.press('Готово');
  await wait();
  tg.files.set('doc-1', Buffer.from('содержимое чека'));
  a.message({ document: { file_id: 'doc-1', file_name: 'чек.pdf', mime_type: 'application/pdf', file_size: 25 } });
  await wait();
  assert.match(a.last.text, /Получено: 1 файл/);
  a.message({ document: { file_id: 'big', file_name: 'архив.zip', file_size: 30 * 1024 * 1024 } });
  await wait();
  assert.match(a.last.text, /больше 20 МБ/);
  a.press('Дальше', a.got.at(-2)!.params);
  await wait();
  a.press('Отправить');
  await wait();
  const [{ data }] = await t.sql`select data from requests where id = ${r.requestId}`;
  const [f] = await t.sql`select name, size, used_at from files where id = ${data.scan[0]}`;
  assert.equal(f.name, 'чек.pdf');
  assert.ok(f.used_at);
});

test('форма с личным полем, зарплата и права открываются только в CRM', async () => {
  await start([task(anna.id, { form: [field('pass', 'Паспорт', 'text', { personal: true })] })]);
  assert.match(a.last.text, /Эту форму нужно заполнить в CRM/);
  assert.deepEqual(a.buttons().map((x) => x.text), ['Не получается', 'Открыть в CRM']);

  const r = await start([approval(anna.id), { id: 'block', kind: 'action', action: 'user.block', inputs: { userId: { value: boris.id } } } as Step]);
  assert.match(a.last.text, /такие решения принимают только в CRM/);
  assert.deepEqual(a.buttons().map((x) => x.text), ['Открыть в CRM']);
  // Кнопку подделали: решения всё равно нет.
  a.data(`t:y:${(await taskOf(r.requestId)).id}`);
  await wait();
  assert.equal(await statusOf(r.requestId), 'active');
  assert.match(a.toasts.at(-1)!, /только в CRM/);
});

test('свободную задачу берёт первый, «Не получается» зовёт руководителя', async () => {
  const lead = await t.id('roles', 'lead');
  const r = await start([task('', { who: { kind: 'role', roleId: lead, team: 'any', pick: 'pool' } } as never)]);
  const [m, n] = [a.last, b.last];
  assert.match(m.text, /Свободная задача/);
  b.press('Взять', n);
  await wait();
  a.press('Взять', m);
  await wait();
  assert.equal((await taskOf(r.requestId)).assignee_id, boris.id);
  assert.doesNotMatch(a.toasts.at(-1)!, /Задача ваша/);
  b.press('Не получается', b.last);
  await wait();
  b.say('Клиент не берёт трубку');
  await wait();
  assert.match(b.last.text, /Передали/);
  assert.ok((await taskOf(r.requestId)).blocked_at);
});

// ——— Уведомления ———

test('подробности только для выбранного процесса, личные и скрытые поля никогда', async () => {
  const form = [field('sum', 'Сумма', 'money', { currency: 'RUB' }), field('who', 'Клиент', 'text', { personal: true }), field('tel', 'Телефон', 'phone', { mask: 4 }), field('note', 'Заметка', 'text')];
  const data = { sum: 777700, who: 'Пётр Иванов', tel: '+79991234567', note: 'срочно' };
  const steps = [approval(anna.id), { id: 'tell', kind: 'notify', who: { kind: 'user', userId: boris.id }, text: 'Готово: {{data.who}}, {{data.sum}}, {{data.note}}' } as Step];
  const processId = await publishDef(t, steps, { form, title: 'Платёж {{data.who}} {{data.sum}}' });
  // Уведомление ведёт в заявку, только если человек её видит.
  await ok(t.admin.put('/grants', { roleId: await t.id('roles', 'lead'), object: 'process', objectId: processId, rights: { start: false, watch: 'all', edit: false } }));
  const run = async () => {
    const r = await ok(t.admin.post(`/processes/${processId}/start`, { data }));
    await wait();
    return r.no as number;
  };
  const no = await run();
  assert.equal(a.last.text, `Нужно ваше решение: «подтверждает платёж». Заявка № ${no}`);
  const settings = (await ok<TelegramPage>(t.admin.get('/telegram'))).settings;
  await ok(t.admin.put('/telegram/settings', { ...settings, details: [processId] }));
  await run();
  const text: string = a.last.text;
  assert.match(text, /Платёж ••• 7[\s\u00a0]?777/);
  assert.match(text, /Заметка: срочно/);
  assert.doesNotMatch(text, /Иванов|4567|Телефон|Клиент/);
  a.press('Подтвердить');
  await wait();
  assert.match(b.last.text, /Готово: •••, 7[\s\u00a0]?777.*, срочно/);
  await ok(t.admin.put('/telegram/settings', { ...settings, details: [] }));
  // Включить их может только тот, кому видны все заявки процесса.
  const junior = await t.user({ roles: ['junior'] });
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'telegram', 'true' from roles where key = 'junior' on conflict do nothing`;
  const sees = await junior.get('/telegram');
  if (sees.status === 200) assert.equal((await junior.put('/telegram/settings', { must: [], details: [processId] })).status, 403);
});

test('человек выбирает виды, администратор делает вид обязательным', async () => {
  await ok(anna.put('/telegram/mine', { kinds: ['approval'] }));
  let n = a.got.length;
  await t.sql.begin((tx) => notify(tx, [anna.id], 'Заявка закрыта', '/tasks', 'finished'));
  await wait();
  assert.equal(a.got.length, n);
  await ok(t.admin.put('/telegram/settings', { must: ['finished'], details: [] }));
  await ok(anna.put('/cabinet/notices', { muted: ['finished'] }));
  await t.sql.begin((tx) => notify(tx, [anna.id], 'Заявка закрыта', '/tasks', 'finished'));
  await wait();
  assert.equal(a.got.length, n + 1, 'обязательное приходит, даже если от него отказались');
  assert.doesNotMatch(a.last.text, /Заявка закрыта$/);
  assert.deepEqual((await ok(anna.get('/cabinet'))).must, ['finished']);
  // Прочитал в CRM раньше, чем бот успел написать.
  n = a.got.length;
  await t.sql.begin((tx) => notify(tx, [anna.id], 'Заявка закрыта', '/tasks', 'finished'));
  await ok(anna.post('/notifications/read'));
  await wait();
  assert.equal(a.got.length, n);
  await ok(t.admin.put('/telegram/settings', { must: [], details: [] }));
  await ok(anna.put('/cabinet/notices', { muted: [] }));
  await ok(anna.put('/telegram/mine', { kinds: ['task', 'approval', 'free', 'message', 'system'] }));
});

test('тихие часы: обычное ждёт до их конца, обязательное приходит без звука', async () => {
  const zone = 'Europe/Moscow';
  const at = (s: string) => new Date(`${s}+03:00`);
  const p = { quiet_from: '22:00', quiet_to: '08:00' };
  assert.equal(quietUntil(p, at('2026-12-10T21:59:00'), zone), null);
  assert.equal(quietUntil(p, at('2026-12-10T22:00:00'), zone)!.toISOString(), at('2026-12-11T08:00:00').toISOString());
  assert.equal(quietUntil(p, at('2026-12-11T07:59:00'), zone)!.toISOString(), at('2026-12-11T08:00:00').toISOString());
  assert.equal(quietUntil(p, at('2026-12-11T08:00:00'), zone), null);
  assert.equal(quietUntil({ quiet_from: '13:00', quiet_to: '14:00' }, at('2026-12-11T13:30:00'), zone)!.toISOString(), at('2026-12-11T14:00:00').toISOString());

  // Сейчас тихо в любой час: оставляем открытой одну минуту полсуток назад.
  const minute = (shift: number) => new Date(Date.now() + shift * 60_000).toLocaleTimeString('ru-RU', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
  await ok(anna.put('/telegram/mine', { quiet: { from: minute(-600), to: minute(-660) } }));
  assert.equal((await anna.put('/telegram/mine', { quiet: { from: '10:00', to: '10:00' } })).status, 400);
  const n = a.got.length;
  const r = await start([approval(anna.id)]);
  assert.equal(a.got.length, n, 'сейчас тихие часы');
  const [job] = await t.sql`select next_at from telegram_jobs where user_id = ${anna.id}`;
  assert.ok(job.next_at > new Date());
  await t.sql`update telegram_jobs set next_at = now() where user_id = ${anna.id}`;
  await wait();
  assert.match(a.last.text, new RegExp(`№ ${r.no}`));
  await ok(t.admin.put('/telegram/settings', { must: ['approval'], details: [] }));
  await start([approval(anna.id)]);
  assert.equal(a.got.length, n + 2);
  assert.equal(a.last.disable_notification, true);
  await ok(t.admin.put('/telegram/settings', { must: [], details: [] }));
  await ok(anna.put('/telegram/mine', { quiet: null }));
});

test('ответ 429 не теряет и не удваивает сообщение, остановленный бот больше не пишет', async () => {
  bot.refuse.push({ method: 'sendMessage', code: 429, description: 'Too Many Requests: retry after 7', parameters: { retry_after: 7 } });
  const n = a.got.filter((c) => /Заявка/.test(c.params.text)).length;
  const r = await start([approval(anna.id)]);
  const [job] = await t.sql`select next_at, attempts from telegram_jobs where user_id = ${anna.id}`;
  assert.ok(job.next_at.getTime() - Date.now() > 4000, 'ждём столько, сколько попросил Телеграм');
  assert.equal(job.attempts, 0, 'такая попытка не считается');
  await t.sql`update telegram_jobs set next_at = now()`;
  await wait();
  await wait();
  const all = a.got.filter((c) => /Заявка/.test(c.params.text));
  // Отклонённый запрос тоже записан, а принятый ровно один.
  assert.equal(all.length, n + 2);
  assert.ok(all.at(-1)!.params.text.includes(`№ ${r.no}`));
  assert.equal((await t.sql`select 1 from telegram_jobs`).length, 0);

  bot.refuse.push({ method: 'sendMessage', code: 403, description: 'Forbidden: bot was blocked by the user' });
  await start([approval(anna.id)]);
  assert.equal((await ok<MyTelegram>(anna.get('/telegram/mine'))).link!.stopped, true);
  const before = a.got.length;
  await start([approval(anna.id)]);
  assert.equal(a.got.length, before);
  a.say('/start');
  await wait();
  assert.equal((await ok<MyTelegram>(anna.get('/telegram/mine'))).link!.stopped, false);
});

// ——— Меню и запуск ———

test('меню видно по ролям, запуск идёт с правами сотрудника', async () => {
  const processId = await publishDef(t, [task(boris.id)], { form: [field('what', 'Что нужно', 'text', { required: true })] });
  const [{ id }] = (await ok<TelegramPage>(t.admin.get('/telegram'))).bots;
  const lead = await t.id('roles', 'lead');
  const hr = await t.id('roles', 'hr');
  const base = { command: '', roleIds: [], processId: null, reportId: null, text: '', sums: false };
  await ok(t.admin.patch(`/telegram/bots/${id}`, { menu: [
    { ...base, kind: 'start', name: 'Новая заявка', command: 'new', processId, roleIds: [lead] }, { ...base, kind: 'tasks', name: 'Мои задачи', command: 'tasks' }, { ...base, kind: 'growth', name: 'Мой рост' }, { ...base, kind: 'text', name: 'График', text: 'С 9 до 18', roleIds: [hr] },
  ] }));
  await ok(t.admin.put('/grants', { roleId: lead, object: 'process', objectId: processId, rights: { start: true, watch: 'none', edit: false } }));
  a.say('/menu');
  await wait();
  assert.deepEqual(a.last.reply_markup.keyboard.flat().map((x: { text: string }) => x.text), ['Новая заявка', 'Мои задачи', 'Мой рост']);
  a.say('График');
  await wait();
  assert.doesNotMatch(a.last.text, /С 9 до 18/);
  a.say('/new');
  await wait();
  assert.match(a.last.text, /Вопрос 1 из 1\. Что нужно/);
  a.say('Бумага');
  await wait();
  a.press('Отправить');
  await wait();
  const [r] = await t.sql`select * from requests where process_id = ${processId}`;
  assert.equal(r.starter_id, anna.id);
  assert.deepEqual(r.data, { what: 'Бумага' });
  assert.match(a.last.text, new RegExp(`Заявка № ${r.no} создана`));
  // Право отобрали, а сообщение с формой осталось.
  a.say('/new');
  await wait();
  a.say('Ручки');
  await wait();
  await ok(t.admin.put('/grants', { roleId: lead, object: 'process', objectId: processId, rights: { start: false, watch: 'none', edit: false } }));
  a.press('Отправить');
  await wait();
  assert.equal((await t.sql`select 1 from requests where process_id = ${processId}`).length, 1);
  a.say('Мой рост');
  a.say('Мои задачи');
  await wait();
  assert.match(a.last.text, /открыт/);
});

// ——— Вход ———

test('код для входа: привязал, вышел, вошёл с кодом из бота', async () => {
  const lena = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Лена' });
  const l = await link(t, tg, lena, bot, 401);
  await setup(t.admin, { ways: ['telegram'] });
  const login = await loginOf(t, lena.id);
  const web = new Browser(t, { ip: '198.51.100.77' });
  await ok(web.login(login));
  const page = await ok(web.get('/signin/mine'));
  assert.ok(page.offers.some((o: { kind: string }) => o.kind === 'telegram'), JSON.stringify(page.offers));
  await ok(web.post('/signin/ways/code', { kind: 'telegram' }));
  await ok(web.post('/logout'));
  assert.equal(await web.inside(), false);
  const other = new Browser(t, { ip: '198.51.100.78', agent: 'Другой браузер' });
  const { second } = await ok(other.login(login));
  assert.deepEqual(second.ways.find((w: { kind: string }) => w.kind === 'telegram'), { kind: 'telegram', to: null });
  assert.equal(await other.inside(), false, 'одного пароля мало');
  await ok(other.post('/signin/second/send', { way: 'telegram' }));
  await codesIdle();
  const code = /Код для входа: (\d{6})/.exec(l.last.text)?.[1];
  assert.ok(code, l.last.text);
  assert.equal((await other.post('/signin/second', { way: 'telegram', code: code === '000000' ? '000001' : '000000' })).status, 400);
  await ok(other.post('/signin/second', { way: 'telegram', code }));
  assert.equal(await other.inside(), true);
  // Отвязал Телеграм: способа входа по нему больше нет.
  await ok(other.send('DELETE', '/telegram/mine'));
  assert.equal((await t.sql`select 1 from signin_ways where user_id = ${lena.id} and kind = 'telegram'`).length, 0);
  assert.equal((await t.sql`select 1 from telegram_jobs where payload::text ~ '[0-9]{6}'`).length, 0, 'код в очередь не попадает');
});
