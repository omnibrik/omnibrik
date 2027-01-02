// Instagram: чего не должно случиться. Текст дважды и файл ни разу, поиск людей после просьбы «реже», имена из старых чатов в базе, выдуманные обращения, забытая метка «Запрос», ложный и пропущенный сигнал о «Запросах», вход, о котором CRM не знает.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PullPlace } from '@crm/shared/messengers';
import type { ClientMessage, DialogDetail } from '@crm/shared/talk';
import { ig } from '../src/modules/messengers/nets/ig.ts';
import { forgetIdle } from '../src/modules/messengers/people.ts';
import { marking, pulling, watchRequests } from '../src/modules/messengers/requests.ts';
import { closeLines, messengersTick } from '../src/modules/messengers/serve.ts';
import { watchRooms } from '../src/modules/messengers/take.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { connectInsta, enterInsta, FakeInsta, INFO } from './messengers-ig-kit.ts';
import { numberView, roomOf, until, userOf, type Answer, type Wire } from './messengers-kit.ts';
import { upload } from './talk-kit.ts';

/** Чем Instagram отвечает на поиск людей и что стало с посылками этого чата: по очереди, потом как обычно. */
class Moody extends FakeInsta {
  no: [number, Wire] | null = null;
  fates = new Map<string, (string | null)[]>();
  protected override async serve(method: string, url: URL, token: string, body: Wire): Promise<[number, unknown]> {
    if (this.no && url.pathname.endsWith('/search_users')) { this.searches++; return this.no; }
    return super.serve(method, url, token, body);
  }
  protected override async outgoing(e: Wire): Promise<void> {
    const info = this.fates.get(String(e.room_id).slice(1).split('.')[0])?.shift();
    if (!info) return super.outgoing(e);
    this.got.push(e);
    await this.check(e, 'BRIDGE', 'SUCCESS');
    await this.check(e, 'REMOTE', 'PERM_FAILURE', info);
  }
  /** Чат, который мост завёл, а сообщений в нём ещё нет. */
  begin = (chat: string, name: string, nick: string, request: boolean): Promise<Answer> => { this.chats.set(chat, { who: { name, nick }, request, list: [] }); return this.open(chat, this.own, { name, nick }); };
}
const b = new Moody();
const OWN = b.own;
let w: World;
let shop = '';
const loud = { error: console.error, log: console.log, warn: console.warn };
const usual = { ...marking };
before(async () => {
  for (const k of ['error', 'log', 'warn'] as const) console[k] = () => {};
  ig.pace = 30;
  Object.assign(marking, { wait: 800, fresh: 0, next: 25 });
  Object.assign(pulling, { wait: 1000, known: 300, every: 0, daily: 1000 });
  b.install();
  for (let i = 0; i < 15; i++) b.seed(String(8000 + i), { name: `Давний Знакомый ${i}`, nick: `old_${i}` }, ['Старое']);
  await b.start();
  w = await world();
  await settle(w.t);
  shop = await connectInsta(w.t, b, 'Магазин', { perMinute: 1000, first: true, firstDaily: 100 });
  await until(w.t, async () => [...b.chats.values()].filter((c) => c.list.some((m) => m.given)).length === 15);
});
after(async () => {
  Object.assign(console, loud);
  Object.assign(marking, usual);
  assert.equal(b.broken, '', 'такого запроса быть не должно');
  await w?.t.close();
  await b.remove();
});
beforeEach(async () => {
  Object.assign(b, { no: null, fate: 'ok', searches: 0, asked: [] });
  // Запросы прошлой проверки: мост принёс бы их вместо нового.
  for (const chat of b.chats.keys()) if (/^61/.test(chat)) b.chats.delete(chat);
  await w.t.sql`update messenger_accounts set quiet_until = null, requests = (requests - array['lost', 'late', 'came', 'toldAt']) || ${w.t.sql.json({ seen: new Date(Date.now() - 1).toISOString() })}`;
  await w.t.sql`delete from notifications`;
});

const talk = async (chat: string): Promise<string | undefined> => (await w.t.sql`select dialog_id from contacts where channel = ${ig.channel} and address = ${chat}`)[0]?.dialog_id;
const look = async (id: string): Promise<DialogDetail> => ok(w.t.admin.get(`/inbox/${id}`));
const row = async (id: string) => (await w.t.sql`select status, error, attempts, next_at from client_messages where id = ${id}`)[0];
const become = (id: string, ...status: string[]) => until(w.t, async () => { const m = await row(id); return m && status.includes(m.status) && m; });
const again = (id: string) => w.t.sql`update client_messages set next_at = now() where id = ${id}`;
const reply = (id: string, body: Record<string, unknown>) => ok<{ id: string }>(w.t.admin.post(`/inbox/${id}/messages`, body));
const got = (chat: string) => b.got.filter((e) => e.room_id === roomOf(chat, OWN) && e.type === 'm.room.message');
const sent = (chat: string) => got(chat).map((e) => e.content.msgtype as string);
/** Что увидел клиент: второй раз с тем же номером у него не появляется ничего. */
const reached = (chat: string) => [...new Map(got(chat).map((e) => [e.event_id, e.content.msgtype as string]))].filter(([id]) => b.reached.includes(id)).map(([, type]) => type);
const pdf = () => upload(w.t, w.t.admin, 'каталог.pdf', 'application/pdf');
async function first(nick: string, body: Record<string, unknown>): Promise<{ dialog: string; id: string }> {
  const [d] = await w.t.sql`insert into dialogs (name) values (${`@${nick}`}) returning id`;
  await w.t.sql`insert into contacts (dialog_id, channel, account, address, label) values (${d.id}, ${ig.channel}, ${shop}, ${`nick:${nick}`}, ${`@${nick}`})`;
  return { dialog: d.id, id: (await reply(d.id, body)).id };
}
const missed = async () => (await numberView(w.t, shop)).missed;
const check = async (opened?: number) => { await sleep(marking.wait + 300); await watchRequests(w.t.sql, ig, opened); await settle(w.t); };
const bells = async (who = w.seller) => (await w.t.sql<{ text: string }[]>`select text from notifications where user_id = ${who.id} order by created_at`).map((x) => x.text);
/** В каких таблицах осталось это слово. */
async function where(words: string): Promise<string[]> {
  const out: string[] = [];
  for (const { name } of await w.t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`) if ((await w.t.sql`select 1 from ${w.t.sql(name)} x where strpos(x::text, ${words}) > 0 limit 1`).length) out.push(name);
  return out;
}
/** Прошло десять минут, и уборка стёрла карточки тех, с кем чата нет. */
async function clean(): Promise<void> {
  await w.t.sql`update messenger_people set seen_at = least(seen_at, now() - interval '11 minutes')`;
  await forgetIdle(w.t.sql, ig, b.door, new Set());
}

// ——— Старые чаты ———

test('имён из старых чатов через десять минут нет нигде, даже в описании чата, которое прислал мост', async () => {
  assert.ok((await where('Давний Знакомый')).includes('messenger_people'));
  const [r] = await w.t.sql<{ state: Record<string, Wire> }[]>`select state from messenger_rooms where chat = '8003'`;
  for (const k of ['m.bridge fi.mau.instagram', 'uk.half-shot.bridge fi.mau.instagram']) assert.deepEqual(r.state[k].content, { channel: { id: '8003', 'fi.mau.receiver': OWN } });
  await clean();
  assert.deepEqual(await where('Давний Знакомый'), []);
  // И отдельным событием тоже: так мост сообщает о перемене.
  await b.ask('PUT', `${b.at('8003', OWN)}/state/m.bridge/fi.mau.instagram`, { channel: { id: '8003', 'fi.mau.receiver': OWN, displayname: 'Давний Знакомый 3', avatar_url: 'mxc://crm.local/x' } });
  assert.deepEqual(await where('Давний Знакомый'), []);
});

test('старый чат без единого сообщения через десять минут новым обращением не становится', async () => {
  await b.begin('8100', 'Бывший коллега', 'kollega', false);
  await w.t.sql`update messenger_rooms set created_at = now() - interval '11 minutes' where chat = '8100'`;
  await watchRooms(w.t.sql, ig);
  await settle(w.t);
  assert.deepEqual([await talk('8100'), await bells()], [undefined, []]);
});

// ——— Первое сообщение с файлом ———

test('новому человеку текст дошёл, а файл нет: CRM повторяет файл, а не текст', async () => {
  b.seed('6310', { name: 'Фая', nick: 'faya' }, []);
  b.fates.set('6310', [null, INFO.away]);
  const { id } = await first('faya', { text: 'Наш каталог', files: [await pdf()] });
  await until(w.t, async () => got('6310').length === 2 && (await row(id)).status === 'queued');
  await again(id);
  await become(id, 'sent');
  assert.deepEqual([sent('6310'), reached('6310')], [['m.text', 'm.file', 'm.file'], ['m.text', 'm.file']]);
});

test('то же по кнопке «Повторить», и когда клиент успел ответить между попытками', async () => {
  for (const [chat, nick, answers] of [['6311', 'ira', false], ['6312', 'kira', true]] as const) {
    b.seed(chat, { name: nick, nick }, []);
    b.fates.set(chat, answers ? [INFO.silent, INFO.silent] : [null, INFO.silent]);
    const { id } = await first(nick, { text: 'Прайс', files: [await pdf()] });
    await become(id, 'failed');
    if (answers) await b.says(OWN, { chat, text: 'Что там?' });
    await ok(w.t.admin.post(`/inbox/messages/${id}/retry`));
    await become(id, 'sent');
    assert.deepEqual(reached(chat), ['m.text', 'm.file'], nick);
  }
});

// ——— Поиск людей ———

test('Instagram просит искать реже: молчит весь аккаунт, а поиск сам не повторяется и попыток не тратит', async () => {
  await b.says(OWN, { chat: '5001', name: 'Анна', nick: 'anna', text: 'Здравствуйте' });
  await w.t.sql`delete from notifications`;
  b.no = [400, { errcode: 'M_LIMIT_EXCEEDED', error: 'Rate limited by Instagram. Try again later.' }];
  const { id } = await first('kto_to', { text: 'Добрый день' });
  const m = await until(w.t, async () => { const x = await row(id); return x.status === 'queued' && x.error && x; });
  assert.match(m.error, /^Instagram просит подождать до /);
  const secs = async () => (await w.t.sql`select extract(epoch from quiet_until - now())::int as s from messenger_accounts where account_id = ${shop}`)[0].s as number;
  assert.ok(Math.abs((await secs()) - 900) < 30);
  assert.equal(m.attempts, 0);
  assert.equal((await bells(w.t.admin)).filter((x) => /просит писать реже/.test(x)).length, 1);
  // Пока пауза идёт, не уходит ни поиск, ни обычный ответ.
  const other = await reply((await talk('5001'))!, { text: 'Подожду' });
  await again(id);
  await until(w.t, async () => /просит подождать до/.test((await row(other.id)).error ?? ''));
  await settle(w.t);
  assert.deepEqual([b.searches, got('5001').length], [1, 0]);
  // Кончилась, и просьба повторилась: теперь час.
  await w.t.sql`update messenger_accounts set quiet_until = now() - interval '1 minute' where account_id = ${shop}`;
  await again(id);
  await until(w.t, async () => b.searches === 2 && (await secs()) > 0);
  assert.ok(Math.abs((await secs()) - 3600) < 30);
  // «Забрать переписку» ставит ту же паузу.
  await w.t.sql`update messenger_accounts set quiet_until = null`;
  const r = await w.seller.post(`/messengers/${shop}/pull`, { nick: 'kto_to' });
  assert.deepEqual([r.status, /^Instagram просит подождать до /.test(r.body.error.message)], [429, true]);
  assert.ok((await secs()) > 800);
  // Просьбы больше нет: сообщения уходят сами.
  b.no = null;
  b.seed('6400', { name: 'Кто-то', nick: 'kto_to' }, []);
  await w.t.sql`update messenger_accounts set quiet_until = null`;
  await w.t.sql`update client_messages set next_at = now() where status = 'queued'`;
  await become(id, 'sent');
  await become(other.id, 'sent');
});

test('поиск не удался по другой причине: решает человек, и совет написать с телефона верен, само потом не уйдёт', async () => {
  for (const [nick, no] of [['lena', [500, { errcode: 'M_UNKNOWN' }]], ['rita', [403, { errcode: 'M_FORBIDDEN' }]]] as [string, [number, Wire]][]) {
    Object.assign(b, { no, searches: 0 });
    const { id } = await first(nick, { text: 'Здравствуйте' });
    assert.match((await become(id, 'failed')).error, /Напишите этому человеку с телефона/);
    assert.equal(b.searches, 1, nick);
  }
});

// ——— Метка «Запрос» ———

test('запрос приняли, пока программы моста не было: метки больше нет, и «прочитано» клиенту уходит', async () => {
  await ok(w.t.admin.patch(`/channels/accounts/${shop}`, { reads: 'open' }));
  await b.request(OWN, { chat: '6001', name: 'Вера', nick: 'vera', text: 'Можно вопрос?' });
  const id = (await talk('6001'))!;
  const hint = async () => /Запрос на переписку/.test(JSON.stringify(await look(id)));
  assert.equal(await hint(), true);
  await ok(w.t.admin.post(`/messengers/${shop}/logout`, {}));
  b.chats.get('6001')!.request = false;
  await enterInsta(w.t, b, shop);
  await b.says(OWN, { chat: '6001', text: 'Спасибо, жду' });
  assert.equal(await hint(), false);
  b.passing = [];
  await ok(w.seller.post(`/inbox/${id}/read`, { by: 'open' }));
  await until(w.t, async () => b.passing.some((x) => x.type === 'm.receipt'));
});

// ——— Сигнал о «Запросах» ———

test('один новый человек написал дважды, а другой в ту же минуту потерялся: об этом сказано', async () => {
  await b.request(OWN, { chat: '6101', name: 'Аня', nick: 'anya', text: 'Здравствуйте' });
  await sleep(40);
  await b.happen(OWN, { chat: '6101', text: 'Есть в наличии?' });
  await sleep(40);
  b.seed('6100', { name: 'Старый запрос' }, ['Давно писал'], { request: true });
  await b.request(OWN, { chat: '6102', name: 'Борис', nick: 'boris', text: 'Почём доставка?' }, { late: true });
  await check();
  assert.equal(await talk('6102'), undefined);
  assert.ok(await missed());
  // Борис написал ещё раз, и пришло всё: сигнал снят.
  await b.arrive(OWN, '6102');
  await watchRequests(w.t.sql, ig);
  assert.equal(await missed(), null);
});

test('второе сообщение того же запроса пришло с отметкой: она закрыта им, а не чужим', async () => {
  await b.request(OWN, { chat: '6111', name: 'Гена', nick: 'gena', text: 'Раз' });
  await sleep(60);
  await b.request(OWN, { chat: '6111', text: 'Два' });
  await check();
  assert.equal(await missed(), null);
  assert.deepEqual((await look((await talk('6111'))!)).messages.map((m: ClientMessage) => m.text), ['Раз', 'Два']);
});

test('CRM обновляли, и мост повторит сообщение позже: сигнала нет. Не повторил: сигнал есть', async () => {
  const { sql } = w.t;
  await closeLines(sql);
  // Паузы между повторами удваиваются, как у настоящего, только короче.
  const comes = b.request(OWN, { chat: '6121', name: 'Вика', nick: 'vika', text: 'Есть в наличии?' });
  await sleep(1700);
  await messengersTick(sql);
  assert.equal(await missed(), null, 'судить рано');
  assert.equal((await comes)?.status, 200);
  await until(w.t, async () => talk('6121'));
  await check();
  assert.deepEqual([await missed(), (await bells()).filter((x) => /не пришло/.test(x))], [null, []]);
  // Отметку поставили без CRM, а сообщения нет и тогда, когда мост должен был его повторить.
  b.seed('6100', { name: 'Старый запрос' }, ['Давно писал'], { request: true });
  await b.request(OWN, { chat: '6122', name: 'Лида', nick: 'lida', text: 'Ау' }, { late: true });
  // Настоящий сокет открыт раньше отметки и сам обходит сеть раз в три секунды: о своей отметке он рассудил бы по-своему, и проверка зависела бы от мига, когда он это сделал.
  await closeLines(sql);
  const opened = Date.now() + 600;
  await sleep(marking.wait + 100);
  await watchRequests(sql, ig, opened);
  assert.equal(await missed(), null);
  await sleep(opened + 600 + marking.wait + 200 - Date.now());
  await watchRequests(sql, ig, opened);
  assert.ok(await missed());
  await messengersTick(sql);
});

test('первое сообщение это большое видео: пока оно качается, тревоги нет, а если не дошло, она будет', async () => {
  Object.assign(marking, { file: 2500 });
  const mark = () => { b.marks = [...b.marks, new Date().toISOString()].slice(-20); };
  mark();
  await b.begin('6131', 'Видео', 'vid', true);
  const ts = Date.now();
  await check();
  assert.equal(await missed(), null);
  await b.says(OWN, { chat: '6131', ts, file: { name: 'v.mp4', mime: 'video/mp4', data: Buffer.from('видео') } });
  await watchRequests(w.t.sql, ig);
  await check();
  assert.deepEqual([await missed(), (await look((await talk('6131'))!)).messages.length], [null, 1]);
  mark();
  await b.begin('6132', 'Обрыв', 'obryv', true);
  await sleep(2700);
  await watchRequests(w.t.sql, ig);
  assert.ok(await missed(), 'файл так и не докачался');
  Object.assign(marking, { file: usual.file });
});

test('сигнал получает и тот, кто подключил аккаунт: телефон у него, а не у менеджера', async () => {
  const other = await w.t.user({ roles: ['admin'], name: 'Второй администратор' });
  b.seed('6100', { name: 'Старый запрос' }, ['Давно писал'], { request: true });
  await b.request(OWN, { chat: '6141', name: 'Марк', nick: 'mark_m', text: 'Вы тут?' }, { late: true });
  await check();
  for (const who of [w.seller, w.t.admin]) assert.match((await bells(who)).join('\n'), /сообщение не пришло.+на телефоне, где открыт этот аккаунт/);
  assert.deepEqual(await bells(other), []);
});

test('аккаунтов несколько, а переписки нет: напоминаем, что искать могли не в том', async () => {
  b.seed('6151', { name: 'Пусто', nick: 'pusto' }, [], { request: true });
  const alone = await w.seller.post(`/messengers/${shop}/pull`, { nick: 'pusto' });
  assert.doesNotMatch(alone.body.error.message, /в какой аккаунт/);
  const mine = { own: b.own, username: b.username, self: b.self };
  Object.assign(b, { own: '17841400000000009', username: 'second', self: { name: 'Второй', username: 'second' } });
  const two = await connectInsta(w.t, b, 'Второй');
  Object.assign(b, mine);
  assert.equal((await ok<PullPlace[]>(w.seller.get('/messengers/pull'))).length, 2);
  b.seed('6152', { name: 'Никого', nick: 'nikogo' }, [], { request: true });
  const r = await w.seller.post(`/messengers/${shop}/pull`, { nick: 'nikogo' });
  assert.deepEqual([r.status, r.body.error.message], [404, 'Переписки с этим человеком нет, или она началась раньше, чем подключили аккаунт. Проверьте, в какой аккаунт писали, и выберите его выше']);
  await ok(w.t.admin.post(`/messengers/${two}/logout`, {}));
  await ok(w.t.admin.del(`/channels/accounts/${two}`));
});

test('связь пропала или программа стоит: о сообщениях новых людей не обещаем того, чего не будет', async () => {
  await b.tell(userOf(shop), 'TRANSIENT_DISCONNECT', { error: 'ig-dgw-connection-error' });
  const why = (await numberView(w.t, shop)).why!;
  assert.match(why, /Ответы сотрудников ждут и уйдут сами\. Кто написал впервые, может остаться в «Запросах»/);
  assert.doesNotMatch(why, /не потеряются/);
  await b.tell(userOf(shop), 'CONNECTED');
});
