// Вход в Instagram, когда что-то идёт не так: ответ моста потерян, сервер перезапустили, отказов подряд много. Пароль при этом уходит в Instagram один раз, и сама CRM не выходит и не входит снова.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { INSTAGRAM } from '../src/modules/meta/instagram.ts';
import { patience, stopAnswers } from '../src/modules/messengers/login.ts';
import { ig } from '../src/modules/messengers/nets/ig.ts';
import { askStates } from '../src/modules/messengers/numbers.ts';
import { ok, settle, world, type World } from './channels-kit.ts';
import { answerInsta, connectInsta, enterInsta, FakeInsta } from './messengers-ig-kit.ts';
import { numberView, until, userOf, type Wire } from './messengers-kit.ts';

const b = new FakeInsta();
const OWN = b.own;
let w: World;
const said: string[] = [];
const loud = { error: console.error, log: console.log, warn: console.warn };
before(async () => {
  for (const k of ['error', 'log', 'warn'] as const) console[k] = (...list: unknown[]) => void said.push(list.map(String).join(' '));
  b.install();
  await b.start();
  w = await world();
  await settle(w.t);
});
after(async () => {
  Object.assign(console, loud);
  await w?.t.close();
  await b.remove();
});
const usual = { patience: { ...patience }, wait: ig.answerWait, life: ig.loginLife };
beforeEach(async () => {
  Object.assign(patience, usual.patience);
  Object.assign(ig, { answerWait: usual.wait, loginLife: usual.life });
  Object.assign(b, { steps: [], think: null, lose: 0, forgot: false, tries: 0, asked: [], wrongAs: 'email_password' });
  await w.t.sql`update messenger_accounts set refused = 0, rest_until = null`;
});

const made = async (name: string) => (await ok<{ id: string }>(w.t.admin.post('/channels/accounts', { channel: ig.channel, name, data: { calls: 'wait' } }))).id;
const drop = async (id: string) => { await ok(w.t.admin.del(`/channels/accounts/${id}`)); await until(w.t, async () => !b.logins.size); };
const form = async (id: string) => { await ok(w.t.admin.post(`/messengers/${id}/login`, { agree: 1 })); return until(w.t, async () => { const n = await numberView(w.t, id); return n.login?.step === 'form' && n; }); };
const send = async (id: string, key: string, values: Record<string, string> = { username: b.username, password: b.password }) => w.t.admin.post(`/messengers/${id}/login/step`, { key, values });
const done = (id: string) => until(w.t, async () => { const n = await numberView(w.t, id); return n.login?.step === 'done' && n; });
const step = (id: string, name: string) => until(w.t, async () => { const n = await numberView(w.t, id); return n.login?.step === name && n; });
/** Мост думает, пока его не отпустят. */
function hold(): () => void { let free = () => {}; b.think = new Promise<void>((go) => { free = () => { b.think = null; go(); }; }); return () => free(); }
const outs = () => b.asked.filter((x) => x.includes('/logout/')).length;
async function nowhere(words: string): Promise<void> {
  const tables = await w.t.sql<{ name: string }[]>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
  for (const { name } of tables) assert.equal((await w.t.sql`select 1 from ${w.t.sql(name)} x where strpos(x::text, ${words}) > 0 limit 1`).length, 0, `${words} осталось в ${name}`);
  assert.ok(!said.some((x) => x.includes(words)), 'в журнале');
}

test('экран не ждёт, пока Instagram думает: ответ приходит сразу, второй щелчок пароль не повторит', async () => {
  const id = await made('Долго');
  const n = await form(id);
  const free = hold();
  const t = Date.now();
  const r = await ok(send(id, n.login!.key!));
  assert.ok(Date.now() - t < 2000);
  assert.deepEqual([r.login.step, r.login.form, r.login.key], ['sending', undefined, undefined]);
  assert.equal((await send(id, n.login!.key!)).status, 409, 'второй щелчок');
  free();
  assert.equal((await done(id)).state, 'on');
  assert.equal(b.tries, 1);
  await nowhere(b.password);
  await drop(id);
});

test('ответ моста потерян несколько раз: переспрашиваем без пароля, вход один, и никто никого не выгоняет', async () => {
  Object.assign(patience, { ask: 400, again: 50 });
  const id = await made('Обрывы');
  const n = await form(id);
  b.lose = 3;
  await ok(send(id, n.login!.key!));
  await done(id);
  const asks = b.asked.filter((x) => x.endsWith('/user_input')).length;
  assert.deepEqual([b.tries, outs(), asks], [1, 0, 4]);
  await nowhere(b.password);
  await drop(id);
});

test('мост думает дольше, чем живёт соединение: вход завершён, пароль второй раз не ушёл', async () => {
  Object.assign(patience, { ask: 200, again: 50 });
  const id = await made('Три минуты');
  const n = await form(id);
  const free = hold();
  await ok(send(id, n.login!.key!));
  await sleep(1200);
  assert.equal((await numberView(w.t, id)).login!.step, 'sending');
  free();
  await done(id);
  assert.deepEqual([b.tries, outs()], [1, 0]);
  await drop(id);
});

test('не дождались совсем, а аккаунт потом вошёл: он подхвачен, выгонять его не стали, и сказанное за это время не пропало', async () => {
  Object.assign(patience, { ask: 200, again: 50 });
  ig.answerWait = 700;
  const id = await made('Опоздавший');
  const n = await form(id);
  const free = hold();
  await ok(send(id, n.login!.key!));
  const late = await step(id, 'failed');
  assert.match(late.login!.why!, /не ответил вовремя.+«Где вы вошли»/);
  // Написали, пока CRM ещё не знала, что уже вошла.
  b.seed('9001', { name: 'Ранняя', nick: 'early' }, [{ chat: '9001', text: 'Вы открыты?', ts: Date.now() }]);
  free();
  await done(id);
  assert.deepEqual([b.tries, outs(), (await numberView(w.t, id)).state], [1, 0, 'on']);
  await until(w.t, async () => (await w.t.sql`select 1 from client_messages where text = 'Вы открыты?'`).length);
  await drop(id);
  b.chats.clear();
});

test('сервер остановили, пока Instagram проверял пароль: вход доводит следующий процесс, пароль ему не нужен', async () => {
  Object.assign(patience, { ask: 600, again: 50, spare: 300 });
  const id = await made('Перезапуск');
  const n = await form(id);
  const free = hold();
  await ok(send(id, n.login!.key!));
  await until(w.t, async () => b.tries === 1);
  // Тот же вызов делает остановка сервера.
  stopAnswers(w.t.sql);
  await sleep(100);
  assert.equal((await numberView(w.t, id)).login!.step, 'sending');
  free();
  await done(id);
  assert.deepEqual([b.tries, outs()], [1, 0]);
  await drop(id);
});

test('мост перезапустили посреди входа: вошедший аккаунт узнаём у него самого, а если его нет, говорим, что неизвестно', async () => {
  Object.assign(patience, { ask: 400, again: 50 });
  const id = await made('Забыл');
  let n = await form(id);
  b.lose = 1;
  // Ответ потерян, а до повтора мост всё забыл: остался только сам аккаунт.
  b.early = async () => { b.forgot = true; };
  await ok(send(id, n.login!.key!));
  await done(id);
  b.early = null;
  assert.deepEqual([b.tries, outs()], [1, 0]);
  await ok(w.t.admin.post(`/messengers/${id}/logout`, {}));
  Object.assign(b, { asked: [], forgot: false, lose: 1 });
  n = await form(id);
  b.early = async () => { b.logins.clear(); b.forgot = true; };
  await ok(send(id, n.login!.key!));
  assert.match((await step(id, 'failed')).login!.why!, /вошла ли CRM, неизвестно/);
  b.early = null;
  const [m] = await w.t.sql`select refused, rest_until from messenger_accounts where account_id = ${id}`;
  assert.deepEqual([m.refused, m.rest_until, outs()], [0, null, 0], 'это не отказ');
  b.forgot = false;
  await ok(w.t.admin.del(`/channels/accounts/${id}`));
});

test('мост перезапустили, пока человек вписывал пароль: до Instagram он не дошёл, и вход можно начать сразу', async () => {
  const id = await made('Форма устарела');
  const n = await form(id);
  b.forgot = true;
  await ok(send(id, n.login!.key!));
  const { login } = await step(id, 'failed');
  assert.match(login!.why!, /^Вход прервался: программу моста в это время перезапустили.+войдите снова$/);
  assert.equal(login!.retry, 'free', 'гадать, вошла ли CRM, и ждать незачем');
  assert.deepEqual([b.tries, outs()], [0, 0]);
  b.forgot = false;
  assert.ok((await form(id)).login!.key, 'новый вход начинается сразу');
  await drop(id);
});

test('мост запустили заново, пока форма открыта: о прерванном входе говорим сразу, а не после пароля', async () => {
  const id = await made('Обновили CRM');
  const n = await form(id);
  await sleep(3500);
  assert.equal((await numberView(w.t, id)).login?.step, 'form', 'мост прежний, и форма ждёт человека сколько нужно');
  Object.assign(b, { starts: Date.now() });
  const { login } = await step(id, 'failed');
  assert.match(login!.why!, /^Вход прервался: программу моста в это время перезапустили/);
  assert.equal(login!.retry, 'free');
  assert.equal((await send(id, n.login!.key!)).status, 409, 'пароль в такую форму уже не отправить');
  assert.deepEqual([b.tries, outs()], [0, 0]);
  const next = await form(id);
  await sleep(3500);
  assert.equal((await numberView(w.t, id)).login?.key, next.login!.key, 'новая форма этого моста остаётся');
  await drop(id);
});

test('чем кончился прошлый вход, неизвестно, и человек нажал «Войти» снова: аккаунт уже внутри, второго входа нет', async () => {
  Object.assign(patience, { ask: 200, again: 50 });
  const id = await made('Дважды');
  const n = await form(id);
  // Ответ потерян, мост перезапустили, и вошедший аккаунт он показал не сразу.
  b.lose = 1;
  b.early = async () => { b.logins.clear(); b.forgot = true; };
  await ok(send(id, n.login!.key!));
  await step(id, 'failed');
  Object.assign(b, { early: null, forgot: false });
  b.logins.set(userOf(id), { phone: OWN, state: 'CONNECTED', profile: { name: 'Магазин', username: 'shop' } });
  b.asked = [];
  await ok(w.t.admin.post(`/messengers/${id}/login`, { agree: 1 }));
  await done(id);
  assert.ok(!b.asked.some((x) => x.includes('/login/start/')), 'нового входа не начинали');
  await drop(id);
});

test('человек остановил вход, пока мост думал: аккаунта в мосте не остаётся', async () => {
  const id = await made('Передумали');
  const n = await form(id);
  const free = hold();
  await ok(send(id, n.login!.key!));
  await until(w.t, async () => b.tries === 1);
  await ok(w.t.admin.del(`/messengers/${id}/login`));
  free();
  await sleep(300);
  await settle(w.t);
  assert.equal((await numberView(w.t, id)).login!.step, 'canceled');
  assert.equal(b.logins.size, 0);
  await ok(w.t.admin.del(`/channels/accounts/${id}`));
});

test('три отказа подряд: вход закрыт на час, и четвёртый пароль в Instagram не уходит', async () => {
  const id = await made('Отказы');
  let n = await enterInsta(w.t, b, id, { password: 'мимо-1' });
  assert.equal(n.login!.step, 'form');
  assert.doesNotMatch(n.login!.form!.wrong!, /Ещё одна ошибка/);
  n = await answerInsta(w.t, id, n, { username: 'shop', password: 'мимо-2' });
  assert.deepEqual([n.login!.step, n.rest], ['form', undefined]);
  assert.match(n.login!.form!.wrong!, /^Instagram не принял имя или пароль.+\. Ещё одна ошибка, и CRM закроет вход на час$/, 'о закрытом входе сказано заранее');
  n = await answerInsta(w.t, id, n, { username: 'shop', password: 'мимо-3' });
  assert.equal(n.login!.step, 'failed');
  assert.match(n.login!.why!, /^Instagram не принял имя или пароль.+Вход закрыт до .+ за взлом/);
  assert.equal(n.login!.retry, 'rest');
  const left = Date.parse(n.rest!) - Date.now();
  assert.ok(left > 58 * 60_000 && left < 62 * 60_000, 'час');
  const r = await w.t.admin.post(`/messengers/${id}/login`, { agree: 1 });
  assert.equal(r.status, 409);
  assert.match(r.body.error.message, /^Вход закрыт до /);
  assert.equal(b.tries, 3);
  // Час прошёл: счёт начинается заново, а удачный вход его стирает.
  await w.t.sql`update messenger_accounts set rest_until = now() - interval '1 second' where account_id = ${id}`;
  n = await enterInsta(w.t, b, id, { password: 'мимо-4' });
  assert.deepEqual([n.login!.step, n.rest], ['form', undefined]);
  n = await answerInsta(w.t, id, n, { username: 'shop', password: b.password });
  assert.equal(n.login!.step, 'done');
  assert.equal((await w.t.sql`select refused from messenger_accounts where account_id = ${id}`)[0].refused, 0);
  for (const x of ['мимо-1', 'мимо-2', 'мимо-3', 'мимо-4']) await nowhere(x);
  await drop(id);
});

test('просьба подождать и просьба подтвердить закрывают вход сразу, обрыв до Instagram отказом не считается', async () => {
  const id = await made('Сразу');
  for (const [fail, rest, retry, why] of [
    ['FI.MAU.META_CAA_REQUEST_FAILED', false, 'free', /^До Instagram не достучались/], ['FI.MAU.META_PHONE_NUMBER', false, 'free', /латинскими буквами$/], ['FI.MAU.META_MATRIX_ID', false, 'free', /латинскими буквами$/], ['FI.MAU.META_UNKNOWN_THING', false, undefined, /Код: META_UNKNOWN_THING$/],
    ['FI.MAU.META_ACCOUNT_SUSPENDED', false, 'later', /заблокировал/], ['FI.MAU.META_INBOX_LOAD_FAILED', false, 'later', /через час$/], ['FI.MAU.META_NO_SUPPORTED_MFA', false, 'later', /через сутки$/],
    ['FI.MAU.META_RATE_LIMITED', true, 'rest', /^Слишком много попыток.+несколько часов\. CRM снова пустит в .+, но лучше подождать несколько часов$/], ['FI.MAU.META_CHALLENGE_ERROR', true, 'rest', /подтвердить, что это вы.+\. Вход закрыт до .+ за взлом$/],
  ] as const) {
    await w.t.sql`update messenger_accounts set refused = 0, rest_until = null where account_id = ${id}`;
    b.steps = [{ fail }];
    const n = await enterInsta(w.t, b, id);
    assert.deepEqual([n.login!.step, !!n.rest, n.login!.retry], ['failed', rest, retry], fail);
    assert.match(n.login!.why!, why, fail);
    const [m] = await w.t.sql`select refused from messenger_accounts where account_id = ${id}`;
    assert.equal(m.refused, rest || retry === 'free' ? 0 : 1, fail);
  }
  await ok(w.t.admin.del(`/channels/accounts/${id}`));
});

test('неверный пароль отдельной страницей и окном с кнопками: тот же отказ', async () => {
  const id = await made('Виды');
  b.wrongAs = 'password';
  let n = await enterInsta(w.t, b, id, { password: 'мимо' });
  assert.deepEqual([n.login!.form!.fields.map((f) => f.id), !!n.login!.form!.wrong], [['password'], true]);
  b.wrongAs = 'dialog';
  n = await enterInsta(w.t, b, id, { password: 'мимо' });
  const { title, text, fields } = n.login!.form!;
  assert.deepEqual([title, fields[0].options!.map((o) => o.name)], ['Пароль не подошёл', ['Ввести пароль ещё раз', 'Пароль забыт']]);
  assert.match(text!, /^Instagram не принял имя или пароль/);
  n = await answerInsta(w.t, id, n, { dialog_action: 'OK' });
  assert.ok(n.login!.form!.wrong);
  assert.equal((await w.t.sql`select refused from messenger_accounts where account_id = ${id}`)[0].refused, 2);
  await ok(w.t.admin.del(`/messengers/${id}/login`));
  await ok(w.t.admin.del(`/channels/accounts/${id}`));
});

test('вместо @имени название или телефон: до Instagram это не уходит и попыткой не считается', async () => {
  const id = await made('Название');
  const n = await form(id);
  const [name] = n.login!.form!.fields;
  assert.match(name.hint!, /Название и телефон не подойдут/);
  const fits = new RegExp(`^(?:${name.fits})$`);
  for (const x of ['Магазин Ромашка', 'romashka shop', '+1 202 555 0111', '12025550111', 'ромашка', 'https://instagram.com/romashka']) {
    assert.equal(fits.test(x), false, x);
    const r = await send(id, n.login!.key!, { username: x, password: b.password });
    assert.deepEqual([r.status, /не похоже ни на @имя, ни на почту/.test(r.body.error.fields.username)], [400, true], x);
  }
  for (const x of ['romashka_shop', '@Romashka.Shop ', '7mebel', 'shop@example.com']) assert.ok(fits.test(x), x);
  assert.equal(b.tries, 0);
  await ok(send(id, n.login!.key!));
  await done(id);
  await drop(id);
});

test('вход остановили, когда пароль уже ушёл: попытка посчитана, и со вторым подключением счёт не начинается заново', async () => {
  const id = await made('Нетерпеливый');
  for (let i = 1; i <= 3; i++) {
    const n = await form(id);
    const free = hold();
    await ok(send(id, n.login!.key!, { username: 'shop', password: 'мимо' }));
    await until(w.t, async () => b.tries === i);
    await ok(w.t.admin.del(`/messengers/${id}/login`));
    free();
    await sleep(100);
    await settle(w.t);
  }
  const other = await made('Второе');
  for (const x of [id, other]) {
    const r = await w.t.admin.post(`/messengers/${x}/login`, { agree: 1 });
    assert.deepEqual([r.status, /^Вход закрыт до /.test(r.body.error.message), !!(await numberView(w.t, x)).rest], [409, true, true]);
  }
  assert.equal(b.tries, 3);
  // Остановили на пустой форме: в Instagram ничего не уходило.
  await w.t.sql`update messenger_accounts set rest_until = null`;
  await form(other);
  await ok(w.t.admin.del(`/messengers/${other}/login`));
  assert.equal((await w.t.sql`select refused from messenger_accounts where account_id = ${other}`)[0].refused, 0);
  for (const x of [id, other]) await ok(w.t.admin.del(`/channels/accounts/${x}`));
});

/** Ответа ждали и не дождались, человек нажал «Войти» снова, а прежний вход в мосте ещё идёт: настоящий его не бросает. */
async function twice(name: string) {
  Object.assign(patience, { ask: 200, again: 50 });
  ig.answerWait = 700;
  const id = await made(name);
  const n = await form(id);
  const free = hold();
  await ok(send(id, n.login!.key!));
  await step(id, 'failed');
  const now = await form(id);
  ig.answerWait = usual.wait;
  return { id, key: now.login!.key!, free, comes: async () => { b.logins.set(userOf(id), { phone: OWN, state: 'CONNECTED', profile: { name: 'Магазин', username: 'shop' } }); await b.tell(userOf(id), 'CONNECTED'); } };
}
test('прежний вход удался, пока на экране новая форма: второй пароль не нужен, аккаунт подключён', async () => {
  const x = await twice('Призрак');
  await x.comes();
  assert.equal((await done(x.id)).state, 'on');
  assert.deepEqual([b.tries, outs()], [1, 0]);
  x.free();
  await drop(x.id);
});
test('прежний вход удался за миг до второго пароля: в Instagram он не ушёл', async () => {
  const x = await twice('Миг');
  // Мост о связи ещё не рассказал, и сокет об этом не знает.
  b.logins.set(userOf(x.id), { phone: OWN, state: 'CONNECTED', profile: { name: 'Магазин', username: 'shop' } });
  const r = await send(x.id, x.key);
  assert.ok(r.status === 200 || r.status === 409);
  await done(x.id);
  assert.deepEqual([b.tries, outs()], [1, 0]);
  x.free();
  await drop(x.id);
});
test('прежний вход удался, а новый человек остановил: в мосте не остаётся аккаунта, о котором CRM не знает', async () => {
  const x = await twice('Лишний');
  await ok(w.t.admin.del(`/messengers/${x.id}/login`));
  // Вошёл уже после остановки, и рассказ моста об этом не дошёл.
  b.logins.set(userOf(x.id), { phone: OWN, state: 'CONNECTED', profile: { name: 'Магазин', username: 'shop' } });
  await askStates(w.t.sql, ig, b.door);
  await until(w.t, async () => !b.logins.size);
  assert.equal((await numberView(w.t, x.id)).state, 'new');
  x.free();
  await ok(w.t.admin.del(`/channels/accounts/${x.id}`));
});
test('второй пароль не подошёл, а прежний вход всё-таки удался: его и доводим до конца', async () => {
  const x = await twice('Второй мимо');
  x.free();
  await sleep(50);
  b.steps = [{ fail: 'FI.MAU.META_UNKNOWN_THING' }];
  await ok(send(x.id, x.key));
  await step(x.id, 'failed');
  await x.comes();
  assert.equal((await done(x.id)).state, 'on');
  assert.equal(outs(), 0);
  await drop(x.id);
});

test('подтверждение на телефоне: соединение с мостом оборвалось, а человек подтвердил', async () => {
  Object.assign(patience, { again: 50 });
  const id = await made('Телефон');
  b.steps = [{ ask: 'afad_wait' }];
  const n = await enterInsta(w.t, b, id);
  assert.equal(n.login!.step, 'wait');
  await until(w.t, async () => b.waiting());
  b.lose = 1;
  b.confirm();
  await done(id);
  assert.deepEqual([b.tries, outs()], [1, 0]);
  await drop(id);
});

test('официальный Instagram с тем же @именем не подключить, пока аккаунт вошёл сюда именем и паролем', async () => {
  const id = await connectInsta(w.t, b, 'Через мост');
  const { sql } = w.t;
  const [a] = await sql<{ id: string }[]>`insert into channel_accounts (channel, account, name) values (${INSTAGRAM}, 'ig-x', 'Официальный') returning id`;
  const { getChannel } = await import('../src/core/channels.ts');
  const { loadAccount } = await import('../src/core/accounts.ts');
  const { sealSecret } = await import('../src/core/security.ts');
  await sql`update channel_accounts set data = ${sql.json({ appId: '1' })}, secret = ${sealSecret(JSON.stringify({ token: 'IGAA-x', appSecret: 'y' }))} where id = ${a.id}`;
  const real = globalThis.fetch;
  // Meta не спрашиваем: отвечаем за неё сами.
  globalThis.fetch = (async () => new Response(JSON.stringify({ user_id: '1789', username: 'Shop' }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  try {
    await assert.rejects(async () => getChannel(INSTAGRAM)!.connect!.check!(sql, await loadAccount(sql, a.id)), /уже подключён именем и паролем, здесь он называется «Через мост»/);
  } finally {
    globalThis.fetch = real;
  }
  assert.equal((await sql`select 1 from meta_accounts where account_id = ${a.id}`).length, 0, 'от попытки ничего не осталось');
  await sql`delete from channel_accounts where id = ${a.id}`;
  await drop(id);
});

test('@имя узнали позже входа, а аккаунт уже есть официально: администратору об этом сказано', async () => {
  patience.nick = 100;
  b.nickAfter = 60_000;
  const { sql } = w.t;
  const [a] = await sql<{ id: string }[]>`insert into channel_accounts (channel, account, name) values (${INSTAGRAM}, 'ig-y', 'Раньше') returning id`;
  await sql`insert into meta_accounts (account_id, channel, key, info) values (${a.id}, ${INSTAGRAM}, '1790', ${sql.json({ username: 'shop' })})`;
  const id = await connectInsta(w.t, b, 'Без имени');
  assert.equal((await numberView(w.t, id)).nick, undefined);
  (b.logins.get(userOf(id))!.profile as Wire).username = 'shop';
  await askStates(sql, ig, b.door);
  assert.equal((await numberView(w.t, id)).nick, 'shop');
  const { body } = await w.t.admin.get('/notifications');
  assert.match(JSON.stringify(body), /уже подключён официально, здесь он называется «Раньше»/);
  b.nickAfter = 200;
  await sql`delete from channel_accounts where id = ${a.id}`;
  await drop(id);
});
