// Рассылка и отписка, предел в час, письма системы и вход с кодом, доступ к ящику, перенос настройки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import type { MailStep, Step } from '@crm/shared/process';
import { registerChannel, removeChannel } from '../src/core/channels.ts';
import { codesIdle } from '../src/core/codes.ts';
import { queueSystemMail, sendSystemMail } from '../src/core/mailer.ts';
import { eachIdle } from '../src/modules/engine/each.ts';
import { each, makeBase, ok, publish, start, testApp, type TestApp } from './bricks-kit.ts';
import { addBox, deliverAll, header, letter, mailServer, PASSWORD, receiveAll, textOf, type Post } from './mail-kit.ts';
import { Browser, loginOf, setup } from './signin-kit.ts';

let t: TestApp;
let post: Post;
let box: string;
const SHOP = 'shop@crm.test';
const mail = (o: Partial<MailStep> = {}): Step => ({ id: 'mail', kind: 'mail', mailboxId: box, to: { value: 'one@client.test' }, subject: 'Новости', text: 'Здравствуйте', files: [], ...o });
const to = (address: string) => post.sent.filter((x) => x.to === address);
const finish = async () => {
  for (let i = 0; i < 6; i++) {
    await deliverAll(t);
    await eachIdle();
  }
};

before(async () => {
  t = await testApp();
  post = await mailServer();
  box = await addBox(t, post, SHOP);
});
after(async () => {
  await t?.close();
  await post?.close();
});

test('отписавшийся не получает рассылку, а письмо по своей заявке получает', async () => {
  const b = await makeBase(t, { Почта: { type: 'email' }, Имя: { type: 'text' } });
  for (const [Почта, Имя] of [['a@list.test', 'Анна'], ['b@list.test', 'Борис'], ['c@list.test', 'Вера']]) await b.add({ Почта, Имя });
  const p = await publish(t, { steps: [each({ id: 'all', baseId: b.id, steps: [mail({ to: { ref: `step.all.${b.f.Почта}` }, text: `Здравствуйте, {{step.all.${b.f.Имя}}}!` })] })] });
  await start(t.admin, p);
  await finish();
  assert.deepEqual(post.sent.map((x) => x.to).sort(), ['a@list.test', 'b@list.test', 'c@list.test']);
  const [first] = to('b@list.test');
  assert.match(textOf(first.source), /^Здравствуйте, Борис!/);
  const [list] = header(first.source, 'list-unsubscribe');
  const [, url, token] = /<(https?:\/\/[^>]+\/api\/mail\/unsubscribe\/([\w-]{43}))>, <mailto:shop@crm\.test\?subject=unsubscribe%20\2>/.exec(list) ?? [];
  assert.ok(url && textOf(first.source).includes(`/unsubscribe/${token}`), list);

  // Антивирус открыл ссылку заранее: человек остаётся в рассылке. Потом кнопку нажал он сам, без входа в CRM.
  const path = new URL(url).pathname;
  const opened = await t.app.inject({ method: 'GET', url: path });
  assert.deepEqual([opened.statusCode, new URL(String(opened.headers.location)).pathname], [302, `/unsubscribe/${token}`]);
  assert.deepEqual((await t.app.inject({ method: 'GET', url: `${path}/about` })).json(), { address: 'b•••@list.test', off: false });
  const click = await t.app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
  assert.equal(click.statusCode, 200, click.body);
  assert.equal((await t.app.inject({ method: 'POST', url: path.replace(token, 'x'.repeat(43)) })).statusCode, 404);
  // Второй отписался письмом: так делает почта, которой адрес сайта не подошёл.
  const other = /unsubscribe%20([\w-]{43})/.exec(header(to('c@list.test')[0].source, 'list-unsubscribe')[0])![1];
  post.put(SHOP, letter({ from: 'c@list.test', to: SHOP, subject: `unsubscribe ${other}`, text: '' }));
  await receiveAll(t, box);
  assert.deepEqual((await ok(t.admin.get('/mail/optouts'))).items.map((x: any) => [x.address, x.how]).sort(), [['b@list.test', 'client'], ['c@list.test', 'letter']]);

  post.sent.length = 0;
  const second = await start(t.admin, p);
  await finish();
  assert.deepEqual(post.sent.map((x) => x.to), ['a@list.test']);
  assert.deepEqual([...(await t.sql`select done, failed, skipped from each_passes where request_id = ${second}`)], [{ done: 1, failed: 0, skipped: 2 }]);
  // Одно письмо с отметкой «рассылка» подчиняется тому же списку, а письмо о его собственном заказе уходит.
  await start(t.admin, await publish(t, { steps: [mail({ to: { value: 'b@list.test' }, bulk: true }), mail({ id: 'own', to: { value: 'b@list.test' }, subject: 'Ваш заказ' })] }));
  await finish();
  assert.deepEqual(to('b@list.test').map((x) => [header(x.source, 'subject')[0], header(x.source, 'list-unsubscribe').length]), [['Ваш заказ', 0]]);
});

test('предел в час держит письма системы, а ответ сотрудника уходит сразу', async () => {
  const small = await addBox(t, post, 'small@crm.test', { hourly: 2 });
  const p = await publish(t, { steps: [1, 2, 3].map((n) => mail({ id: `m${n}`, mailboxId: small, to: { value: `h${n}@client.test` } })) });
  await start(t.admin, p);
  await finish();
  const all = ['h1', 'h2', 'h3'].map((x) => `${x}@client.test`);
  const [gone, late] = [all.filter((x) => to(x).length === 1), all.filter((x) => !to(x).length)];
  assert.deepEqual([gone.length, late.length], [2, 1]);
  const [m] = await t.sql`select m.status, m.error, m.next_at > now() + interval '50 minutes' as later from client_messages m join contacts c on c.id = m.contact_id where c.address = ${late[0]}`;
  assert.deepEqual([m.status, m.later], ['queued', true]);
  assert.match(m.error, /уже отправил 2 письма за час/);
  const [{ dialog_id }] = await t.sql`select dialog_id from contacts where address = ${gone[0]}`;
  await ok(t.admin.post(`/inbox/${dialog_id}/messages`, { text: 'Отвечаю сам' }));
  await finish();
  assert.equal(to(gone[0]).length, 2);
  // Час прошёл: письмо уходит само.
  await t.sql`update mail_sent set at = at - interval '61 minutes'`;
  await t.sql`update client_messages set next_at = now() where status = 'queued'`;
  await finish();
  assert.equal(to(late[0]).length, 1);
});

test('ящик команды: чужие письма не видят даже те, кому открыты все «Входящие»', async () => {
  const teamId = await t.id('teams', 'Команда 1');
  const lead = await t.id('roles', 'lead');
  await ok(t.admin.put('/grants', { roleId: lead, object: 'inbox', objectId: '*', rights: { scope: 'all' } }));
  const mine = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const other = await t.user({ roles: ['lead'], team: 'Команда 2' });
  const closed = await addBox(t, post, 'team@crm.test', { teamIds: [teamId] });
  post.put('team@crm.test', letter({ from: 'vip@client.test', to: 'team@crm.test', text: 'Только для команды' }));
  await receiveAll(t, closed);
  const [m] = await t.sql`select id, dialog_id from client_messages where text = 'Только для команды'`;
  assert.equal((await mine.get(`/inbox/${m.dialog_id}`)).status, 200);
  assert.equal((await other.get(`/inbox/${m.dialog_id}`)).status, 404);
  assert.equal((await other.get(`/mail/letters/${m.id}`)).status, 404);
  assert.deepEqual([(await mine.get('/mail/senders')).body.map((x: any) => x.address).includes('team@crm.test'), (await other.get('/mail/senders')).body.map((x: any) => x.address).includes('team@crm.test')], [true, false]);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${other.id} and kind = 'client' and link = ${`/inbox/${m.dialog_id}`}`).length, 0);
});

test('подтвердил почту, вышел и вошёл с кодом из письма; кода нет ни в базе, ни в журнале', async () => {
  const logged: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
  try {
    await setup(t.admin, { ways: ['app', 'email'], recovery: ['email'] });
    const who = await t.user({ roles: ['junior'], team: 'Команда 1' });
    const login = await loginOf(t, who.id);
    const b = new Browser(t);
    await ok(b.login(login));
    const code = () => /\d{6}/.exec(textOf(to('worker@mail.test').at(-1)!.source))![0];
    await ok(b.post('/signin/contacts', { kind: 'email', value: 'Worker@mail.test' }));
    const first = code();
    assert.ok(!header(to('worker@mail.test')[0].source, 'subject')[0].includes(first), 'в теме кода нет: её видно на закрытом экране');
    await ok(b.post('/signin/contacts/confirm', { kind: 'email', code: first }));
    await ok(b.post('/signin/ways/code', { kind: 'email' }));
    await ok(b.post('/logout'));

    const x = new Browser(t, { ip: '198.51.100.7' });
    const asked = await ok(x.login(login));
    assert.deepEqual(asked.second.ways, [{ kind: 'email', to: 'w•••@mail.test' }]);
    assert.equal(await x.inside(), false);
    await ok(x.post('/signin/second/send', { way: 'email' }));
    const second = code();
    assert.notEqual(first, second);
    await ok(x.post('/signin/second', { way: 'email', code: second }));
    assert.equal(await x.inside(), true, 'вошёл с кодом из письма');

    // Забыл пароль: код приходит на ту же подтверждённую почту.
    const y = new Browser(t, { ip: '198.51.100.8' });
    await ok(y.post('/signin/recover', { login, way: 'email' }));
    await codesIdle();
    const third = code();
    assert.notEqual(second, third);
    await ok(y.post('/signin/recover/check', { code: third }));

    // Почтовый сервер отказал: человек видит понятную ошибку, а в журнале нет ни кода, ни адреса.
    post.refuse.set('broken@mail.test', '554 5.7.1 Rejected');
    const no = await x.post('/signin/contacts', { kind: 'email', value: 'broken@mail.test' });
    assert.deepEqual([no.status, no.body.error.code], [502, 'send']);
    const tables = await Promise.all(['outbox', 'mail_jobs', 'client_messages', 'audit_log', 'notifications', 'mail_letters'].map((name) => t.sql.unsafe(`select * from ${name}`)));
    const traces = JSON.stringify([tables, logged]);
    for (const c of [first, second, third]) assert.ok(!new RegExp(`\\b${c}\\b`).test(traces), 'код остался в системе');
    assert.ok(logged.some((l) => l.includes('Письмо с кодом')) && !logged.join().includes('broken@mail.test'));
  } finally {
    console.error = real;
  }
});

test('уведомления приходят письмом тем, кто это выбрал: суть и ссылка, без имён и сумм', async () => {
  const who = await t.user({ roles: ['junior'], team: 'Команда 1' });
  assert.equal((await who.put('/mail/mine', { kinds: ['task'] })).status, 400, 'сначала адрес нужно подтвердить');
  await t.sql`insert into signin_contacts (user_id, kind, value) values (${who.id}, 'email', 'notice@mail.test')`;
  await ok(who.put('/mail/mine', { kinds: ['task'] }));
  const task = (id: string): Step => ({ id, kind: 'task', who: { kind: 'user', userId: who.id }, action: 'звонит Ивану Секретову', form: [], due: null, late: 'remind', watchers: [] }) as Step;
  const p = await publish(t, { steps: [{ id: 'both', kind: 'parallel', join: 'all', branches: [{ id: 'a', label: 'а', rule: null, steps: [task('t1')] }, { id: 'b', label: 'б', rule: null, steps: [task('t2')] }] } as never] });
  const wait = async () => {
    await t.sql`update mail_jobs set next_at = now()`;
    await finish();
  };
  await start(t.admin, p);
  await finish();
  assert.equal(to('notice@mail.test').length, 0, 'письмо ждёт минуту: за это время человек мог всё прочитать');
  await wait();
  const [one] = to('notice@mail.test');
  assert.equal(to('notice@mail.test').length, 1, 'два уведомления пришли одним письмом');
  assert.match(header(one.source, 'subject')[0], /2 новых уведомления/);
  assert.match(textOf(one.source), /Новая задача, заявка № \d+\nhttp/);
  assert.ok(!textOf(one.source).includes('Секретов'));

  await start(t.admin, p);
  await t.settle();
  await t.sql`update notifications set read_at = now() where user_id = ${who.id}`;
  await wait();
  assert.equal(to('notice@mail.test').length, 1, 'о прочитанном не пишем');
  await ok(t.admin.put('/mail/settings', { systemBoxId: box, details: true }));
  await start(t.admin, p);
  await t.settle();
  await wait();
  assert.match(textOf(to('notice@mail.test')[1].source), /Секретов/i, 'администратор разрешил полный текст');

  // Договор для остальных модулей: сразу и через очередь вместе с транзакцией.
  await sendSystemMail(t.sql, { userId: who.id }, { subject: 'Проверка', text: ['Текст'], link: { name: 'Открыть', url: '/tasks' } });
  assert.match(textOf(to('notice@mail.test').at(-1)!.source), /Открыть: http.*\/tasks/);
  await assert.rejects(t.sql.begin(async (tx) => {
    await queueSystemMail(tx, { address: 'guest@mail.test' }, { subject: 'Приглашение', text: ['Вас добавили'] });
    throw new Error('отмена');
  }));
  await t.sql.begin((tx) => queueSystemMail(tx, { address: 'invited@mail.test' }, { subject: 'Приглашение', text: ['Вас добавили'] }));
  await finish();
  assert.deepEqual([to('guest@mail.test').length, to('invited@mail.test').length], [0, 1]);

  // Приглашение: логин и адрес есть, временного пароля нет.
  const made = await ok(t.admin.post('/users', { name: 'Новый человек', login: 'newcomer', roleIds: [await t.id('roles', 'junior')], teamId: null }));
  assert.equal((await who.post('/mail/invite', { login: 'newcomer', address: 'new@mail.test' })).status, 403);
  await ok(t.admin.post('/mail/invite', { login: 'newcomer', address: 'new@mail.test' }));
  const invited = textOf(to('new@mail.test')[0].source);
  assert.ok(invited.includes('newcomer') && !invited.includes(made.password), invited);
  assert.equal((await t.admin.post('/mail/invite', { login: 'admin', address: 'new@mail.test' })).status, 400, 'тому, кто уже вошёл, приглашение не нужно');
});

test('«Сообщение клиенту» через свой канал уходит туда же, даже если почта подключена', async () => {
  const sent: string[] = [];
  registerChannel({ id: 'probe', name: 'Свой канал', icon: 'mail', address: 'email', first: true, limits: { text: 1000, files: 0, fileSize: 0 }, send: async (m) => void sent.push(m.address) });
  try {
    const b = await makeBase(t, { Почта: { type: 'email' } });
    await ok(t.admin.put('/inbox/settings', { ...(await ok(t.admin.get('/inbox/settings'))), baseId: b.id, emailField: b.f.Почта }));
    await b.add({ Почта: 'own@client.test' });
    const p = await publish(t, { steps: [each({ id: 'all', baseId: b.id, steps: [{ id: 'write', kind: 'message', text: 'Привет', files: [], wait: false, reply: null, due: null } as Step] })] });
    await start(t.admin, p);
    await finish();
    assert.deepEqual([sent, to('own@client.test').length], [['own@client.test'], 0]);
    // Своего канала нет: то же сообщение уходит почтой.
    removeChannel('probe');
    await b.add({ Почта: 'plain@client.test' });
    await start(t.admin, p);
    await finish();
    assert.equal(to('plain@client.test').length, 1);
  } finally {
    removeChannel('probe');
  }
});

test('выгрузка и применение на пустую систему дают ту же настройку, без паролей', async () => {
  const b = await testApp({ empty: true });
  try {
    const teamId = await t.id('teams', 'Команда 1');
    // Имя сервера вместо адреса заглушки: на чужой системе внутренний адрес не разрешён.
    const real = { smtp: { host: 'smtp.example.com', port: 465, tls: 'ssl' }, imap: { host: 'imap.example.com', port: 993, tls: 'ssl' }, password: PASSWORD };
    for (const x of (await ok(t.admin.get('/mail/boxes'))).boxes) await ok(t.admin.patch(`/mail/boxes/${x.id}`, { ...real, ...(x.id === box ? { login: 'shop-login', hourly: 77 } : { teamIds: [teamId] }) }));
    await publish(t, { title: 'Письма с сайта', start: { kind: 'mail', mailboxId: box, filter: { match: 'all', items: [{ id: 'c1', field: 'client.subject', op: 'has', value: 'сайт' }] }, on: 'any', robots: true, baseId: null }, steps: [mail({ to: { ref: 'client.address' }, subject: 'Re: {{client.subject}}', bulk: true })] });
    const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
    const text = JSON.stringify(doc);
    for (const secret of [PASSWORD, box, 'c@list.test']) assert.ok(!text.includes(secret), secret);
    const apply = async (publish: boolean) => {
      const plan = await ok<Plan>(b.admin.post('/config/plan', { doc, publish }));
      assert.deepEqual([plan.problems, plan.warnings.filter((w) => w.kind === 'loss')], [[], []]);
      await ok(b.admin.post('/config/apply', { doc, publish, stamp: plan.stamp }));
      return ok<ConfigDoc>(b.admin.post('/config/export', {}));
    };
    // Сначала черновики, потом публикация: ящики к этому времени уже есть.
    await apply(false);
    const there = await apply(true);
    assert.deepEqual([there.parts.mailboxes, there.parts.mail], [doc.parts.mailboxes, doc.parts.mail]);
    const mine = (d: ConfigDoc) => Object.values(d.parts.processes as Record<string, any>).find((x) => JSON.stringify(x).includes('Письма с сайта'));
    assert.deepEqual(mine(there), mine(doc));
    assert.ok((await ok(b.admin.get('/mail/boxes'))).boxes.every((x: any) => !x.hasPassword));
  } finally {
    await b.close();
  }
});
