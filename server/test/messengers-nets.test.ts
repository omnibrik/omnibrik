// Мосты разных сетей рядом и то, чего у WhatsApp нет: вход по шагам, аккаунт без телефона, уборка чужих людей. Вторая сеть пробная: её описание есть только здесь.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { phrase } from '@crm/shared/i18n';
import { AGREEMENTS, type LoginView, type MessengersPage, type NumberView } from '@crm/shared/messengers';
import type { ChannelsPage, DialogDetail } from '@crm/shared/talk';
import { databaseUrl, root } from '../src/config.ts';
import { hold } from '../src/core/bus.ts';
import { connect, migrate, migrationFiles } from '../src/db.ts';
import { command } from '../src/modules/messengers/bridge.ts';
import { patience } from '../src/modules/messengers/login.ts';
import { NETS, type Net } from '../src/modules/messengers/nets/index.ts';
import { wa } from '../src/modules/messengers/nets/wa.ts';
import { forgetIdle } from '../src/modules/messengers/people.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import type { Client } from './helpers.ts';
import { connectNumber, enter, FakeBridge, ghostOf, numberView, roomOf, until, userOf } from './messengers-kit.ts';

// ——— Пробная сеть: аккаунт это внутренний номер, людей знают и по @имени, после кода бывает пароль ———

const IDS = 'com.beeper.bridge.identifiers';
const idsOf = (p: Record<string, unknown> | null | undefined): string[] => (Array.isArray(p?.[IDS]) ? (p[IDS] as unknown[]).map(String) : []);
let official = '';
const other: Net = {
  ...wa, id: 'x', channel: 'x_bridge', bot: '@twitterbot:crm.local', ghost: /^@twitter_[0-9]+:crm\.local$/,
  face: { ...wa.face, name: 'Икс', firstBy: ['nick', 'phone'] },
  peerOf: (chat) => `@twitter_${chat.replace(/^user:/, '')}:crm.local`, chatOf: (peer) => { const m = /^@twitter_(\d+):/.exec(peer); return m ? `user:${m[1]}` : ''; },
  chatOfPhone: () => '', phoneOf: () => '', whom: (a) => a.replace(/^phone:/, '+').replace(/^nick:/, '@'),
  unwanted: (x) => (!x.direct || !x.chat.startsWith('user:') ? 'group' : x.chat === `user:${x.own}` ? 'self' : x.chat === 'user:777' ? 'service' : null),
  nicks: true, contacts: 'bridge', lives: [], loginLife: 9.5 * 60_000, strange: 'unsupported', codes: {},
  person: (p) => { const ids = idsOf(p); const name = String(p?.displayname ?? ''); return { name: name === '-' ? '' : name, phone: ids.find((x) => x.startsWith('tel:'))?.replace(/\D/g, '') ?? '', nick: ids.find((x) => x.startsWith('twitter:'))?.slice(8) ?? '', bot: false }; },
  form: (x, base) => (String(x.step_id).endsWith('.incorrect') ? { ...base, wrong: phrase('Пароль не подошёл') } : base),
  self: (l) => ({ phone: String(l.profile?.phone ?? '').replace(/\D/g, ''), name: String(l.profile?.name ?? ''), nick: String(l.profile?.username ?? '') }),
  taken: async (_tx, own) => (own === official ? phrase('Уже подключён официально') : null),
  words: { ...wa.words, own: () => 'Аккаунт', silent: () => ({ why: phrase('Сервис не прислал код. Сверьте ключи'), fix: 'keys' }) },
};
NETS.push(other);
AGREEMENTS.x_bridge = { ...AGREEMENTS.telegram_bridge };

const ONE = '70000000001';
const SHOP = '5550001';
const a = new FakeBridge();
const x = new FakeBridge(undefined, 'x');
let w: World;
let one = '';
let shop = '';
/** Всё, что сервер сказал в журнал за эту проверку. */
const said: string[] = [];
const loud = { error: console.error, log: console.log, warn: console.warn };
before(async () => {
  for (const k of ['error', 'log', 'warn'] as const) console[k] = (...list: unknown[]) => void said.push(list.map(String).join(' '));
  a.install();
  x.install(a);
  await a.start();
  await x.start();
  w = await world();
  await settle(w.t);
});
after(async () => {
  Object.assign(console, loud);
  await w?.t.close();
  await x.remove();
  await a.remove();
});

const chatWa = (n: number) => `7703555${1000 + n}@s.whatsapp.net`;
const people = async (like = ''): Promise<string[]> => (await w.t.sql<{ id: string }[]>`select id from messenger_people where id like ${`${like}%`} order by id`).map((p) => p.id);
const talk = async (channel: string, address: string) => (await w.t.sql`select c.id, c.dialog_id, c.name, c.label, c.phone from contacts c where channel = ${channel} and address = ${address}`)[0];
const login = async (id: string, who: Client = w.t.admin): Promise<LoginView> => (await ok<NumberView>(who.get(`/messengers/${id}`))).login!;
const step = (id: string, name: string) => until(w.t, async () => { const l = await login(id); return l.step === name && l; });
const answer = (id: string, body: object, who: Client = w.t.admin) => who.post(`/messengers/${id}/login/step`, body);
const PASSWORD = 'fi.mau.twitter.login.password';
/** Новое подключение пробной сети, где человек уже навёл камеру. */
async function scanned(name: string, own: string): Promise<string> {
  const { id } = await ok<{ id: string }>(w.t.admin.post('/channels/accounts', { channel: 'x_bridge', name, data: { calls: 'wait', vanish: 'wipe' } }));
  await begin(id, own);
  return id;
}
async function begin(id: string, own: string): Promise<void> {
  await ok(w.t.admin.post(`/messengers/${id}/login`, { agree: 1 }));
  await until(w.t, async () => (await login(id)).qr && x.waiting());
  x.scan(own);
}
const drop = (id: string) => ok(w.t.admin.del(`/channels/accounts/${id}`));

test('две сети сразу: у каждой свой сокет, сообщения, имена и ответы не путаются', async () => {
  const { t } = w;
  one = await connectNumber(t, a, 'WhatsApp', ONE);
  x.self = { name: 'Магазин', username: 'shop' };
  shop = await connectNumber(t, x, 'Икс', SHOP);
  for (const net of ['wa', 'x']) assert.equal(await hold(t.sql, `messengers:${net}`), null, `замок сети ${net} занят её сокетом`);
  const list = (await ok<MessengersPage>(t.admin.get('/messengers'))).numbers;
  assert.deepEqual(list.map((n) => [n.net, n.state, n.phone, n.name, n.nick]), [['wa', 'on', `+${ONE}`, undefined, undefined], ['x', 'on', '', 'Магазин', 'shop']]);

  await Promise.all([a.says(ONE, { chat: chatWa(1), name: 'Айгерим', text: 'Из первой' }), x.says(SHOP, { chat: 'user:9001', name: 'Борис', nick: 'Boris_K', text: 'Из второй' })]);
  const [first, second] = [(await talk('whatsapp_bridge', chatWa(1)))!, (await talk('x_bridge', 'user:9001'))!];
  assert.deepEqual([first.name, first.label, first.phone], ['Айгерим', `+${chatWa(1).split('@')[0]}`, chatWa(1).split('@')[0]]);
  assert.deepEqual([second.name, second.label, second.phone], ['Борис', '@Boris_K', null]);
  for (const [b, d] of [[a, first], [x, second]] as const) {
    const was = b.got.length;
    await ok(t.admin.post(`/inbox/${d.dialog_id}/messages`, { text: 'Отвечаем' }));
    await until(t, async () => b.got.length > was);
  }
  assert.deepEqual([a.got.at(-1)!.room_id, x.got.at(-1)!.room_id], [roomOf(chatWa(1), ONE), roomOf('user:9001', SHOP)]);
  // Чужая комната и чужое имя мосту не открываются.
  assert.equal((await a.ask('PUT', `/_matrix/client/v3/rooms/${encodeURIComponent(roomOf('user:9001', SHOP))}/send/m.room.message/alien`, { msgtype: 'm.text', body: 'Не туда' }, a.ghost(chatWa(1)), { tries: 0 })).status, 404);
  assert.notEqual((await a.ask('POST', '/_matrix/client/v3/register', { username: 'twitter_9001' }, a.bot, { tries: 0 })).status, 200);
});

test('запрет знает только свой мост, и ответы мостов на команды не путаются', async () => {
  const { t } = w;
  const family = '120363000000000009@g.us';
  await Promise.all([a.happen(ONE, { chat: family, group: 'Семья', admins: [chatWa(60)], text: 'Кто купит хлеб?' }), x.happen(SHOP, { chat: 'group:77', group: 'Соседи', admins: ['user:8800'], text: 'Свет дали?' })]);
  assert.deepEqual([[...a.filter], [...x.filter]], [[`${family} ${ONE}`], [`group:77 ${SHOP}`]], 'запрет дошёл раньше отказа');
  assert.deepEqual([await people(a.ghost(chatWa(60))), await people(x.ghost('user:8800'))], [[], []], 'администраторы группы названы правами, приглашённых мост не присылает');
  // Одна и та же команда двум мостам разом, вперемешку с теми, ответа на которые никто не ждёт.
  const [p, q, r] = [command(a.door, 'filter deny 1@s.whatsapp.net 7', '1@s.whatsapp.net', 3000), command(x.door, 'filter deny user:1 7', 'user:1', 3000), command(a.door, 'filter deny 11@s.whatsapp.net 7', '11@s.whatsapp.net')];
  assert.deepEqual([await p, await q, await r], ['Added `1@s.whatsapp.net` (receiver: `7`) to deny list', 'Added `user:1` (receiver: `7`) to deny list', null]);
  assert.match((await command(x.door, 'filter deny user:1 7', 'user:1', 3000))!, /already on the deny list/);
  assert.equal(await command(x.door, 'filter deny user:1 7', 'user:2', 200), null, 'ответ о другом чате не подходит');
  // Служба получает запреты каждой сети отдельно.
  await ok(t.admin.post(`/messengers/${shop}/personal`, { nicks: ['@Anna_B'], phones: ['https://t.me/Carl', '+1 202 555 0177'] }));
  await until(t, async () => x.needs().deny.length > 0 && a.needs().deny.length > 0, 40_000);
  assert.deepEqual([a.needs().deny, x.needs().deny], [[{ chat: family, receiver: ONE }], [{ chat: 'group:77', receiver: SHOP }]]);
  assert.deepEqual([a.needs().numbers, x.needs().numbers], [1, 1]);
  assert.equal((await t.admin.post(`/messengers/${one}/personal`, { phones: ['@Anna_B'] })).status, 400, 'у WhatsApp @имён нет');
});

test('«Личное» по @имени и по телефону, которого нет в номере чата', async () => {
  const { t } = w;
  const list = await ok<{ nick?: string; phone: string }[]>(t.admin.get(`/messengers/${shop}/personal`));
  assert.deepEqual(list.map((p) => p.nick ?? p.phone).sort(), ['+12025550177', 'anna_b', 'carl']);
  for (const [chat, who] of [['user:31', { name: 'Анна', nick: 'anna_B' }], ['user:32', { name: 'Без ника', phone: '12025550177' }]] as const) {
    assert.equal((await x.happen(SHOP, { chat, ...who, text: 'Секрет семьи' })).status, 403);
    assert.ok(x.filter.has(`${chat} ${SHOP}`));
    assert.equal(await talk('x_bridge', chat), undefined);
  }
  assert.equal((await t.sql`select 1 from client_messages where text = 'Секрет семьи'`).length, 0);
  // Уже писал, а теперь его убрали по имени: сначала вопрос, что делать с перепиской.
  const known = await ok(t.admin.post(`/messengers/${shop}/personal`, { nicks: ['boris_k'] }));
  assert.deepEqual([known.added, known.known.map((k: { name: string }) => k.name)], [0, ['Борис']]);
});

test('написать первым можно по @имени, а тот, кто уже писал, остаётся в своём диалоге', async () => {
  const { t } = w;
  const nick = (await ok(t.admin.post(`/bases/${w.clients}/fields`, { name: 'Ник', type: 'text' }))).id;
  await ok(t.admin.put('/inbox/settings', { baseId: w.clients, phoneField: w.F.phone, emailField: w.F.email, nickField: nick, assign: { mode: 'manual' } }));
  await ok(t.admin.patch(`/channels/accounts/${shop}`, { first: true }));
  const row = (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Денис', [w.F.phone]: '+12025550188', [nick]: '@denis_t' } }))).row.id;
  const ways = (await ok(t.admin.get(`/rows/${row}/contact`))).channels.filter((c: { id: string }) => c.id === 'x_bridge');
  assert.deepEqual(ways.map((c: { account: string }) => c.account), [shop], 'адресов два, а канал один');
  // Пишем по @имени: чат находит сам мост.
  await x.meet('user:44', { name: 'Денис', nick: 'Denis_T' });
  const { dialogId } = await ok<{ dialogId: string }>(t.admin.post(`/rows/${row}/contact`, { channel: 'x_bridge', account: shop, text: 'Здравствуйте' }));
  await until(t, async () => x.got.some((e) => e.room_id === roomOf('user:44', SHOP) && e.content?.body === 'Здравствуйте'));
  assert.ok(x.asked.some((p) => p.endsWith(`/create_dm/${encodeURIComponent('@denis_t')}`)));
  const c = await until(t, async () => talk('x_bridge', 'user:44'));
  assert.deepEqual([c.dialog_id, c.label], [dialogId, '@Denis_T']);
  // Бориса записали позже, чем он написал: его диалог находится по @имени.
  const boris = (await ok(t.admin.post(`/bases/${w.clients}/rows`, { data: { [w.F.name]: 'Борис', [nick]: '@boris_k' } }))).row.id;
  assert.equal((await ok<{ dialogId: string }>(t.admin.post(`/rows/${boris}/contact`, { channel: 'x_bridge', account: shop, text: 'Снова мы' }))).dialogId, (await talk('x_bridge', 'user:9001'))!.dialog_id);
});

test('один мост стоит, второй работает', async () => {
  const { t } = w;
  await x.stop();
  await a.says(ONE, { chat: chatWa(2), name: 'Вторая', text: 'Связь есть' });
  const stood = (await talk('x_bridge', 'user:9001'))!;
  await ok(t.admin.post(`/inbox/${stood.dialog_id}/messages`, { text: 'Подождёт' }));
  await settle(t);
  const list = (await ok<MessengersPage>(t.admin.get('/messengers'))).numbers;
  assert.deepEqual(list.map((n) => [n.net, n.state]), [['wa', 'on'], ['x', 'down']]);
  await ok(t.admin.post(`/inbox/${(await talk('whatsapp_bridge', chatWa(2)))!.dialog_id}/messages`, { text: 'Отвечаем сразу' }));
  await until(t, async () => a.got.some((e) => e.content?.body === 'Отвечаем сразу'));
  assert.ok(!x.got.some((e) => e.content?.body === 'Подождёт'));
  await x.start();
  await until(t, async () => x.got.some((e) => e.content?.body === 'Подождёт'), 30_000);
});

// ——— Вход по шагам ———

test('вход с паролем: неверный спрашивают снова, пустой не отправляют, а сам пароль нигде не остаётся', async () => {
  const { t } = w;
  const secret = 'Верный-Ж7-секрет';
  const wrong = 'Ошибочный-Щ3-секрет';
  x.questions = [{ password: secret }];
  const id = await scanned('С паролем', '5550010');
  const l = await step(id, 'form');
  assert.deepEqual([l.qr, l.form!.fields.map((f) => [f.id, f.kind]), l.form!.wrong, l.form!.back, l.fix], [undefined, [[PASSWORD, 'password']], undefined, undefined, undefined]);
  assert.match(l.key!, /^bls_/);
  assert.ok(Date.parse(l.ends!) - Date.parse(l.startedAt) === other.loginLife);
  // Мост рассказал о связи раньше, чем вход закончился: выводить этот аккаунт рано.
  x.logins.set(userOf(id), { phone: '5550010', state: 'CONNECTED' });
  const outs = x.asked.filter((p) => p.includes('/logout/')).length;
  await x.tell(userOf(id), 'CONNECTED');
  await settle(t);
  assert.equal(x.asked.filter((p) => p.includes('/logout/')).length, outs);
  x.logins.delete(userOf(id));

  for (const values of [undefined, {}, { [PASSWORD]: '   ' }]) {
    const no = await answer(id, { key: l.key, values });
    assert.deepEqual([no.status, Object.keys(no.body.error.fields)], [400, [PASSWORD]]);
  }
  assert.deepEqual(x.answers, [], 'от пустого ответа мост бросил бы весь вход');
  let key = l.key!;
  for (let n = 0; n < 3; n++) {
    const r = await ok<NumberView>(answer(id, { key, values: { [PASSWORD]: wrong } }));
    assert.deepEqual([r.login!.step, r.login!.form!.wrong], ['form', 'Пароль не подошёл']);
    assert.notEqual(r.login!.key, key, 'у каждой попытки своя метка');
    assert.equal((await answer(id, { key, values: { [PASSWORD]: secret } })).status, 409, 'с прежней меткой ответ уже не примут');
    key = r.login!.key!;
  }
  const done = await ok<NumberView>(answer(id, { key, values: { [PASSWORD]: secret } }));
  assert.deepEqual([done.state, done.login!.step, done.nick, done.login!.key, done.login!.form], ['on', 'done', 'shop', undefined, undefined]);
  assert.equal(x.answers.length, 4);

  await settle(t);
  const tables = (await t.sql<{ name: string }[]>`select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname not in ('pg_catalog', 'information_schema')`).map((r) => r.name);
  for (const word of [secret, wrong]) {
    for (const name of tables) assert.equal((await t.sql.unsafe(`select 1 from ${name} r where r::text like '%${word}%' limit 1`)).length, 0, name);
    assert.ok(!said.some((s) => s.includes(word)), 'пароль попал в журнал');
  }
  await drop(id);
});

test('двойной щелчок отправляет пароль один раз, а второй администратор видит только, кто входит', async () => {
  const { t } = w;
  const boss = await t.user({ roles: ['admin'], name: 'Второй' });
  x.questions = [{ password: 'один' }];
  x.answers = [];
  const id = await scanned('Двойной щелчок', '5550011');
  const { key } = await step(id, 'form');
  const theirs = await login(id, boss);
  assert.deepEqual([theirs.step, theirs.by, theirs.key, theirs.form], ['form', t.admin.id, undefined, undefined]);
  const no = await answer(id, { key, values: { [PASSWORD]: 'один' } }, boss);
  assert.deepEqual([no.status, no.body.error.message], [409, 'Этот шаг уже прошёл']);
  assert.equal((await answer(id, { key, values: { [PASSWORD]: 'один' } }, w.seller)).status, 403);
  let go = () => {};
  x.think = new Promise<void>((done) => { go = done; });
  const first = answer(id, { key, values: { [PASSWORD]: 'один' } });
  await until(t, async () => (await login(id)).step === 'sending');
  assert.equal((await answer(id, { key, values: { [PASSWORD]: 'один' } })).status, 409);
  go();
  x.think = null;
  assert.equal((await ok<NumberView>(first)).login!.step, 'done');
  assert.equal(x.answers.length, 1);
  await drop(id);
});

test('подтверждение на телефоне, код для сверки и «выбрать другой способ»', async () => {
  const { t } = w;
  x.questions = [{ wait: 'nothing' }, { wait: 'code', code: '42', back: true }];
  x.answers = [];
  const id = await scanned('Подтверждение', '5550012');
  const quiet = await step(id, 'wait');
  assert.deepEqual([quiet.wait!.text, quiet.wait!.code, quiet.wait!.back], ['Подтвердите вход на телефоне', undefined, undefined]);
  assert.equal((await answer(id, { key: quiet.key, back: true })).status, 409, 'вернуться мост не разрешил');
  await until(t, async () => x.waiting());
  x.confirm();
  const code = await until(t, async () => { const l = await login(id); return l.wait?.code && l; });
  assert.deepEqual([code.step, code.wait!.code, code.wait!.back], ['wait', '42', true]);
  await until(t, async () => x.waiting());
  const back = (await ok<NumberView>(answer(id, { key: code.key, back: true }))).login!;
  assert.deepEqual([back.step, back.form!.fields[0].kind, back.form!.fields[0].options!.map((o) => o.id)], ['form', 'select', ['SMS', 'App']]);
  await settle(t);
  assert.equal((await login(id)).step, 'form', 'прежнее ожидание оборвали сами: это не неудача');
  assert.equal((await answer(id, { key: back.key, values: { way: 'Почта' } })).status, 400, 'такого выбора не было');
  assert.equal((await ok<NumberView>(answer(id, { key: back.key, values: { way: 'App' } }))).login!.step, 'done');
  await drop(id);
  // После ответа человека мост снова ждёт телефона: дальше ведёт тот, у кого сокет.
  x.questions = [{ password: 'два' }, { wait: 'nothing' }];
  const next = await scanned('Пароль и телефон', '5550013');
  const { key } = await step(next, 'form');
  assert.equal((await ok<NumberView>(answer(next, { key, values: { [PASSWORD]: 'два' } }))).login!.step, 'wait');
  await until(t, async () => x.waiting());
  x.confirm();
  await step(next, 'done');
  await drop(next);
});

test('остановить можно на любом шаге: в мосте не остаётся ни входа, ни аккаунта', async () => {
  const { t } = w;
  const cancels = () => x.asked.filter((p) => p.includes('/login/cancel/')).length;
  for (const [name, questions] of [['form', [{ password: 'три' }]], ['wait', [{ wait: 'nothing' as const }]]] as const) {
    x.questions = [...questions];
    const id = await scanned(`Остановка ${name}`, '5550014');
    await step(id, name);
    const was = cancels();
    await ok(t.admin.del(`/messengers/${id}/login`));
    assert.equal((await login(id)).step, 'canceled');
    await until(t, async () => cancels() > was);
    assert.deepEqual([x.logins.has(userOf(id)), x.waiting()], [false, false]);
    await drop(id);
  }
  // Остановили, пока мост проверял пароль, а он успел войти.
  x.questions = [{ password: 'три' }];
  const id = await scanned('Остановка на проверке', '5550015');
  const { key } = await step(id, 'form');
  let go = () => {};
  x.early = async () => { x.early = null; await new Promise<void>((done) => { go = done; }); };
  const sent = answer(id, { key, values: { [PASSWORD]: 'три' } });
  await until(t, async () => x.logins.has(userOf(id)));
  await ok(t.admin.del(`/messengers/${id}/login`));
  go();
  assert.equal((await ok<NumberView>(sent)).login!.step, 'canceled');
  await until(t, async () => !x.logins.has(userOf(id)));
  assert.equal((await numberView(t, id)).state, 'new');
  await drop(id);
});

test('процесс умер посреди входа: пароль можно вписать и дальше, а потерянный ответ не оставляет аккаунта в мосте', async () => {
  const { t } = w;
  x.questions = [{ password: 'четыре' }];
  const id = await scanned('Перезапуск', '5550016');
  const { key } = await step(id, 'form');
  // На вопросе вход никто не держит: перезапуск ему не мешает, нужен только тот же вход в мосте.
  await settle(t);
  assert.equal((await login(id)).step, 'form');
  // Ответ ушёл, а процесса, который его отправил, больше нет.
  const set = (more: object) => t.sql`update messenger_accounts set login = login || ${t.sql.json(more as never)} where account_id = ${id}`;
  await set({ step: 'sending', sentAt: new Date().toISOString() });
  await settle(t);
  assert.equal((await login(id)).step, 'sending', 'мост ещё может ответить');
  x.logins.set(userOf(id), { phone: '5550016', state: 'CONNECTED' });
  await set({ sentAt: new Date(Date.now() - 80_000).toISOString() });
  const late = await step(id, 'expired');
  assert.equal(late.why, 'Время входа вышло. Начните заново');
  await until(t, async () => !x.logins.has(userOf(id)));
  assert.equal((await answer(id, { key, values: { [PASSWORD]: 'четыре' } })).status, 409);
  // Время вышло, пока человек искал пароль: войти мост не мог, и выводить некого.
  await begin(id, '5550016');
  await step(id, 'form');
  const outs = x.asked.filter((p) => p.includes('/logout/')).length;
  await t.sql`update messenger_accounts set login = login || ${t.sql.json({ startedAt: new Date(Date.now() - other.loginLife - 1000).toISOString() } as never)} where account_id = ${id}`;
  await step(id, 'expired');
  assert.equal(x.asked.filter((p) => p.includes('/logout/')).length, outs);
  // Мост забыл этот вход: его перезапускали.
  await begin(id, '5550016');
  const again = await step(id, 'form');
  await x.stop();
  await x.start();
  const gone = await ok<NumberView>(answer(id, { key: again.key, values: { [PASSWORD]: 'четыре' } }));
  assert.deepEqual([gone.login!.step, gone.login!.why], ['expired', 'Время входа вышло. Начните заново']);
  await drop(id);
});

test('код не пришёл, мост просит незнакомое, вошёл не тот аккаунт или он занят', async () => {
  const { t } = w;
  const start = patience.start;
  patience.start = 300;
  x.mute = true;
  const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: 'x_bridge', name: 'Тишина', data: { calls: 'wait', vanish: 'wipe' } }));
  await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1 }));
  const silent = await step(id, 'failed');
  assert.deepEqual([silent.why, silent.fix], ['Сервис не прислал код. Сверьте ключи', 'keys']);
  x.mute = false;
  patience.start = start;
  for (const q of [{ type: 'cookies', step_id: 'c', cookies: {} }, { type: 'user_input', step_id: 'pic', user_input: { fields: [{ type: 'captcha_code', id: 'c' }] } }]) {
    x.questions = [{ step: q }];
    await begin(id, '5550017');
    await step(id, 'unsupported');
    assert.equal(x.waiting(), false);
  }
  x.questions = [];
  await begin(id, '5550017');
  await until(t, async () => (await numberView(t, id)).state === 'on');
  await ok(t.admin.post(`/messengers/${id}/logout`));
  await begin(id, '5550018');
  const wrong = await step(id, 'other');
  assert.match(wrong.why!, /на 17, а вошли с номера на 18/);
  await until(t, async () => !x.logins.has(userOf(id)));
  official = '5550017';
  await begin(id, '5550017');
  assert.equal((await step(id, 'failed')).why, 'Уже подключён официально');
  await until(t, async () => !x.logins.has(userOf(id)));
  official = '';
  await drop(id);
});

// ——— Чужие люди ———

test('люди без чата стираются за десять минут, хотя настоящий мост приглашённых не называет', async () => {
  const { t } = w;
  const age = (minutes: number) => t.sql`update messenger_people set seen_at = now() - make_interval(mins => ${minutes})`;
  // Контакты телефона и посторонние из групп приходят одинаково: кто из них кто, мост скажет только на прямой вопрос.
  await a.person(chatWa(4), { name: 'Контакт', phone: chatWa(4).split('@')[0] });
  await a.meet(chatWa(70), { name: 'Посторонний', phone: chatWa(70).split('@')[0] });
  await a.meet('770000000000071@lid', { name: 'Скрытый посторонний' });
  await x.meet('user:8801', { name: 'Из группы', nick: 'neighbour' });
  await x.person('user:8802', { name: 'Контакт второй сети' });
  const clean = async () => { await forgetIdle(t.sql, wa, a.door, new Set()); await forgetIdle(t.sql, other, x.door, new Set()); };
  await age(8);
  await clean();
  assert.ok((await people(a.ghost(chatWa(70)))).length && (await people(x.ghost('user:8801'))).length, 'срок ещё не вышел: он может как раз писать');
  await age(9);
  await clean();
  const left = await people();
  for (const [who, stays] of [[a.ghost(chatWa(4)), true], [a.ghost(chatWa(1)), true], [a.ghost(chatWa(70)), false], [ghostOf('770000000000071@lid'), false], [x.ghost('user:9001'), true], [x.ghost('user:8801'), false], [x.ghost('user:8802'), false]] as const) assert.equal(left.includes(who), stays, who);
  assert.equal((await ok(t.admin.get(`/messengers/${one}/contacts?q=${encodeURIComponent('Контакт')}`))).length, 1, '«Личное» по-прежнему выбирают из контактов');

  // Стёртый человек написал сам. Второй раз мост о нём не рассказывает, поэтому спрашиваем.
  const asks = (b: FakeBridge) => b.asked.filter((p) => p.includes('/resolve_identifier/')).length;
  const was = [asks(a), asks(x)];
  await a.says(ONE, { chat: chatWa(70), text: 'Можно вопрос?' });
  await x.says(SHOP, { chat: 'user:8801', text: 'И мне' });
  assert.deepEqual([(await talk('whatsapp_bridge', chatWa(70)))!.name, (await talk('x_bridge', 'user:8801'))!.name, (await talk('x_bridge', 'user:8801'))!.label], ['Посторонний', 'Из группы', '@neighbour']);
  assert.deepEqual([asks(a), asks(x)], [was[0] + 1, was[1] + 1]);
  const d = await ok<DialogDetail>(t.admin.get(`/inbox/${(await talk('whatsapp_bridge', chatWa(70)))!.dialog_id}`));
  assert.equal(d.messages.at(-1)!.text, 'Можно вопрос?');
  // О том, кого мост знает, больше не спрашиваем.
  await a.says(ONE, { chat: chatWa(70), text: 'Ещё один' });
  assert.equal(asks(a), was[0] + 1);
});

test('мост не отвечает о контактах: чужие всё равно стёрты, а контакты возвращаются с первым его ответом', async () => {
  const { t } = w;
  await a.person(chatWa(5), { name: 'Новый контакт', phone: chatWa(5).split('@')[0] });
  await a.meet(chatWa(71), { name: 'Ещё посторонний' });
  await t.sql`update messenger_people set seen_at = now() - interval '9 minutes'`;
  const seen = new Set<string>([one]);
  await a.stop();
  await forgetIdle(t.sql, wa, a.door, seen);
  assert.deepEqual([(await people(a.ghost(chatWa(5)))).length, (await people(a.ghost(chatWa(71)))).length, (await people(a.ghost(chatWa(4)))).length], [0, 0, 1]);
  await a.start();
  await forgetIdle(t.sql, wa, a.door, seen);
  assert.deepEqual([(await people(a.ghost(chatWa(5)))).length, (await people(a.ghost(chatWa(71)))).length], [1, 0]);
});

test('WhatsApp вышел, и через пять часов вошли заново: сказано, за какое время смотреть сообщения в телефоне', async () => {
  const { t } = w;
  const id = await connectNumber(t, a, 'Склад', '70000000003');
  await a.tell(userOf(id), 'BAD_CREDENTIALS', { error: 'wa-logged-out' });
  await until(t, async () => (await numberView(t, id)).state === 'out');
  await t.sql`update messenger_accounts set since = now() - interval '5 hours' where account_id = ${id}`;
  a.logins.delete(userOf(id));
  const back = await enter(t, a, id, '70000000003');
  assert.equal(back.login!.step, 'done');
  assert.match(back.login!.why!, /^Связи не было с .* до .*\. Сообщения за это время WhatsApp сюда не отдаст: посмотрите их в телефоне$/);
  await drop(id);
  assert.ok((await ok<ChannelsPage>(t.admin.get('/channels'))).gone.some((g) => g.id === id), 'в этот номер входили: его можно вернуть');
});

test('подключение завели, а войти в него не успели: после отключения в «Отключены» его нет', async () => {
  const { t } = w;
  const made = async () => (await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: 'whatsapp_bridge', name: 'Из файла', data: { vanish: 'wipe', calls: 'wait' } }))).id;
  const gone = async (id: string) => (await ok<ChannelsPage>(t.admin.get('/channels'))).gone.some((g) => g.id === id);
  const id = await made();
  assert.equal((await t.sql`select 1 from messenger_accounts where account_id = ${id}`).length, 0, 'так его заводят файл настройки и ИИ-агент');
  await drop(id);
  assert.equal(await gone(id), false);
  const begun = await made();
  await ok(t.admin.post(`/messengers/${begun}/login`, { agree: 1 }));
  await until(t, async () => (await login(begun)).qr);
  await drop(begun);
  assert.equal(await gone(begun), false, 'вход начали и бросили');
});

test('отключили последний номер одной сети: люди другой на месте', async () => {
  const { t } = w;
  await until(t, async () => (await numberView(t, one)).state === 'on');
  const was = await people('@twitter_');
  assert.ok(was.length >= 2);
  await drop(one);
  assert.equal((await people(a.ghost(chatWa(4)))).length, 0);
  assert.deepEqual(await people('@twitter_'), was);
  assert.equal((await numberView(t, shop)).state, 'on');
});

test('миграции 1018 и 1019 на живых строках WhatsApp: номер остаётся подключён, «Личное» на месте, имён в описании чата больше нет', async () => {
  const name = `crm_test_${Date.now().toString(16).slice(-10).padStart(10, '0')}`;
  const [main, sql] = [connect(databaseUrl('postgres'), 1), connect(databaseUrl(name), 1)];
  const dir = mkdtempSync(join(tmpdir(), 'crm-migrations-'));
  try {
    await main.unsafe(`create database ${name}`);
    const from = resolve(root, 'server/migrations');
    for (const f of migrationFiles()) if (parseInt(f, 10) < 1018) copyFileSync(join(from, f), join(dir, f));
    await migrate(sql, dir);
    const [{ id }] = await sql<{ id: string }[]>`insert into channel_accounts (channel, account, name) values ('whatsapp_bridge', 'n', 'Продажи') returning id`;
    const [{ id: fresh }] = await sql<{ id: string }[]>`insert into channel_accounts (channel, account, name) values ('whatsapp_bridge', 'f', 'Ещё не вошли') returning id`;
    await sql`insert into messenger_accounts (account_id, net, phone, state) values (${id}, 'wa', '70000000001', 'on'), (${fresh}, 'wa', '', 'new')`;
    await sql`insert into messenger_people (id, profile, phone) values ('@whatsapp_77035551001:crm.local', '{"displayname":"Айгерим"}', '77035551001')`;
    await sql`insert into messenger_skip (account_id, kind, chat, phone) values (${id}, 'personal', '', '77035551002'), (${id}, 'group', '1@g.us', '')`;
    const about = { type: 'm.bridge', sender: '@bot:crm.local', content: { bridgebot: '@bot:crm.local', protocol: { id: 'whatsapp' }, channel: { id: '77035551001@s.whatsapp.net', 'fi.mau.receiver': '70000000001', displayname: 'Айгерим', avatar_url: 'mxc://crm.local/a' } } };
    const state = { 'm.bridge x': about, 'uk.half-shot.bridge x': { ...about, type: 'uk.half-shot.bridge' }, 'm.room.member @whatsapp_77035551001:crm.local': { type: 'm.room.member', content: { membership: 'join' } } };
    await sql`insert into messenger_rooms (id, account_id, chat, peer, state) values ('!a:crm.local', ${id}, '77035551001@s.whatsapp.net', '@whatsapp_77035551001:crm.local', ${sql.json(state)}), ('!b:crm.local', ${id}, 'b', '', '{}')`;
    await migrate(sql);
    const [a, b] = await sql<{ state: any }[]>`select state from messenger_rooms order by id`;
    for (const k of ['m.bridge x', 'uk.half-shot.bridge x']) assert.deepEqual(a.state[k].content, { channel: { id: '77035551001@s.whatsapp.net', 'fi.mau.receiver': '70000000001' } }, k);
    assert.deepEqual([Object.keys(a.state).length, a.state['m.room.member @whatsapp_77035551001:crm.local'], b.state], [3, state['m.room.member @whatsapp_77035551001:crm.local'], {}]);
    assert.deepEqual([...await sql`select own, phone, state, nick from messenger_accounts order by own desc`], [{ own: '70000000001', phone: '70000000001', state: 'on', nick: '' }, { own: '', phone: '', state: 'new', nick: '' }]);
    assert.deepEqual([...await sql`select nick, bot, contact from messenger_people`], [{ nick: null, bot: false, contact: false }]);
    await sql`insert into messenger_skip (account_id, kind, nick) values (${id}, 'personal', 'anna')`;
    await assert.rejects(async () => sql`insert into messenger_skip (account_id, kind, nick) values (${id}, 'personal', 'anna')`, /messenger_skip_nick/);
    await assert.rejects(async () => sql`insert into messenger_skip (account_id, kind) values (${id}, 'personal')`, /messenger_skip_check/);
    assert.equal((await sql`select 1 from messenger_skip`).length, 3);
  } finally {
    await sql.end({ timeout: 2 });
    await main.unsafe(`drop database if exists ${name} with (force)`);
    await main.end();
    rmSync(dir, { recursive: true, force: true });
  }
});
