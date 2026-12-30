// Приёмка, пункты 26 и 27. Клиент пишет по почте, в Телеграм и из кабинета, сотрудники обсуждают его между собой.
// Упомянутый узнаёт сразу, посторонний не находит ничего, а клиент не получает внутреннее ни одним каналом. Письмо клиента и ответ на него живут в одной заявке.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NO_PROCESS } from '@crm/shared/rights';
import { crawl, routes } from './guard-kit.ts';
import { addBox, deliverAll, header, letter, mailServer, receiveAll, textOf, type Post } from './mail-kit.ts';
import { enter, fakeSender, forgetLimits, kit, ok, step, testApp, type Browser, type TestApp } from './portal-kit.ts';
import { publishDef, upload } from './talk-kit.ts';
import { calm, connect, Phone, telegram, type FakeBot, type Telegram } from './telegram-kit.ts';
import type { Client } from './helpers.ts';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
let post: Post;
let box: string;
let tg: Telegram;
let shop: FakeBot;
let vera: Client;
let stranger: Client;
const SHOP = 'shop@crm.test';
const CLIENT = 'anna@example.com';
const INNER = 'внутренне-9137: клиент торгуется, ниже 90 не опускаться';
const FILE = 'себестоимость-9137.png';
const MARKS = ['внутренне-9137', 'себестоимость-9137'];
const notes = (who: Client) => t.sql<{ text: string; kind: string; link: string }[]>`select text, kind, link from notifications where user_id = ${who.id} order by created_at, id`;

before(async () => {
  t = await testApp();
  fakeSender('email', 'email');
  post = await mailServer();
  box = await addBox(t, post, SHOP);
  tg = await telegram();
  shop = tg.bot(8002, 'shop_bot');
  await connect(t, shop, { name: 'Магазин', kind: 'client' });
  k = await kit(t);
  await k.save();
  await k.invite(k.anna);
  await ok(t.admin.put('/inbox/settings', { baseId: k.base.id, phoneField: k.base.f.Телефон, emailField: k.base.f.Почта, assign: { mode: 'manual' } }));
  // Роль Веры следит за всеми заявками, у постороннего такого права нет.
  const roleId = await t.id('roles', 'tester');
  await ok(t.admin.put('/grants', { roleId, object: 'process', objectId: k.process, rights: { ...NO_PROCESS, watch: 'all' } }));
  vera = await t.user({ roles: ['tester'], team: 'Команда 2', name: 'Вера Следящая' });
  stranger = await t.user({ roles: ['sales'], team: 'Команда 3', name: 'Пётр Посторонний' });
});
after(async () => {
  await t.close();
  await tg.close();
  await post.close();
});
const settle = async () => { await deliverAll(t); await calm(t, tg); };
/** Всё, что ушло клиенту хоть куда-нибудь. */
const toClient = async (b: Browser): Promise<string> => {
  const out: string[] = [...post.sent.map((x) => `${x.source}\n${textOf(x.source)}\n${textOf(x.source, 'html')}\n${header(x.source, 'subject')}`), ...shop.calls.map((c) => JSON.stringify(c.params))];
  const ids = new Set<string>();
  for (const table of ['requests', 'tasks', 'client_messages', 'talk_messages', 'dialogs', 'files']) for (const x of await t.sql<{ id: string }[]>`select id from ${t.sql(table)}`) ids.add(x.id);
  for (const r of routes(t).filter((x) => x.method === 'GET' && x.url.startsWith('/portal/'))) {
    for (const id of r.url.includes(':') ? ids : ['']) {
      forgetLimits();
      const x = await b.get(r.url.replace(':id', id));
      out.push(typeof x.body === 'string' ? x.body : JSON.stringify(x.body));
    }
  }
  for (const id of ids) out.push(JSON.stringify((await b.get(`/portal/messages?request=${id}`)).body));
  return out.join('\n');
};

test('26: упомянутый узнаёт, посторонний не видит ни слова, ни файла, клиент не получает внутреннее ни почтой, ни в Телеграме, ни в кабинете', async () => {
  const anna = await enter(t, CLIENT);
  const { id } = await ok(anna.post(`/portal/processes/${k.process}`, { data: { what: 'Не греет' } }));
  await ok(anna.post('/portal/messages', { request: id, text: 'Сколько будет стоить?' }));
  await settle();

  const file = await upload(t, k.master, FILE, 'image/png');
  const said = await ok(k.master.post(`/talk/requests/${id}`, { text: `@Вера Следящая, ${INNER}. @Пётр Посторонний тоже`, files: [file] }));
  await settle();
  assert.deepEqual(said.missed, ['Пётр Посторонний'], 'автор видит, кого упомянуть не вышло');

  // Упомянутая: уведомление ведёт прямо к сообщению, текст и файл открываются.
  const [note] = (await notes(vera)).filter((n) => n.kind === 'mention');
  assert.ok(note && note.link.includes(id), JSON.stringify(await notes(vera)));
  const seen = await ok(vera.get(`/talk/requests/${id}`));
  assert.ok(JSON.stringify(seen).includes(INNER) && JSON.stringify(seen).includes(FILE));
  assert.equal((await vera.get(`/files/${file}`)).status, 200);

  // Посторонний: каждый адрес чтения с каждым номером, который есть в системе, поиск и уведомления.
  const walked = await crawl(t, stranger, [...MARKS, INNER]);
  assert.ok(walked.opened > 40, `открылось ${walked.opened}`);
  assert.deepEqual(walked.found, []);
  for (const q of MARKS) assert.deepEqual(await ok(stranger.get(`/search?q=${encodeURIComponent(q)}`)), []);
  for (const call of [() => stranger.get(`/talk/requests/${id}`), () => stranger.get(`/files/${file}`), () => stranger.post(`/talk/requests/${id}`, { text: 'можно?' }), () => stranger.post('/inbox/request/' + id, { text: 'клиенту' })]) assert.ok([403, 404].includes((await call()).status));
  assert.equal((await notes(stranger)).length, 0, 'и в уведомлениях о заявке ничего нет');

  // Тот же клиент подключил все три канала. Ему отвечают в каждом, а внутреннее остаётся внутри.
  post.put(SHOP, letter({ from: `Анна <${CLIENT}>`, to: SHOP, subject: 'Чайник', text: 'И ещё письмом' }));
  await receiveAll(t, box);
  const phone = new Phone(shop, 700, { first_name: 'Анна', language_code: 'ru' });
  phone.say('А в Телеграме вы есть?');
  await settle();
  const dialogs = (await ok(t.admin.get('/inbox?scope=all'))).items as { id: string }[];
  for (const d of dialogs) await ok(t.admin.post(`/inbox/${d.id}/messages`, { text: 'Девяносто пять' }));
  await ok(t.admin.post(`/inbox/request/${id}`, { text: 'Смотрим, ответим к вечеру' }));
  // Внутренний файл клиенту не прикрепить и по ошибке.
  for (const d of dialogs) assert.equal((await t.admin.post(`/inbox/${d.id}/messages`, { text: 'Вот', files: [file] })).status, 400);
  assert.equal((await t.admin.post(`/inbox/request/${id}`, { text: 'Вот', files: [file] })).status, 400);
  await settle();
  const all = await toClient(anna);
  assert.ok(post.sent.some((x) => x.to === CLIENT && textOf(x.source).includes('Девяносто пять')), 'письмо с ответом ушло');
  assert.ok(phone.got.some((c) => c.params.text === 'Девяносто пять'), 'в Телеграм ответ ушёл');
  assert.ok(all.includes('Смотрим, ответим к вечеру'), 'и в кабинете ответ есть');
  for (const w of [...MARKS, 'Вера Следящая', 'торгуется']) assert.ok(!all.includes(w), `клиент получил «${w}»: ${all.slice(Math.max(0, all.indexOf(w) - 200), all.indexOf(w) + 100)}`);
});

test('27: письмо создаёт диалог, из него заводят заявку, и переписка по каждой заявке идёт в ней самой', async () => {
  const who = 'boris@example.com';
  // Сотрудник заводит заявку прямо из письма. У клиента их две одновременно: путаница между ними и есть главный риск.
  const process = await publishDef(t, [step('task', { id: 'work', who: { kind: 'user', userId: k.master.id }, action: 'чинит', form: [] })], { form: [{ id: 'what', name: 'Что сломалось', type: 'text' }] as never, title: '{{data.what}}' });
  const write = async (o: { subject: string; text: string; replyTo?: string; id?: string }) => { post.put(SHOP, letter({ from: `Борис <${who}>`, to: SHOP, ...o })); await receiveAll(t, box); await settle(); };
  const dialogOf = async (text: string) => (await t.sql<{ dialog_id: string; request_id: string | null }[]>`select dialog_id, request_id from client_messages where text = ${text}`)[0];
  const lastTo = () => post.sent.filter((x) => x.to === who).at(-1)!;

  await write({ subject: 'Сломался утюг', text: 'Не включается', id: '<iron@example.com>' });
  const { dialog_id: dialog, request_id: none } = await dialogOf('Не включается');
  assert.equal(none, null);
  const seen = await ok(t.admin.get(`/inbox/${dialog}`));
  assert.deepEqual([seen.name ?? seen.messages[0].text, seen.messages[0].mail.subject], [seen.name ?? 'Не включается', 'Сломался утюг']);
  await ok(t.admin.post(`/inbox/${dialog}/take`));
  const start = async (what: string) => (await ok(t.admin.post(`/inbox/${dialog}/requests`, { processId: process, data: { what } }))).requestId as string;
  const iron = await start('Утюг');
  await ok(t.admin.post(`/inbox/request/${iron}`, { text: 'Утюг приняли' }));
  await settle();
  const first = lastTo();
  assert.deepEqual([header(first.source, 'in-reply-to'), textOf(first.source).includes('Утюг приняли')], [['<iron@example.com>'], true], 'ответ продолжает ту же цепочку писем');

  const lamp = await start('Лампа');
  await ok(t.admin.post(`/inbox/request/${lamp}`, { text: 'Лампу тоже приняли' }));
  await settle();
  const second = lastTo();

  // Клиент отвечает на оба письма в обратном порядке и с одинаковой темой.
  await write({ subject: 'Re: Сломался утюг', text: 'Про лампу: можно быстрее?', replyTo: header(second.source, 'message-id')[0] });
  await write({ subject: 'Re: Сломался утюг', text: 'Про утюг: не спешите', replyTo: header(first.source, 'message-id')[0] });
  assert.deepEqual([(await dialogOf('Про лампу: можно быстрее?')).request_id, (await dialogOf('Про утюг: не спешите')).request_id], [lamp, iron]);
  assert.equal((await dialogOf('Про утюг: не спешите')).dialog_id, dialog, 'диалог с клиентом один');

  // Так это видит мастер: ему открыта только заявка, а не вся история клиента. Кому открыт сам диалог, тот читает её целиком.
  const talk = async (id: string) => (await ok(k.master.get(`/inbox/request/${id}`))).messages.map((m: { text: string }) => m.text);
  assert.ok((await talk(iron)).includes('Про утюг: не спешите') && !(await talk(iron)).includes('Про лампу: можно быстрее?'));
  assert.ok((await talk(lamp)).includes('Про лампу: можно быстрее?') && !(await talk(lamp)).includes('Про утюг: не спешите'));
  assert.ok((await notes(t.admin)).some((n) => n.link.includes(iron) || n.link.includes(dialog)), 'ответственный узнал об ответе');
});
