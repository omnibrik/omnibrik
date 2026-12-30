// Покупатель получает все ключи своего заказа: и на странице, и в сообщении. Возвращённую строку ему уже не показывают, чужую тем более.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { makeStep } from '@crm/shared/steps';
import { receive, registerChannel } from '../src/core/channels.ts';
import { each, makeBase, ok, publish, testApp, turn, until, type Client, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let goods: Awaited<ReturnType<typeof makeBase<'Товар' | 'Код'>>>;
let seller: Client;
let n = 0;
const sent: { address: string; text: string }[] = [];
const kit = (kind: Parameters<typeof makeStep>[0], o: object) => ({ ...makeStep(kind), ...o }) as never;
const outside = async (method: 'GET' | 'POST', url: string, payload?: object) => t.app.inject({ method, url: `/api${url}`, ...(payload ? { payload } : {}) });

before(async () => {
  t = await testApp();
  registerChannel({ id: 'chat', name: 'Чат', icon: 'message-circle', address: 'id', limits: { text: 4000, files: 5, fileBytes: 1e6 } as never, send: async (m: any) => { sent.push({ address: m.address, text: m.text }); return { externalId: `m${sent.length}` } as never; } });
  goods = await makeBase(t, { Товар: { type: 'text' }, Код: { type: 'secret', unique: true } });
  for (let i = 1; i <= 9; i++) await goods.add({ Товар: 'Игра', Код: `KEY-${i}` });
  seller = await t.user({ roles: ['lead'], team: 'Команда 1' });
});
after(() => t.close());

/** Прежние процессы не должны начинаться с новых сообщений. */
const rest = () => t.sql`update processes set archived_at = now() where archived_at is null`;
/** Заказ начинается с сообщения покупателя: продавец получает строки, покупатель сообщение и страницу. */
async function order(perTake: number, more: object[] = []) {
  await rest();
  const code = `step.vydacha.${goods.f.Код}`;
  const process = await publish(t, {
    start: { kind: 'client', on: 'any', baseId: null, channels: [], words: [] } as never, form: [], title: 'Заказ',
    steps: [
      kit('issue', { id: 'vydacha', baseId: goods.id, who: { kind: 'user', userId: seller.id }, perTake, perDay: null, order: 'old' }),
      ...(more as never[]),
      kit('message', { id: 'pismo', text: `Ваши ключи:\n{{${code}}}\nСпасибо`, reveal: [code] }),
      kit('task', { id: 'stranica', who: { kind: 'external', label: 'Покупатель' }, action: 'получает заказ', form: [], reveal: [code] }),
    ],
  });
  const address = `buyer-${++n}`;
  await t.sql.begin((tx) => receive(tx, { channel: 'chat', address, name: 'Покупатель', text: 'Хочу игру', externalId: `in-${n}` } as never));
  const page = async () => (await t.sql<{ token: string; request_id: string }[]>`select x.token, x.request_id from tasks x join requests r on r.id = x.request_id where r.process_id = ${process} and x.token is not null and x.status = 'open'`)[0];
  return { process, address, page };
}
const letters = (address: string) => sent.filter((m) => m.address === address).map((m) => m.text);
/** Что покупатель откроет на своей странице. */
async function opened(token: string): Promise<string[]> {
  const list = (await outside('GET', `/x/${token}`)).json().hidden ?? [];
  const out: string[] = [];
  for (const x of list) out.push((await outside('POST', `/x/${token}/reveal`, { n: x.n, ...(x.row ? { row: x.row } : {}) })).json().value);
  return out.sort();
}

test('три ключа в заказе: все три и в сообщении, и на странице', async () => {
  const o = await order(3);
  await until(t, 'страница готова', async () => !!(await o.page()));
  await until(t, 'сообщение ушло', async () => letters(o.address).length > 0);
  assert.deepEqual(letters(o.address), ['Ваши ключи:\nKEY-1\nKEY-2\nKEY-3\nСпасибо']);
  const { token, request_id: id } = await o.page();
  assert.deepEqual(await opened(token), ['KEY-1', 'KEY-2', 'KEY-3']);
  // Своим людям в переписке и в истории видны точки, а выдача каждого ключа отмечена один раз.
  const [kept] = await t.sql`select text from client_messages where request_id = ${id} and step_id is not null`;
  assert.equal(kept.text, 'Ваши ключи:\n•••\n•••\n•••\nСпасибо');
  assert.equal((await t.sql`select count(*)::int as n from secret_handouts where request_id = ${id}`)[0].n, 3);
  assert.ok(!JSON.stringify(await t.sql`select text, data from request_log where request_id = ${id}`).includes('KEY-'));

  // Строку забрали в базу: её ключ мог уже уйти другому. Добавленную руководителем покупатель видит.
  const [first] = await t.sql`select i.id from issued_rows i join rows r on r.id = i.row_id where i.request_id = ${id} order by r.no limit 1`;
  await ok(t.admin.post(`/issued/${first.id}/return`));
  assert.deepEqual(await opened(token), ['KEY-2', 'KEY-3']);
  await t.sql`insert into issued_rows (row_id, base_id, process_id, request_id, step_id, user_id, team_id, scope_key)
    select r.id, r.base_id, i.process_id, i.request_id, i.step_id, i.user_id, i.team_id, i.scope_key from rows r, issued_rows i where i.id = ${first.id} and r.base_id = ${goods.id} and r.no = 5`;
  assert.deepEqual(await opened(token), ['KEY-2', 'KEY-3', 'KEY-5']);
});

test('единственную возвращённую строку покупатель больше не откроет', async () => {
  const o = await order(1);
  await until(t, 'страница готова', async () => !!(await o.page()));
  const { token, request_id: id } = await o.page();
  assert.equal((await opened(token)).length, 1);
  const [one] = await t.sql`select id from issued_rows where request_id = ${id}`;
  await ok(t.admin.post(`/issued/${one.id}/return`));
  assert.deepEqual(await opened(token), []);
  assert.equal((await outside('POST', `/x/${token}/reveal`, { n: 0 })).statusCode, 404);
});

test('в «Для каждой строки» каждому клиенту уходят только его ключи', async () => {
  await rest();
  const people = await makeBase(t, { Имя: { type: 'text' } });
  const rows = [await people.add({ Имя: 'Анна' }), await people.add({ Имя: 'Борис' })];
  for (const [i, id] of rows.entries()) {
    await t.sql.begin((tx) => receive(tx, { channel: 'chat', address: `many-${i}`, name: `Клиент ${i}`, text: 'Привет', externalId: `many-in-${i}` } as never));
    await t.sql`update dialogs set row_id = ${id} where id = (select dialog_id from contacts where channel = 'chat' and address = ${`many-${i}`})`;
  }
  await turn(t);
  const code = `step.daet.${goods.f.Код}`;
  const process = await publish(t, {
    title: 'Раздача', form: [],
    steps: [each({ id: 'krug', baseId: people.id, steps: [
      kit('issue', { id: 'daet', baseId: goods.id, who: { kind: 'user', userId: seller.id }, perTake: 2, perDay: null, order: 'old' }),
      kit('message', { id: 'shlet', text: `{{${code}}}`, reveal: [code] }),
    ] })],
  } as never);
  await ok(t.admin.post(`/processes/${process}/start`, { data: {} }));
  await until(t, 'сообщения ушли', async () => letters('many-0').length > 0 && letters('many-1').length > 0);
  const [a, b] = [letters('many-0').join('\n').split('\n'), letters('many-1').join('\n').split('\n')];
  assert.deepEqual([a.length, b.length], [2, 2], JSON.stringify([a, b]));
  assert.equal(new Set([...a, ...b]).size, 4, 'ключи не повторяются');
});
