// Приёмка, пункт 42. Один процесс с телефоном, номером карты и паролем: четыре участника, у каждого своя картина, и ровно та, которую выбрал автор.
// Закрытое ищем везде, куда оно могло уйти само: в каждом ответе сервера, в письме, у бота и в выгрузке. По одному полю и по каждому выходу отдельно: sight.test.ts.
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { after, before, test } from 'node:test';
import type { FormField, Step } from '@crm/shared/process';
import { emptyReport } from '@crm/shared/report';
import type { FieldSight, Show } from '@crm/shared/sight';
import { makeBase, ok, publish, start } from './bricks-kit.ts';
import { crawl, leaks, roleFor } from './guard-kit.ts';
import { addBox, deliverAll, mailServer, textOf, type Post } from './mail-kit.ts';
import { calm, connect, link, telegram, testApp, type Client, type Phone, type Telegram, type TestApp } from './telegram-kit.ts';

let t: TestApp;
let post: Post;
let tg: Telegram;
let [seller, master, cashier, watcher]: Client[] = [];
const phones = new Map<Client, Phone>();
const PHONE = '+15550134977';
const CARD = '4000 0566 5566 5556';
const WORD = 'Замок-9137-север';
/** Как эти же значения могли бы записать иначе. */
const raw = { phone: ['5550134977', '555 013 4977', '555-013-4977', '(555) 013-4977', '555 0134977'], card: [CARD, CARD.replaceAll(' ', '')], word: [WORD] };
const see = (rest: Show, who: Record<string, Show>, more: object = {}): FieldSight => ({ rest, who: Object.entries(who).map(([w, show]) => ({ who: w as never, show })), ...more });

before(async () => {
  t = await testApp();
  [post, tg] = [await mailServer(), await telegram()];
  const box = await addBox(t, post, 'crm@crm.test');
  // Самое открытое, что может включить администратор: письма и бот с подробностями.
  await ok(t.admin.put('/mail/settings', { systemBoxId: box, details: true }));
  const bot = tg.bot(8042, 'staff_bot');
  await connect(t, bot);
  const other = await makeBase(t, { Имя: { type: 'text' } });
  const none = { view: 'none', create: false, edit: 'none' } as const;
  await roleFor(t, 'works', other.id, none, [{ object: 'kind', id: '*', rights: { start: true, watch: 'none', edit: false } }]);
  await roleFor(t, 'sees', other.id, none, [{ object: 'kind', id: '*', rights: { start: false, watch: 'all', edit: false } }, { object: 'cap', id: 'reports', rights: true }]);
  const people = [];
  for (const [i, name] of ['Продавец', 'Мастер', 'Кассир', 'Наблюдатель'].entries()) {
    const who = await t.user({ roles: [i === 3 ? 'sees' : 'works'], team: 'Команда 1', name });
    await t.sql`insert into signin_contacts (user_id, kind, value) values (${who.id}, 'email', ${`p${i}@mail.test`})`;
    await ok(who.put('/mail/mine', { kinds: ['task', 'approval', 'message'] }));
    phones.set(who, await link(t, tg, who, bot, 700 + i));
    people.push(who);
  }
  [seller, master, cashier, watcher] = people;
});
after(async () => {
  await t.close();
  await Promise.all([tg.close(), post.close()]);
});

test('телефон, карта и пароль: каждый видит то, что выбрал автор, а закрытого нет ни в ответах, ни в письме, ни у бота, ни в выгрузке', async () => {
  const form = [
    { id: 'what', name: 'Что сделать', type: 'text', required: true },
    { id: 'phone', name: 'Телефон клиента', type: 'phone', required: true, see: see('dots', { starter: 'full', 'step:go': 'full' }, { opens: [] }) },
    { id: 'card', name: 'Номер карты', type: 'text', required: true, see: see('none', { starter: 'dots', 'step:pay': 'full' }, { opens: [] }) },
    { id: 'word', name: 'Пароль от замка', type: 'secret', required: true, see: see('none', { 'step:go': 'dots' }, { open: 'button', opens: ['step:go'] }) },
  ] as unknown as FormField[];
  const all = 'Дело: {{data.what}}, телефон {{data.phone}}, карта {{data.card}}';
  const process = await publish(t, {
    title: 'Замок: {{data.what}} {{data.phone}}', form,
    steps: [
      { id: 'tell', kind: 'notify', who: { kind: 'user', userId: watcher.id }, text: all },
      { id: 'go', kind: 'task', who: { kind: 'user', userId: master.id }, action: 'меняет замок', form: [{ id: 'done', name: 'Что сделано', type: 'text' }], due: null, late: 'remind', watchers: [] },
      { id: 'pay', kind: 'approval', who: { kind: 'user', userId: cashier.id }, action: 'возвращает залог', form: [], mode: 'one', due: null, reject: null, watchers: [] },
    ] as unknown as Step[],
  });
  await ok(t.admin.put('/telegram/settings', { ...(await ok(t.admin.get('/telegram'))).settings, details: [process] }));
  const id = await start(seller, process, { data: { what: 'сменить замок', phone: PHONE, card: CARD, word: WORD } });
  await calm(t, tg);
  const taskOf = async (who: Client) => (await ok(who.get('/tasks'))).find((x: { requestId: string }) => x.requestId === id);
  const masters = await taskOf(master);
  const atMaster = await ok(master.get(`/tasks/${masters.id}`));

  // Мастер открывает пароль кнопкой, это остаётся в журнале. Остальным он не откроется.
  assert.equal((await ok(master.post(`/requests/${id}/reveal`, { field: 'word' }))).value, WORD);
  for (const who of [seller, cashier, watcher]) assert.ok((await who.post(`/requests/${id}/reveal`, { field: 'word' })).status >= 400);
  for (const [who, field] of [[watcher, 'phone'], [cashier, 'phone'], [seller, 'card'], [master, 'card'], [watcher, 'card']] as const) assert.ok((await who.post(`/requests/${id}/reveal`, { field })).status >= 400, field);
  assert.ok((await t.sql`select 1 from audit_log where user_id = ${master.id} and data::text like '%word%'`).length + (await t.sql`select 1 from reveals where user_id = ${master.id}`.catch(() => [])).length > 0, 'открытие пароля записано');

  await ok(master.post(`/tasks/${masters.id}/complete`, { data: { done: 'сменил' } }));
  await calm(t, tg);
  assert.ok(await taskOf(cashier), 'очередь дошла до кассира');
  await t.sql`update mail_jobs set next_at = now()`;
  await deliverAll(t);

  // Что видно в заявке: целиком, точками или поля нет совсем.
  const picture = async (who: Client) => {
    const r = await ok(who.get(`/requests/${id}`));
    const text = JSON.stringify(r);
    return Object.fromEntries((['phone', 'card', 'word'] as const).map((f) => [f, leaks(text, raw[f]).length ? 'целиком' : r.fields.some((x: FormField) => x.id === f) ? 'точками' : 'нет']));
  };
  assert.deepEqual(await picture(seller), { phone: 'целиком', card: 'точками', word: 'нет' });
  assert.deepEqual(await picture(master), { phone: 'целиком', card: 'нет', word: 'точками' });
  assert.deepEqual(await picture(cashier), { phone: 'точками', card: 'целиком', word: 'нет' });
  assert.deepEqual(await picture(watcher), { phone: 'точками', card: 'нет', word: 'нет' });
  assert.ok(leaks(JSON.stringify(atMaster), raw.phone).length && !leaks(JSON.stringify(atMaster), [...raw.card, ...raw.word]).length, 'в самой задаче то же самое');

  // Чего человек видеть не должен, нет ни по одному адресу сервера.
  const shut = new Map<Client, string[]>([[seller, [...raw.card, ...raw.word]], [master, [...raw.card, ...raw.word]], [cashier, [...raw.phone, ...raw.word]], [watcher, [...raw.phone, ...raw.card, ...raw.word]]]);
  const about = (await t.sql<{ id: string }[]>`select id::text as id from tasks where request_id = ${id} union all select id::text as id from notifications where link like ${`%${id}%`} or text like '%замок%'`).map((x) => x.id);
  for (const [who, words] of shut) {
    // Кому не открыто ничего, обходит все известные номера, остальные всё, что относится к этой заявке.
    const seen = await crawl(t, who, words, who === watcher ? undefined : [id, process, who.id, ...about]);
    assert.ok(seen.opened > 40, `открылось ${seen.opened}`);
    assert.deepEqual(seen.found, []);
  }

  // Письма и бот: каждому своё, закрытого нет, а открытая часть дошла.
  for (const [i, [who, words]] of [...shut].entries()) {
    const letters = post.sent.filter((x) => x.to === `p${i}@mail.test`).map((x) => `${x.source}\n${textOf(x.source)}\n${textOf(x.source, 'html')}`).join('\n');
    const said = JSON.stringify(phones.get(who)!.got.map((c) => c.params));
    assert.deepEqual([leaks(letters, words), leaks(said, words)], [[], []], `участник ${i}`);
    if (who !== seller) assert.deepEqual([letters.includes('сменить замок'), said.includes('сменить замок')], [true, true], `участнику ${i} написали и письмом, и ботом`);
  }

  // Выгрузка отчёта по заявкам у того, кто видит их все.
  const config = { ...emptyReport('requests', process), period: { field: null, kind: 'all' }, measures: [{ id: 'n', name: 'Сколько', fn: 'count', field: null }] };
  const { id: report } = await ok(watcher.post('/reports', { name: 'Все заявки', about: '', config }));
  const x = await t.app.inject({ method: 'POST', url: `/api/data/reports/${report}/export`, headers: { cookie: watcher.cookie, 'x-crm': '1' }, payload: {} });
  assert.equal(x.statusCode, 200, x.body.slice(0, 300));
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(x.rawPayload as never);
  const cells: string[] = [];
  book.eachSheet((s) => s.eachRow((r) => cells.push(JSON.stringify(r.values))));
  assert.ok(cells.length > 0);
  assert.deepEqual(leaks(cells.join('\n'), shut.get(watcher)!), []);
});
