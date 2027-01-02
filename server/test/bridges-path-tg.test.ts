// Телеграм с обычного аккаунта целиком, рядом с работающим WhatsApp: ключи, «Поставить», закрытые чаты с кодами входа, QR, облачный пароль, переписка, обновление, возврат, смена ключей, отключение и удаление.
// Стенд и то, что в нём поддельное: bridges-path-kit.ts. К Телеграму и WhatsApp никто не обращается, ключи и пароль выдуманы.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import type { NumberView } from '@crm/shared/messengers';
import { BRIDGE_NEVER, type BridgesPage } from '@crm/shared/upgrade/bridges';
import { makeKey } from './api-kit.ts';
import { pathBench, program, type PathBench } from './bridges-path-kit.ts';
import { ok, settle } from './channels-kit.ts';
import { APP, entry } from './upgrade-bridges-kit.ts';

const [WA, TG] = ['70000000001', '5550001'];
const PASSWORD = 'fi.mau.telegram.login.password';
const SECRET = 'Сквозной-Ж7-пароль';
const NEW_KEYS = { id: 27182818, hash: 'fedcba98765432100123456789abcdef' };
const wa = { '0.2612.0': program('0.2612.0') };
const tg: Record<string, Buffer> = { '0.2612.0': program('0.2612.0'), '0.2613.0': program('0.2613.0'), '0.2614.0': program('0.2614.0', true) };
const versions = (...list: string[]) => ({ wa: [entry('0.2612.0', wa['0.2612.0'])], tg: list.map((v) => entry(v, tg[v], {}, 'tg')) });
const KEYS_FILE = 'data/bridges/app-tg.json';
const said: string[] = [];
const loud = { error: console.error, log: console.log, warn: console.warn };
let p: PathBench;
let t: PathBench['t'];
before(async () => {
  for (const k of ['error', 'log', 'warn'] as const) console[k] = (...list: unknown[]) => void said.push(list.map(String).join(' '));
  p = await pathBench({ wa, tg });
  ({ t } = p);
});
after(async () => {
  Object.assign(console, loud);
  await p?.close();
});

const messages = async (dialog: string) => (await ok(t.admin.get(`/inbox/${dialog}`))).messages as { id: string; text: string; status: string; incoming: boolean }[];
const dialogOf = async (channel: string, address: string): Promise<string | undefined> => (await t.sql`select dialog_id from contacts where channel = ${channel} and address = ${address}`)[0]?.dialog_id;
const reply = async (dialog: string, text: string, status: string) => {
  await ok(t.admin.post(`/inbox/${dialog}/messages`, { text }));
  return p.until(`«${text}» ${status}`, async () => (await messages(dialog)).find((m) => m.text === text && m.status === status));
};
/** WhatsApp рядом не заметил ничего: тот же процесс, та же версия, номер на связи, и переписка идёт. */
let pid: number | null = null;
let n = 0;
async function waLives(when: string): Promise<void> {
  const b = await p.bridge('wa');
  assert.deepEqual([p.pid('wa'), b.state, b.version, b.numbers], [pid, 'on', '0.2612.0', 1], when);
  const text = `WhatsApp, ${when}, ${++n}`;
  await p.says('wa', WA, { chat: '77770000001@s.whatsapp.net', text });
  await p.until(text, async () => (await messages((await dialogOf('whatsapp_bridge', '77770000001@s.whatsapp.net'))!)).some((m) => m.text === text));
}
/** Во всей базе нет этих слов. */
async function nowhere(words: string): Promise<void> {
  for (const { name } of await t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`) assert.equal((await t.sql`select 1 from ${t.sql(name)} x where strpos(x::text, ${words}) > 0 limit 1`).length, 0, `${words} осталось в ${name}`);
}

let waId = '';
let id = '';
let dialog = '';
test('WhatsApp уже работает: программа стоит, номер подключён, клиент пишет', async () => {
  const first = await p.publish(1, versions('0.2612.0'));
  assert.deepEqual(first.bridges.map((b) => [b.net, b.state, b.app]), [['wa', 'none', undefined], ['tg', 'none', null], ['ig', 'none', undefined]], 'ключи нужны только Телеграму, и их ещё нет');
  assert.equal((await p.ask('wa', 'install', '0.2612.0')).state, 'on', p.log());
  ({ id: waId } = await ok(t.admin.post('/channels/accounts', { channel: 'whatsapp_bridge', name: 'WhatsApp продаж', data: { vanish: 'wipe', calls: 'wait' } })));
  await ok(t.admin.post(`/messengers/${waId}/login`, { agree: 1 }));
  await p.until('код WhatsApp', async () => (await p.number(waId)).login?.qr && (await p.tell('wa', {})).waiting);
  await p.tell('wa', { do: 'scan', phone: WA });
  await p.until('вход WhatsApp', async () => (await p.number(waId)).state === 'on');
  await p.says('wa', WA, { chat: '77770000001@s.whatsapp.net', phone: '77770000001', name: 'Мария', text: 'Здравствуйте' });
  await p.until('диалог WhatsApp', async () => dialogOf('whatsapp_bridge', '77770000001@s.whatsapp.net'));
  pid = p.pid('wa');
  assert.ok(pid);
});

test('ключи: без них программу не поставить, вписанные лежат только там, где нужны', async () => {
  const no = await t.admin.post('/bridges/tg/ask', { do: 'install' });
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /^Сначала впишите ключи Телеграма на странице «Каналы»/);
  assert.ok(!p.asked.some((x) => x.includes('mautrix-telegram')), 'зря ничего не скачивали');
  const mixed = await t.admin.put('/bridges/tg/app', { id: APP.hash, hash: String(APP.id) });
  assert.equal(mixed.status, 400);
  assert.match(mixed.body.error.message, /перепутаны местами/);
  const page = await ok<BridgesPage>(t.admin.put('/bridges/tg/app', { id: APP.id, hash: APP.hash }));
  const b = page.bridges.find((x) => x.net === 'tg')!;
  assert.deepEqual([b.app!.id, b.job, b.state, b.room?.most], [APP.id, null, 'none', 400], 'моста ещё нет, и просить службу не о чем. Сколько памяти свободно, видно заранее');
  assert.ok(!JSON.stringify(page).includes(APP.hash));
  assert.deepEqual(JSON.parse(readFileSync(p.at(KEYS_FILE), 'utf8')), APP);
  await nowhere(APP.hash);
  const journal = JSON.stringify(await ok(t.admin.get('/audit')));
  assert.ok(journal.includes('Ключи приложения вписаны: Телеграм') && !journal.includes(APP.hash) && !journal.includes(String(APP.id)));
});

test('«Поставить»: вторая программа встаёт рядом, WhatsApp этого не замечает', async () => {
  const b = await p.ask('tg', 'install');
  assert.deepEqual([b.state, b.version, b.error, b.numbers], ['on', '0.2612.0', null, 0], p.log());
  assert.match(b.program.source!, /mautrix\/telegram\/tree\/v0\.2612\.0$/);
  assert.ok(p.asked.includes('/mautrix/telegram/releases/download/v0.2612.0/mautrix-telegram-amd64'));
  assert.ok((await p.notices()).includes('Телеграм. Программа моста поставлена. Теперь подключите аккаунт на странице «Каналы»'));
  assert.equal((await p.tell('tg', {})).app, APP.id);
  assert.notEqual(p.pid('tg'), pid);
  await waLives('после установки Телеграма');
});

test('вход: чаты с кодами закрыты настройкой, потом QR, облачный пароль и готово', async () => {
  ({ id } = await ok(t.admin.post('/channels/accounts', { channel: 'telegram_bridge', name: 'Телеграм магазина', data: { calls: 'wait' } })));
  await p.tell('tg', { do: 'asks', questions: [{ password: SECRET }], self: { name: 'Магазин', username: 'shop', phone: '+12025550100' } });
  await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1, personal: ['@Mama_K', '+1 202 555 0155'] }));
  await p.until('код Телеграма', async () => (await p.number(id)).login?.qr && (await p.tell('tg', {})).waiting);
  const { commands, asked } = await p.tell('tg', {}) as { commands: string[]; asked: string[] };
  assert.deepEqual(commands.toSorted(), BRIDGE_NEVER.tg!.map((x) => `deny ${x}`).sort());
  const start = asked.findIndex((x) => x.includes('/login/start/'));
  assert.ok(asked.slice(0, start).filter((x) => x.includes('/transactions/')).length >= commands.length, 'сначала подтверждение запретов, потом вход');
  await p.tell('tg', { do: 'scan', phone: TG });
  const asks = await p.until('вопрос о пароле', async () => { const l = (await p.number(id)).login; return l?.step === 'form' && l; });
  assert.equal(asks.form!.title, 'Введите облачный пароль');
  const wrong = await ok<NumberView>(t.admin.post(`/messengers/${id}/login/step`, { key: asks.key, values: { [PASSWORD]: `${SECRET}-не-тот` } }));
  assert.match(wrong.login!.form!.wrong!, /^Пароль не подошёл/);
  assert.equal((await t.admin.post(`/messengers/${id}/login/step`, { key: asks.key, values: { [PASSWORD]: SECRET } })).status, 409, 'прежний шаг уже прошёл');
  const done = await ok<NumberView>(t.admin.post(`/messengers/${id}/login/step`, { key: wrong.login!.key, values: { [PASSWORD]: SECRET } }));
  assert.deepEqual([done.state, done.login!.step, done.nick, done.name, done.phone], ['on', 'done', 'shop', 'Магазин', '+12025550100']);
  await nowhere(SECRET);
  assert.ok(![p.log(), ...said].join('\n').includes(SECRET));
  assert.deepEqual([(await p.bridge('tg')).numbers, (await p.bridge('wa')).numbers], [1, 1]);
});

test('входящее и ответ: в обоих мессенджерах сразу, а код входа, группа и «Личное» не попадают', async () => {
  await Promise.all([p.says('tg', TG, { chat: 'user:9001', name: 'Борис', nick: 'boris_k', text: 'Есть в наличии?' }), waLives('пока пишут в Телеграм')]);
  dialog = await p.until('диалог Телеграма', async () => dialogOf('telegram_bridge', 'user:9001'));
  const row = (await t.sql`select label, name from contacts where channel = 'telegram_bridge' and address = 'user:9001'`)[0];
  assert.deepEqual([row.label, row.name], ['@boris_k', 'Борис']);
  for (const news of [{ chat: 'user:777000', name: 'Telegram', text: 'Код для входа: 12345' }, { chat: 'chat:5', group: 'Соседи', text: 'Всем привет' }, { chat: 'user:9200', name: 'Мама', nick: 'mama_k', text: 'Купи хлеб' }]) assert.notEqual((await p.tell('tg', { do: 'says', own: TG, news })).status, 200, news.text);
  await settle(t);
  for (const text of ['Код для входа: 12345', 'Всем привет', 'Купи хлеб']) await nowhere(text);
  await reply(dialog, 'Да, приезжайте', 'sent');
  const { got, broken } = await p.tell('tg', {});
  const ours = got.find((e: { content?: { body?: string } }) => e.content?.body === 'Да, приезжайте');
  await p.tell('tg', { do: 'reads', own: TG, chat: 'user:9001', event: ours.event_id });
  await p.until('прочитано', async () => (await messages(dialog)).some((m) => m.text === 'Да, приезжайте' && m.status === 'read'));
  assert.equal(broken, '', 'такого запроса настоящий мост не пережил бы');
  await reply((await dialogOf('whatsapp_bridge', '77770000001@s.whatsapp.net'))!, 'И вам здравствуйте', 'delivered');
});

test('обновление и возврат с кнопки: аккаунт на связи, переписка продолжается, WhatsApp не тронут', async () => {
  await p.publish(2, versions('0.2613.0', '0.2612.0'));
  const fresh = await p.ask('tg', 'update');
  assert.deepEqual([fresh.state, fresh.version, fresh.previous, fresh.error], ['on', '0.2613.0', '0.2612.0', null], p.log());
  assert.equal((await p.number(id)).state, 'on');
  await p.says('tg', TG, { chat: 'user:9001', text: 'После обновления' });
  await p.until('сообщение после обновления', async () => (await messages(dialog)).some((m) => m.text === 'После обновления'));
  await reply(dialog, 'Слышим вас', 'sent');
  const old = await p.ask('tg', 'back');
  assert.deepEqual([old.state, old.version, old.error], ['on', '0.2612.0', null], p.log());
  await p.until('аккаунт на связи', async () => (await p.number(id)).state === 'on');
  await reply(dialog, 'И после возврата тоже', 'sent');
  await waLives('после обновления и возврата Телеграма');
});

test('новая версия падает: служба сама возвращает прежнюю, администратор узнаёт, чей это мост', async () => {
  await p.publish(3, versions('0.2614.0', '0.2613.0', '0.2612.0'));
  const b = await p.ask('tg', 'update', '0.2614.0');
  assert.deepEqual([b.state, b.version], ['on', '0.2612.0'], p.log());
  assert.match(b.error!, /Работает прежняя версия/);
  assert.ok((await p.notices()).some((x) => /^Телеграм\. Обновить программу моста: не вышло/.test(x)));
  await p.until('аккаунт на связи', async () => (await p.number(id)).state === 'on');
  await reply(dialog, 'Мы на месте', 'sent');
  await waLives('после неудачного обновления Телеграма');
});

test('ключи заменили: мост перезапустился с новыми, аккаунт остался', async () => {
  const before = p.pid('tg');
  const page = await ok<BridgesPage>(t.admin.put('/bridges/tg/app', NEW_KEYS));
  assert.equal(page.bridges.find((x) => x.net === 'tg')!.job?.do, 'restart');
  const b = await p.rest('tg');
  assert.deepEqual([b.state, b.app!.id, b.error], ['on', NEW_KEYS.id, null], p.log());
  assert.notEqual(p.pid('tg'), before);
  assert.equal((await p.tell('tg', {})).app, NEW_KEYS.id);
  await p.until('аккаунт на связи', async () => (await p.number(id)).state === 'on');
  await reply(dialog, 'С новыми ключами', 'sent');
  const no = await t.admin.del('/bridges/tg/app');
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /Сначала уберите программу моста/);
});

test('ИИ-агент видит состояние, а ключей не видит и вписать их не может', async () => {
  const agent = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'write' } } });
  const state = await agent.ok('bridges.state');
  assert.deepEqual(state.bridges.map((b: { net: string; state: string; needs_keys: boolean; numbers: number }) => [b.net, b.state, b.needs_keys, b.numbers]), [['wa', 'on', false, 1], ['tg', 'on', false, 1], ['ig', 'none', false, 0]]);
  const { items } = await agent.ok('messengers.numbers');
  assert.deepEqual(items.map((x: { channel: string; state: string; nick?: string }) => [x.channel, x.state, x.nick]), [['whatsapp_bridge', 'on', undefined], ['telegram_bridge', 'on', 'shop']]);
  for (const secret of [NEW_KEYS.hash, String(NEW_KEYS.id)]) assert.ok(!JSON.stringify([state, items]).includes(secret));
});

test('отключение и удаление: от Телеграма остаются переписка и ключи, WhatsApp работает дальше', async () => {
  const no = await t.admin.post('/bridges/tg/ask', { do: 'remove' });
  assert.deepEqual([no.status, no.body.error.message], [400, 'Сначала отключите аккаунты, которые работают через эту программу']);
  assert.deepEqual(await ok(t.admin.post(`/messengers/${id}/logout`)), { clean: true, text: 'Аккаунт отключён от CRM' });
  await ok(t.admin.del(`/channels/accounts/${id}`));
  const b = await p.ask('tg', 'remove');
  assert.deepEqual([b.state, b.version, b.numbers, b.app!.id], ['none', null, 0, NEW_KEYS.id], p.log());
  for (const x of ['bridge/tg', 'state/bridge-tg.json', 'data/bridge/tg', 'programs/tg/0.2612.0']) assert.ok(!existsSync(p.at(x)), x);
  assert.deepEqual((await messages(dialog)).map((m) => m.text), ['Есть в наличии?', 'Да, приезжайте', 'После обновления', 'Слышим вас', 'И после возврата тоже', 'Мы на месте', 'С новыми ключами']);
  await waLives('после удаления Телеграма');
  assert.ok((await t.sql`select 1 from messenger_people where id like '@whatsapp_%'`).length, 'люди WhatsApp на месте');
  const gone = await ok<BridgesPage>(t.admin.del('/bridges/tg/app'));
  assert.equal(gone.bridges.find((x) => x.net === 'tg')!.app, null);
  assert.deepEqual(readdirSync(p.at('data/bridges')), ['bridges.json']);
  // Присмотр пересказывает журнал моста, а поддельная программа нарочно пишет туда ключи.
  for (const secret of [APP.hash, NEW_KEYS.hash, String(APP.id), String(NEW_KEYS.id), SECRET, '12025550100']) assert.ok(![p.log(), ...said].join('\n').includes(secret), 'в журнале лишнее');
});
