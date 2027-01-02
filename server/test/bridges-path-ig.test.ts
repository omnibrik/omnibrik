// Instagram с обычного аккаунта целиком, рядом с работающими WhatsApp и Телеграмом: «Поставить», вход именем и паролем с кодом, переписка, «Запросы» с потерянным сообщением, обновление, возврат, отключение и удаление.
// Три моста это три отдельные программы сразу, как на сервере. Стенд и то, что в нём поддельное: bridges-path-kit.ts. К Instagram, Телеграму и WhatsApp никто не обращается, имя, пароль и коды выдуманы.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import type { NumberView, PulledChat, PullPlace } from '@crm/shared/messengers';
import type { BridgesPage } from '@crm/shared/upgrade/bridges';
import { marking, pulling } from '../src/modules/messengers/requests.ts';
import { makeKey } from './api-kit.ts';
import { pathBench, program, type PathBench } from './bridges-path-kit.ts';
import { ok, settle } from './channels-kit.ts';
import { APP, entry } from './upgrade-bridges-kit.ts';

const [WA, TG, IG] = ['70000000001', '5550001', '17841400000000001'];
const [CHAT_WA, CHAT_TG, ANNA, VERA] = ['77770000001@s.whatsapp.net', 'user:9001', '17840000000000005', '17840000000000006'];
const [PASSWORD, CODE] = ['Сквозной-Ж7-пароль', '481516'];
const same = (net: string, v: string, broken = false): Buffer => Buffer.concat([program(v, broken), Buffer.from(`// ${net}\n`)]);
const wa = { '0.2612.0': same('wa', '0.2612.0') };
const tg = { '0.2612.0': same('tg', '0.2612.0') };
const ig: Record<string, Buffer> = { '0.2612.0': same('ig', '0.2612.0'), '0.2701.0': same('ig', '0.2701.0'), '0.2702.0': same('ig', '0.2702.0', true) };
const versions = (...list: string[]) => ({ wa: [entry('0.2612.0', wa['0.2612.0'])], tg: [entry('0.2612.0', tg['0.2612.0'], {}, 'tg')], ig: list.map((v) => entry(v, ig[v], {}, 'ig')) });
const was = { ...marking };
const wasPull = { ...pulling };
const said: string[] = [];
const loud = { error: console.error, log: console.log, warn: console.warn };
let p: PathBench;
let t: PathBench['t'];
before(async () => {
  for (const k of ['error', 'log', 'warn'] as const) console[k] = (...list: unknown[]) => void said.push(list.map(String).join(' '));
  // Минута ожидания сообщения здесь короче, и отметкам верим сразу после запуска моста.
  Object.assign(marking, { wait: 1500, fresh: 0, every: 0 });
  Object.assign(pulling, { wait: 20_000, every: 0 });
  p = await pathBench({ wa, tg, ig });
  ({ t } = p);
});
after(async () => {
  Object.assign(console, loud);
  Object.assign(marking, was);
  Object.assign(pulling, wasPull);
  await p?.close();
});

const messages = async (dialog: string) => (await ok(t.admin.get(`/inbox/${dialog}`))).messages as { id: string; text: string; status: string; incoming: boolean }[];
const texts = async (dialog: string) => (await messages(dialog)).map((m) => m.text);
const dialogOf = async (channel: string, address: string): Promise<string | undefined> => (await t.sql`select dialog_id from contacts where channel = ${channel} and address = ${address}`)[0]?.dialog_id;
const reply = async (dialog: string, text: string, status: string) => {
  await ok(t.admin.post(`/inbox/${dialog}/messages`, { text }));
  return p.until(`«${text}» ${status}`, async () => (await messages(dialog)).find((m) => m.text === text && m.status === status));
};
const insta = (call: string, ...args: unknown[]) => p.tell('ig', { do: 'insta', call, args });
const missed = async () => (await p.number(id)).missed;
const pulse = (net: string) => JSON.parse(readFileSync(p.at(`run/pulse-${net}.json`), 'utf8'));
/** Во всей базе нет этих слов. */
async function nowhere(words: string): Promise<void> {
  for (const { name } of await t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`) assert.equal((await t.sql`select 1 from ${t.sql(name)} x where strpos(x::text, ${words}) > 0 limit 1`).length, 0, `${words} осталось в ${name}`);
}
/** Соседи не заметили ничего: те же процессы и версии, номера на связи, и переписка в обоих идёт в обе стороны. */
let pids: (number | null)[] = [];
let n = 0;
async function othersLive(when: string): Promise<void> {
  const list = await Promise.all((['wa', 'tg'] as const).map((net) => p.bridge(net)));
  assert.deepEqual(list.map((b) => [p.pid(b.net), b.state, b.version, b.numbers]), pids.map((pid) => [pid, 'on', '0.2612.0', 1]), when);
  const text = `${when}, ${++n}`;
  await Promise.all([p.says('wa', WA, { chat: CHAT_WA, text }), p.says('tg', TG, { chat: CHAT_TG, text })]);
  for (const [channel, chat] of [['whatsapp_bridge', CHAT_WA], ['telegram_bridge', CHAT_TG]]) await p.until(`${channel}: ${text}`, async () => (await texts((await dialogOf(channel, chat))!)).includes(text));
}

let id = '';
let dialog = '';
test('WhatsApp и Телеграм уже работают: программы стоят, номера подключены, клиенты пишут', async () => {
  const first = await p.publish(1, versions('0.2612.0'));
  assert.deepEqual(first.bridges.map((b) => [b.net, b.state, b.app]), [['wa', 'none', undefined], ['tg', 'none', null], ['ig', 'none', undefined]], 'ключи нужны только Телеграму');
  await ok(t.admin.put('/bridges/tg/app', { id: APP.id, hash: APP.hash }));
  for (const [net, channel, own, chat, name] of [['wa', 'whatsapp_bridge', WA, CHAT_WA, 'Мария'], ['tg', 'telegram_bridge', TG, CHAT_TG, 'Борис']] as const) {
    assert.equal((await p.ask(net, 'install')).state, 'on', p.log());
    const { id: account } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel, name: `Соседний ${net}`, data: net === 'wa' ? { vanish: 'wipe', calls: 'wait' } : { calls: 'wait' } }));
    if (net === 'tg') await p.tell(net, { do: 'asks', questions: [], self: { name: 'Магазин', username: 'shop_tg' } });
    await ok(t.admin.post(`/messengers/${account}/login`, { agree: 1 }));
    await p.until(`код ${net}`, async () => (await p.number(account)).login?.qr && (await p.tell(net, {})).waiting);
    await p.tell(net, { do: 'scan', phone: own });
    await p.until(`вход ${net}`, async () => (await p.number(account)).state === 'on');
    await p.says(net, own, { chat, name, text: 'Здравствуйте' });
    await p.until(`диалог ${net}`, async () => dialogOf(channel, chat));
  }
  pids = [p.pid('wa'), p.pid('tg')];
  assert.ok(pids.every(Boolean) && pids[0] !== pids[1]);
});

test('«Поставить»: третья программа встаёт рядом без ключей, соседи этого не замечают', async () => {
  const b = await p.ask('ig', 'install');
  assert.deepEqual([b.state, b.version, b.error, b.numbers], ['on', '0.2612.0', null, 0], p.log());
  assert.match(b.program.source!, /mautrix\/meta\/tree\/v0\.2612\.0$/);
  assert.ok(p.asked.includes('/mautrix/meta/releases/download/v0.2612.0/mautrix-instagram-amd64'));
  assert.ok((await p.notices()).includes('Instagram. Программа моста поставлена. Теперь подключите аккаунт на странице «Каналы»'));
  await p.until('пульс', async () => existsSync(p.at('run/pulse-ig.json')));
  assert.deepEqual(['wa', 'tg', 'ig'].map((net) => pulse(net).requests), [undefined, undefined, []], 'отметки о «Запросах» даёт только Instagram');
  assert.equal(new Set([...pids, p.pid('ig')]).size, 3, 'три программы сразу');
  await othersLive('после установки Instagram');
});

test('вход: имя и пароль, потом код. Пароль ушёл один раз и нигде не остался, старые чаты не появились', async () => {
  for (const [chat, name, nick] of [['17840000000000091', 'Давний', 'old_friend'], ['17840000000000092', 'Мама', 'mama_k']]) await insta('seed', chat, { name, nick }, ['Старое письмо'], { ago: 86_400_000 });
  await p.tell('ig', { do: 'set', with: { password: PASSWORD, steps: [{ ask: 'totp', code: CODE }] } });
  ({ id } = await ok(t.admin.post('/channels/accounts', { channel: 'instagram_bridge', name: 'Instagram магазина', data: { calls: 'wait' } })));
  assert.equal((await t.admin.post(`/messengers/${id}/login`, { agree: 0 })).status, 400, 'без согласия входа нет');
  await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1, personal: ['@mama_k'] }));
  const step = async (what: string, is: (l: NonNullable<NumberView['login']>) => boolean) => (await p.until(what, async () => { const l = (await p.number(id)).login; return l && is(l) && l; }));
  const answer = (key: string, values: Record<string, string>) => t.admin.post(`/messengers/${id}/login/step`, { key, values });
  const form = await step('форма', (l) => l.step === 'form');
  assert.deepEqual([form.form!.title, form.form!.fields.map((f) => f.id)], ['Войдите в Instagram', ['username', 'password']]);
  const sent = await ok<NumberView>(answer(form.key!, { username: 'shop', password: PASSWORD }));
  assert.ok(['sending', 'form'].includes(sent.login!.step), 'экран не ждёт Instagram');
  assert.equal((await answer(form.key!, { username: 'shop', password: PASSWORD })).status, 409, 'второй щелчок пароля не отправит');
  const asks = await step('вопрос о коде', (l) => l.step === 'form' && l.form!.fields[0].id === 'totp_code');
  assert.equal(asks.form!.title, 'Введите код из приложения для кодов');
  await ok(answer(asks.key!, { totp_code: '000000' }));
  const wrong = await step('код не подошёл', (l) => l.step === 'form' && !!l.form!.wrong);
  assert.match(wrong.form!.wrong!, /^Код не подошёл/);
  await ok(answer(wrong.key!, { totp_code: CODE }));
  await step('вошли', (l) => l.step === 'done');
  const now = await p.number(id);
  assert.deepEqual([now.state, now.nick, now.name, now.phone, now.missed, now.rest], ['on', 'shop', 'Магазин', '', null, undefined]);
  assert.equal((await p.tell('ig', {})).tries, 1);
  for (const x of [PASSWORD, CODE]) await nowhere(x);
  assert.ok(![p.log(), ...said].join('\n').includes(PASSWORD));
  await settle(t);
  for (const x of ['Старое письмо', 'old_friend']) assert.ok(!JSON.stringify(await ok(t.admin.get('/inbox'))).includes(x));
  assert.deepEqual((await ok<BridgesPage>(t.admin.get('/bridges'))).bridges.map((b) => [b.net, b.numbers]), [['wa', 1], ['tg', 1], ['ig', 1]]);
});

test('входящее и ответ во всех трёх сразу. Группа и «Личное» не попадают', async () => {
  await Promise.all([p.says('ig', IG, { chat: ANNA, name: 'Анна', nick: 'anna.k', text: 'Есть в наличии?' }), othersLive('пока пишут в Instagram')]);
  dialog = await p.until('диалог Instagram', async () => dialogOf('instagram_bridge', ANNA));
  const [row] = await t.sql`select label, name from contacts where channel = 'instagram_bridge' and address = ${ANNA}`;
  assert.deepEqual([row.label, row.name], ['@anna.k', 'Анна']);
  for (const news of [{ chat: '17840000000000077', group: 'Соседи', name: 'Соседи', text: 'Всем привет' }, { chat: '17840000000000092', text: 'Купи хлеб' }]) await p.tell('ig', { do: 'says', own: IG, news });
  await settle(t);
  for (const text of ['Всем привет', 'Купи хлеб']) await nowhere(text);
  await Promise.all([
    reply(dialog, 'Да, приезжайте', 'sent'),
    reply((await dialogOf('telegram_bridge', CHAT_TG))!, 'И вам добрый день', 'sent'),
    reply((await dialogOf('whatsapp_bridge', CHAT_WA))!, 'И вам здравствуйте', 'delivered'),
  ]);
  const { got, broken } = await p.tell('ig', {});
  const ours = got.find((e: { content?: { body?: string } }) => e.content?.body === 'Да, приезжайте');
  await p.tell('ig', { do: 'reads', own: IG, chat: ANNA, event: ours.event_id });
  await p.until('прочитано', async () => (await messages(dialog)).some((m) => m.text === 'Да, приезжайте' && m.status === 'read'));
  assert.equal(broken, '', 'такого запроса настоящий мост не пережил бы');
  await insta('story', IG, ANNA, 'А такая есть?');
  assert.ok((await p.until('ответ на историю', async () => (await texts(dialog)).find((x) => x.endsWith('А такая есть?'))))!.startsWith('Ответ на вашу историю'));
});

test('«Запросы»: сообщение потерялось, и люди узнают. «Забрать переписку» находит человека, сигнал снимается, ответ принимает запрос', async () => {
  await insta('request', IG, { chat: VERA, name: 'Вера', nick: 'vera', text: 'Можно вопрос?' }, { late: true });
  await p.until('сигнал', missed);
  assert.equal(await dialogOf('instagram_bridge', VERA), undefined);
  assert.equal((await p.notices()).filter((x) => /^«Instagram магазина»: похоже, в Instagram написал новый человек/.test(x)).length, 1);
  const places = await ok<PullPlace[]>(t.admin.get('/messengers/pull'));
  assert.deepEqual(places.map((x) => [x.id, x.channel, !!x.missed]), [[id, 'instagram_bridge', true]]);
  for (const x of ['Вера', 'vera', VERA]) assert.ok(!p.log().includes(x) && !JSON.stringify(pulse('ig')).includes(x), `вышло наружу: ${x}`);
  assert.equal((await t.admin.post(`/messengers/${id}/pull`, { nick: '@ver' })).status, 404, 'похожее имя не подходит');
  const { dialogId, known } = await ok<PulledChat>(t.admin.post(`/messengers/${id}/pull`, { nick: 'instagram.com/vera' }));
  assert.deepEqual([dialogId, known, await texts(dialogId)], [await dialogOf('instagram_bridge', VERA), undefined, ['Можно вопрос?']]);
  await p.until('сигнал снят', async () => (await missed()) === null);
  assert.deepEqual((await p.tell('ig', {})).accepted, [], 'человек об этом не узнал, запрос не принят');
  const card = (await ok(t.admin.get(`/inbox/${dialogId}`))).contacts[0];
  assert.equal(card.hint, 'Запрос на переписку. Ответите, и он будет принят');
  await reply(dialogId, 'Конечно, спрашивайте', 'sent');
  assert.deepEqual((await p.tell('ig', {})).accepted, [VERA]);
  // Второй раз: посмотрели на телефоне и сказали об этом.
  await insta('request', IG, { chat: '17840000000000007', name: 'Глеб', nick: 'gleb', text: 'Ау' }, { late: true });
  await p.until('второй сигнал', missed);
  await ok(t.admin.post(`/messengers/${id}/checked`, {}));
  await ok(t.admin.post(`/messengers/${id}/checked`, {}));
  assert.equal(await missed(), null);
  const journal = (await ok(t.admin.get('/audit'))).items as { action: string; entity: string; title: string }[];
  assert.deepEqual(journal.filter((x) => ['pull', 'look'].includes(x.action)).map((x) => [x.action, x.entity, x.title]), [['look', 'channel', 'Instagram магазина'], ['pull', 'dialog', 'Instagram магазина']], 'одно действие, одна запись');
  await othersLive('после «Запросов»');
});

test('обновление и возврат с кнопки: аккаунт на связи, переписка продолжается, о «Запросах» за перерыв напомнили', async () => {
  await p.publish(2, versions('0.2701.0', '0.2612.0'));
  const fresh = await p.ask('ig', 'update');
  assert.deepEqual([fresh.state, fresh.version, fresh.previous, fresh.error], ['on', '0.2701.0', '0.2612.0', null], p.log());
  await p.until('аккаунт на связи', async () => (await p.number(id)).state === 'on');
  await p.until('просьба проверить', async () => (await p.notices()).some((x) => x === '«Instagram магазина»: связи с Instagram не было, и сообщения новых людей могли не прийти. Проверьте «Запросы» на телефоне, где открыт этот аккаунт'));
  await p.says('ig', IG, { chat: ANNA, text: 'После обновления' });
  await p.until('сообщение после обновления', async () => (await texts(dialog)).includes('После обновления'));
  await reply(dialog, 'Слышим вас', 'sent');
  const old = await p.ask('ig', 'back');
  assert.deepEqual([old.state, old.version, old.error], ['on', '0.2612.0', null], p.log());
  await p.until('аккаунт на связи', async () => (await p.number(id)).state === 'on');
  await reply(dialog, 'И после возврата тоже', 'sent');
  assert.equal((await p.tell('ig', {})).tries, 0, 'сама CRM входить заново не пробовала');
  await othersLive('после обновления и возврата Instagram');
});

test('новая версия падает: служба сама возвращает прежнюю', async () => {
  await p.publish(3, versions('0.2702.0', '0.2701.0', '0.2612.0'));
  const b = await p.ask('ig', 'update', '0.2702.0');
  assert.deepEqual([b.state, b.version], ['on', '0.2612.0'], p.log());
  assert.match(b.error!, /Работает прежняя версия/);
  assert.ok((await p.notices()).some((x) => /^Instagram\. Обновить программу моста: не вышло/.test(x)));
  await p.until('аккаунт на связи', async () => (await p.number(id)).state === 'on');
  await reply(dialog, 'Мы на месте', 'sent');
  await othersLive('после неудачного обновления Instagram');
});

test('ИИ-агент видит все три моста и аккаунта, а в «Запросы» сам не ходит', async () => {
  const agent = await makeKey(t, t.admin, { scopes: { messengers: { '*': 'write' } } });
  const state = await agent.ok('bridges.state');
  assert.deepEqual(state.bridges.map((b: { net: string; state: string; needs_keys: boolean; numbers: number }) => [b.net, b.state, b.needs_keys, b.numbers]), [['wa', 'on', false, 1], ['tg', 'on', false, 1], ['ig', 'on', false, 1]]);
  const { items } = await agent.ok('messengers.numbers');
  assert.deepEqual(items.map((x: { channel: string; state: string; nick?: string }) => [x.channel, x.state, x.nick]), [['whatsapp_bridge', 'on', undefined], ['telegram_bridge', 'on', 'shop_tg'], ['instagram_bridge', 'on', 'shop']]);
});

test('отключение и удаление: от Instagram остаётся переписка, соседи работают дальше', async () => {
  const no = await t.admin.post('/bridges/ig/ask', { do: 'remove' });
  assert.deepEqual([no.status, no.body.error.message], [400, 'Сначала отключите аккаунты, которые работают через эту программу']);
  assert.deepEqual(await ok(t.admin.post(`/messengers/${id}/logout`)), { clean: true, text: 'Аккаунт отключён от CRM. Проверьте на телефоне «Где вы вошли»: устройства Google Pixel 8 Pro там быть не должно' });
  await ok(t.admin.del(`/channels/accounts/${id}`));
  assert.deepEqual(await ok(t.admin.get('/messengers/pull')), [], 'и кнопки «Забрать переписку» больше нет');
  const b = await p.ask('ig', 'remove');
  assert.deepEqual([b.state, b.version, b.numbers, p.pid('ig')], ['none', null, 0, null], p.log());
  for (const x of ['bridge/ig', 'state/bridge-ig.json', 'data/bridge/ig', 'programs/ig/0.2612.0']) assert.ok(!existsSync(p.at(x)), x);
  assert.deepEqual((await texts(dialog)).filter((x) => !x.startsWith('Ответ на вашу историю')), ['Есть в наличии?', 'Да, приезжайте', 'После обновления', 'Слышим вас', 'И после возврата тоже', 'Мы на месте']);
  await othersLive('после удаления Instagram');
  for (const secret of [PASSWORD, CODE, APP.hash, 'anna.k', 'Анна', IG]) assert.ok(!p.log().includes(secret), `в журнале службы лишнее: ${secret}`);
  for (const secret of [PASSWORD, CODE, APP.hash]) assert.ok(!said.join('\n').includes(secret), `в журнале CRM лишнее: ${secret}`);
});
