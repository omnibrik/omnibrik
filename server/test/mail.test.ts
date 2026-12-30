// Приём и отправка писем: своя заявка по заголовкам, два процесса сервера, обрывы, автоответы, чужие письма с кодом внутри.
// Почтовый сервер здесь подставной и живёт в этом же процессе: настоящих ящиков в тестах нет.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { escapeMarks, marksToHtml, marksToText } from '@crm/shared/mail';
import type { MailStep, ProcessDef, Step } from '@crm/shared/process';
import { config } from '../src/config.ts';
import { patience } from '../src/modules/mail/check.ts';
import { readBox } from '../src/modules/mail/read.ts';
import { addBox, deliverAll, header, letter, mailServer, PASSWORD, receiveAll, textOf, type Post } from './mail-kit.ts';
import { publishDef, testApp, upload, type TestApp } from './talk-kit.ts';

let t: TestApp;
let post: Post;
let box: string;
const SHOP = 'shop@crm.test';
const CLIENT = 'anna@client.test';

const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
const mail = (o: Partial<MailStep> = {}): Step => ({ id: 'mail', kind: 'mail', mailboxId: null, to: { value: CLIENT }, subject: 'Заказ', text: 'Здравствуйте', files: [], ...o });
/** Заявка с формой: почта, тема и текст приходят как значения полей. */
const FORM: ProcessDef['form'] = [{ id: 'to', name: 'Почта', type: 'text' }, { id: 'topic', name: 'Тема', type: 'long' }, { id: 'note', name: 'Текст', type: 'long' }, { id: 'doc', name: 'Документ', type: 'file' }];
/** Заявка остаётся открытой. */
const HOLD = { id: 'hold', kind: 'wait', mode: 'time', due: { n: 5, unit: 'day' }, until: null, filter: { match: 'all', items: [] } } as unknown as Step;
async function run(steps: Step[], data: Record<string, unknown> = {}): Promise<string> {
  const id = await publishDef(t, steps, { form: FORM });
  const { requestId } = await ok(t.admin.post(`/processes/${id}/start`, { data }));
  await deliverAll(t);
  return requestId;
}
const messages = (address: string) => t.sql`select m.* from client_messages m join contacts c on c.id = m.contact_id where c.channel = 'mail' and c.address = ${address} order by m.id`;
const requestsOf = async (processId: string) => (await t.sql<{ n: number }[]>`select count(*) as n from requests where process_id = ${processId}`)[0].n;
const logOf = async (requestId: string) => (await t.sql<{ text: string }[]>`select text from request_log where request_id = ${requestId} order by id`).map((x) => x.text).join('\n');

before(async () => {
  patience.wait = 3000;
  patience.step = 50;
  t = await testApp();
  post = await mailServer();
  box = await addBox(t, post, SHOP);
});
after(async () => {
  await t?.close();
  await post?.close();
});

test('письмо становится диалогом, а ответ из «Входящих» продолжает ту же цепочку', async () => {
  post.put(SHOP, letter({ from: `Анна <${CLIENT}>`, to: SHOP, subject: 'Где заказ?', text: 'Когда привезут?\n\nпт, 5 дек. 2025 г., Магазин <shop@crm.test> пишет:\n> Старый текст', id: '<first@client.test>' }));
  await receiveAll(t, box);
  const [m] = await messages(CLIENT);
  assert.equal(m.text, 'Когда привезут?', 'прежняя переписка в сообщение не попадает');
  const dialog = await ok(t.admin.get(`/inbox/${m.dialog_id}`));
  assert.deepEqual(dialog.messages[0].mail, { subject: 'Где заказ?', full: true, doubt: false });
  await ok(t.admin.post(`/inbox/${m.dialog_id}/messages`, { text: 'Завтра до <b>18:00</b>' }));
  await deliverAll(t);
  const out = post.sent.at(-1)!;
  assert.deepEqual([out.from, out.to, header(out.source, 'subject'), header(out.source, 'in-reply-to')], [SHOP, CLIENT, ['Re: Где заказ?'], ['<first@client.test>']]);
  assert.equal(header(out.source, 'auto-submitted').length, 0, 'письмо человека не помечено как автоматическое');
  assert.ok((await ok(t.admin.get('/inbox?search=где заказ'))).items.some((d: any) => d.id === m.dialog_id), 'поиск находит письмо по теме');
});

test('ответ попадает в свою заявку по заголовкам, чужое письмо с тем же номером нет', async () => {
  const request = await run([mail({ to: { ref: 'data.to' }, subject: 'Договор {{data.topic}}' }), HOLD], { to: CLIENT, topic: 'на поставку' });
  const other = await run([mail({ subject: 'Другое' }), HOLD]);
  const out = post.sent.find((x) => header(x.source, 'subject')[0] === 'Договор на поставку')!;
  const id = header(out.source, 'message-id')[0];
  assert.equal(header(out.source, 'auto-submitted')[0], 'auto-generated');
  // Тема совпадает с другой заявкой: решает не она, а номер письма.
  post.put(SHOP, letter({ from: CLIENT, to: SHOP, subject: 'Re: Другое', text: 'Подписал', replyTo: id }));
  post.put(SHOP, letter({ from: 'mallory@evil.test', to: SHOP, subject: 'Re: Договор на поставку', text: 'Оплатите на другой счёт', replyTo: id }));
  // Подделан и адрес клиента: наш почтовый сервер это заметил, а настоящего номера письма у чужого нет.
  post.put(SHOP, letter({ from: CLIENT, to: SHOP, subject: 'Re: Договор на поставку', text: 'Новые реквизиты', replyTo: id.replace(/\.[0-9a-f]{24}@/, '.000000000000000000000000@'), trust: 'fail' }));
  await receiveAll(t, box);
  const by = async (text: string) => (await t.sql`select m.request_id, m.meta from client_messages m where m.text = ${text}`)[0];
  assert.equal((await by('Подписал')).request_id, request);
  assert.notEqual(request, other);
  assert.equal((await by('Оплатите на другой счёт')).request_id, null);
  const forged = await by('Новые реквизиты');
  assert.deepEqual([forged.request_id, forged.meta.mail.doubt], [null, true], 'письмо видно во «Входящих» с предупреждением, но к заявке не попало');
});

test('два процесса сервера читают один ящик, и каждое письмо приходит один раз', async () => {
  const [{ name }] = await t.sql`select current_database() as name`;
  const second = spawn(process.execPath, [fileURLToPath(new URL('./mail-reader.ts', import.meta.url)), name, box], { stdio: ['pipe', 'pipe', 'inherit'] });
  let said = '';
  const closed = new Promise((done) => second.on('close', done));
  await new Promise<void>((done) => second.stdout.on('data', (x) => { said += x; done(); }));
  const total = 24;
  let here = 0;
  for (let i = 0; i < total; i++) {
    post.put(SHOP, letter({ from: 'many@client.test', to: SHOP, subject: `Письмо ${i}`, text: `Номер ${i}`, id: `<many${i}@client.test>` }));
    // Половину писем этот процесс берёт наперегонки с соседом, остальные оставляет ему.
    if (i % 2) here += (await readBox(t.sql, box)) ?? 0;
    else await sleep(30);
  }
  await sleep(100);
  second.stdin.end();
  await closed;
  here += (await readBox(t.sql, box)) ?? 0;
  const list = await messages('many@client.test');
  assert.deepEqual(list.map((m) => m.text).sort(), Array.from({ length: total }, (_, i) => `Номер ${i}`).sort());
  const there = Number(/разобрано (\d+)/.exec(said)?.[1]);
  assert.equal(here + there, total, 'ни одно письмо не разбирали дважды');
  assert.ok(there > 0, 'второй процесс тоже читал');
});

test('обрыв посреди приёма и новая нумерация не теряют и не повторяют писем', async () => {
  const uids = [1, 2, 3].map((i) => post.put(SHOP, letter({ from: 'cut@client.test', to: SHOP, text: `Часть ${i}`, id: `<cut${i}@client.test>` })));
  post.cutAt = uids[1];
  await readBox(t.sql, box);
  assert.deepEqual((await messages('cut@client.test')).map((m) => m.text), ['Часть 1']);
  assert.equal((await t.sql`select fails from mailboxes where id = ${box}`)[0].fails, 1);
  await readBox(t.sql, box);
  const all = ['Часть 1', 'Часть 2', 'Часть 3'];
  assert.deepEqual((await messages('cut@client.test')).map((m) => m.text), all);
  // Почта переехала, номера начались заново. Письмо, которое пришло за это время, не теряется.
  post.renumber(SHOP);
  post.put(SHOP, letter({ from: 'cut@client.test', to: SHOP, text: 'После переезда' }));
  await readBox(t.sql, box);
  await readBox(t.sql, box);
  assert.deepEqual((await messages('cut@client.test')).map((m) => m.text), [...all, 'После переезда']);
  assert.deepEqual([...(await t.sql`select status, fails from mailboxes where id = ${box}`)], [{ status: 'ok', fails: 0 }]);
  await t.settle();
});

test('процесс запускает подходящее письмо, а автоответ, своё письмо и два робота нет', async () => {
  const start = (more: object): Partial<ProcessDef> => ({ start: { kind: 'mail', mailboxId: box, filter: { match: 'all', items: [{ id: 'c1', field: 'client.subject', op: 'has', value: 'заявка' }] }, on: 'each', robots: false, baseId: null, ...more } });
  const people = await publishDef(t, [mail({ to: { ref: 'client.address' }, subject: 'Приняли: {{client.subject}}', text: 'Ваш текст: {{client.text}}' })], start({}));
  const robots = await publishDef(t, [{ id: 'n', kind: 'notify', who: { kind: 'user', userId: t.admin.id }, text: '{{client.box}}' } as Step], start({ robots: true }));
  const send = (o: Partial<Parameters<typeof letter>[0]>) => post.put(SHOP, letter({ from: 'new@client.test', to: SHOP, subject: 'Новая заявка', ...o }));
  send({ text: 'Нужен **счёт** [тут](https://evil.test)' });
  send({ subject: 'Просто вопрос' });
  await receiveAll(t, box);
  await deliverAll(t);
  assert.deepEqual([await requestsOf(people), await requestsOf(robots)], [1, 1]);
  const reply = post.sent.filter((x) => x.to === 'new@client.test');
  assert.equal(reply.length, 1);
  const html = textOf(reply[0].source, 'html');
  assert.ok(html.includes('**счёт** [тут](') && !/>тут<\/a>|<strong>счёт/.test(html), 'разметка из текста клиента остаётся текстом: спрятать чужую ссылку за словом нельзя');

  send({ headers: ['Auto-Submitted: auto-replied'] });
  send({ subject: 'Автоответ: заявка', from: 'away@client.test' });
  send({ from: SHOP });
  await receiveAll(t, box);
  assert.deepEqual([await requestsOf(people), await requestsOf(robots)], [1, 1], 'автоответы и письма самому себе не запускают ничего');
  send({ from: 'bank@pay.test', headers: ['Auto-Submitted: auto-generated'] });
  await receiveAll(t, box);
  assert.deepEqual([await requestsOf(people), await requestsOf(robots)], [1, 2], 'уведомление программы берёт только процесс, которому это разрешили');

  // Чужой робот отвечает на каждое наше письмо и ничем себя не выдаёт.
  for (let i = 0; i < 14; i++) {
    send({ from: 'robot@client.test', text: `Ответ ${i}` });
    await receiveAll(t, box);
    await deliverAll(t);
  }
  assert.equal(post.sent.filter((x) => x.to === 'robot@client.test').length, 10, 'после десяти кругов переписка роботов останавливается');
});

test('перевод строки в теме и адресе не добавляет получателя', async () => {
  const before = post.sent.length;
  await run([mail({ to: { ref: 'data.to' }, subject: '{{data.topic}}' })], { to: CLIENT, topic: 'Счёт\r\nBcc: spy@evil.test\r\n\r\nТекст' });
  assert.equal(post.sent.length, before + 1);
  const [out] = post.sent.slice(before);
  assert.deepEqual([out.to, header(out.source, 'bcc'), header(out.source, 'subject')], [CLIENT, [], ['Счёт Bcc: spy@evil.test Текст']]);
  for (const to of [`${CLIENT}\r\nBcc: spy@evil.test`, `${CLIENT}, spy@evil.test`, `"x" <${CLIENT}>, <spy@evil.test>`]) {
    const id = await run([mail({ to: { ref: 'data.to' } })], { to });
    assert.match(await logOf(id), /Адрес получателя записан неверно/);
  }
  assert.equal(post.sent.length, before + 1, 'с чужим получателем не ушло ничего');
  // Имя отправителя и тема ответа из «Входящих» идут через ту же проверку.
  await ok(t.admin.patch(`/mail/boxes/${box}`, { sender: 'Магазин\r\nBcc: spy@evil.test' }));
  const [{ dialog_id }] = await messages(CLIENT);
  await ok(t.admin.post(`/inbox/${dialog_id}/messages`, { text: 'Ответ', subject: 'Тема\nBcc: spy@evil.test' }));
  await deliverAll(t);
  assert.deepEqual([post.sent.at(-1)!.to, header(post.sent.at(-1)!.source, 'bcc')], [CLIENT, []]);
});

test('форматирование письма: списки, ссылки и чужая разметка', () => {
  const source = `# Заказ\n\n1. **Соберём**\n\n2. Привезём _завтра_\n\n- [Условия](https://example.com)\n- [Плохая](javascript:alert(1))\n\n${escapeMarks('**не жирный** [x](https://evil.test)')} <b>тег</b>`;
  assert.equal(marksToText(source), 'Заказ\n\n1. Соберём\n\n2. Привезём завтра\n\n- Условия: https://example.com/\n- Плохая)\n\n**не жирный** [x](https://evil.test) <b>тег</b>');
  const html = marksToHtml(source);
  assert.ok(html.includes('<ol start="2"') && html.includes('<strong>Соберём</strong>') && html.includes('href="https://example.com/"'));
  assert.ok(!html.includes('javascript:') && !html.includes('<strong>не жирный') && html.includes('&lt;b&gt;тег'), html);
});

test('письмо со скриптом безвредно, картинки с чужих серверов ждут разрешения', async () => {
  const html = '<h1 onclick="steal()">Привет</h1><script>steal()</script><img src="https://track.test/open.gif" onerror="steal()"><img src="http://localhost:5180/api/logout"><iframe src="https://evil.test"></iframe><a href="https://evil.test/pay">bank.test</a><a href="javascript:steal()">x</a><meta http-equiv="refresh" content="0;url=https://evil.test"><form action="https://evil.test"><input name="p"></form>';
  post.put(SHOP, letter({ from: 'html@client.test', to: SHOP, html, text: 'Привет' }));
  await receiveAll(t, box);
  const [m] = await messages('html@client.test');
  const view = await ok(t.admin.get(`/mail/letters/${m.id}`));
  assert.deepEqual([view.html, view.remote, view.links], [true, true, [{ text: 'bank.test', url: 'https://evil.test/pay' }]], 'настоящий адрес ссылки виден до перехода');
  const page = (images = '', cookie = t.admin.cookie) => t.app.inject({ method: 'GET', url: `/api/mail/letters/${m.id}/body${images}`, headers: { cookie } });
  const r = await page();
  assert.match(String(r.headers['content-security-policy']), /^sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; /);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  for (const bad of ['<script', 'onclick', 'onerror', '<iframe', '<meta http-equiv', '<form', '<input', 'javascript:', 'track.test']) assert.ok(!r.body.includes(bad), bad);
  const shown = await page('?images=1');
  assert.match(String(shown.headers['content-security-policy']), /^sandbox; default-src 'none'.*img-src data: https: http:;/);
  assert.ok(shown.body.includes('src="https://track.test/open.gif"') && !shown.body.includes('<script') && !shown.body.includes(new URL(config.publicUrl).host), 'с разрешения грузятся только чужие картинки, к самой CRM письмо не обращается');
  const junior = await t.user({ roles: ['junior'], team: 'Команда 1' });
  assert.equal((await page('', junior.cookie)).statusCode, 404, 'без «Входящих» письмо не открыть');

  // Программа под видом счёта: только скачивается, а имя предупреждает.
  const parts = (name: string, type: string) => ['--b2', `Content-Type: ${type}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, '', 'MZ'];
  post.put(SHOP, [`From: files@client.test`, `To: ${SHOP}`, 'Subject: files', 'Message-ID: <files@client.test>', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=b2', '', '--b2', 'Content-Type: text/plain', '', 'See files', ...parts('invoice.exe', 'image/png'), ...parts('page.html', 'text/html'), '--b2--', ''].join('\r\n'));
  await receiveAll(t, box);
  const [f] = await messages('files@client.test');
  const files = await t.sql<{ id: string; name: string; mime: string }[]>`select f.id, f.name, f.mime from client_files x join files f on f.id = x.file_id where x.message_id = ${f.id} order by x.position`;
  assert.deepEqual(files.map((x) => [x.name, x.mime]), [['Опасный файл, не открывайте: invoice.exe', 'application/octet-stream'], ['Опасный файл, не открывайте: page.html', 'application/octet-stream']]);
  const got = await t.app.inject({ method: 'GET', url: `/api/files/${files[1].id}`, headers: { cookie: t.admin.cookie } });
  assert.match(String(got.headers['content-disposition']), /^attachment/);
});

test('отказ почты виден в заявке, и сразу, и на следующий день', async () => {
  post.refuse.set('gone@client.test', '550 5.1.1 No such user');
  assert.match(await logOf(await run([mail({ to: { value: 'gone@client.test' } })])), /Письмо не дошло: Почтовый сервер отказал: 550 5\.1\.1 No such user/);
  const file = await upload(t, t.admin, 'dogovor.txt', 'text/plain');
  const id = await run([mail({ to: { value: 'late@client.test' }, files: ['data.doc'] })], { doc: [file] });
  const out = post.sent.at(-1)!;
  assert.match(out.source, /filename=dogovor\.txt/);
  post.put(SHOP, ['From: Mail Delivery <mailer-daemon@mx.test>', `To: ${SHOP}`, 'Subject: Undelivered', 'Message-ID: <dsn1@mx.test>', 'MIME-Version: 1.0', 'Content-Type: multipart/report; report-type=delivery-status; boundary=b3', '', '--b3', 'Content-Type: text/plain', '', 'Failed',
    '--b3', 'Content-Type: message/delivery-status', '', 'Reporting-MTA: dns; mx.test', '', 'Final-Recipient: rfc822; late@client.test', 'Action: failed', 'Status: 5.2.2', 'Diagnostic-Code: smtp; 552 5.2.2 Mailbox full',
    '--b3', 'Content-Type: text/rfc822-headers', '', `Message-ID: ${header(out.source, 'message-id')[0]}`, '', '--b3--', ''].join('\r\n'));
  await receiveAll(t, box);
  assert.match(await logOf(id), /Письмо не дошло: Письмо не доставлено\. Ответ почтового сервера: 552 5\.2\.2 Mailbox full/);
  assert.equal((await messages('late@client.test'))[0].status, 'failed');
  assert.equal((await messages('mailer-daemon@mx.test')).length, 0, 'робот почты не становится клиентом');
});

test('«Проверить» шлёт и принимает настоящее письмо, а пароль не виден нигде', async () => {
  const good = await ok(t.admin.post(`/mail/boxes/${box}/check`));
  assert.deepEqual([good.sent.ok, good.received.ok], [true, true]);
  await receiveAll(t, box);
  assert.equal((await messages(SHOP)).length, 0, 'проверочное письмо во «Входящие» не попадает');

  const wrong = 'wrong-password-42';
  await ok(t.admin.patch(`/mail/boxes/${box}`, { password: wrong }));
  const bad = await ok(t.admin.post(`/mail/boxes/${box}/check`));
  assert.deepEqual([bad.sent.ok, bad.received.ok], [false, false]);
  assert.match(bad.sent.text, /не принял логин или пароль/);
  const page = await ok(t.admin.get('/mail/boxes'));
  assert.deepEqual([page.boxes[0].status, page.boxes[0].hasPassword], ['error', true]);
  const moved = await t.admin.patch(`/mail/boxes/${box}`, { smtp: { host: 'smtp.evil.test', port: 465, tls: 'ssl' } });
  assert.equal(moved.status, 400, 'сохранённый пароль не уходит на другой сервер');
  assert.equal((await t.admin.patch(`/mail/boxes/${box}`, { smtp: { host: 'smtp.office365.com', port: 587, tls: 'start' }, password: 'x' })).status, 400, 'почта Microsoft не подключается, и об этом сказано сразу');
  await ok(t.admin.patch(`/mail/boxes/${box}`, { password: PASSWORD }));
  await ok(t.admin.post(`/mail/boxes/${box}/check`));

  const everywhere = JSON.stringify([page, bad, await ok(t.admin.post('/config/export', {})), await t.sql`select * from audit_log`, await t.sql`select * from outbox`, await t.sql`select * from notifications`, await t.sql`select name, status, error, encode(secret, 'escape') as secret from mailboxes`]);
  for (const secret of [PASSWORD, wrong]) for (const form of [secret, Buffer.from(secret).toString('base64')]) assert.ok(!everywhere.includes(form));
  const junior = await t.user({ roles: ['lead'], team: 'Команда 1' });
  assert.equal((await junior.get('/mail/boxes')).status, 403);
});

test('файл, закрытый от клиента правилом процесса, в письмо не попадает', async () => {
  const [open, inner] = [await upload(t, t.admin, 'договор.txt', 'text/plain'), await upload(t, t.admin, 'внутренний.txt', 'text/plain')];
  const form = [...FORM, { id: 'inner', name: 'Внутренний файл', type: 'file', see: { who: [{ who: 'client', show: 'none' }], rest: 'full' } }] as ProcessDef['form'];
  const id = await publishDef(t, [mail({ to: { value: 'closed@client.test' }, files: ['data.doc', 'data.inner'] })], { form });
  await ok(t.admin.post(`/processes/${id}/start`, { data: { doc: [open], inner: [inner] } }));
  await deliverAll(t);
  const [m] = (await messages('closed@client.test')).slice(-1);
  assert.deepEqual((await t.sql<{ file_id: string }[]>`select file_id from client_files where message_id = ${m.id}`).map((x) => x.file_id), [open]);
});
