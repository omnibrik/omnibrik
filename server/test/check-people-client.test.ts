// Клиент в кабинете: ответ приходит туда, где он спросил, об отмене знают те, кто работал, а код действует столько, сколько обещано.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { newPortalProcess } from '@crm/shared/portal';
import { newSlot } from '@crm/shared/slots';
import { channelsIdle } from '../src/core/channels.ts';
import { codeFor, enter, fakeSender, forgetLimits, kit, ok, publish, step, testApp, type Browser, type TestApp } from './portal-kit.ts';
import type { Client } from './helpers.ts';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
let anna: Browser;
const settle = async () => { for (let i = 0; i < 3; i++) { await t.settle(); await channelsIdle(); } };
const texts = async (request?: string): Promise<string[]> => (await ok(anna.get(`/portal/messages${request ? `?request=${request}` : ''}`))).messages.map((m: { text: string }) => m.text);
const start = async (what: string): Promise<string> => { const { id } = await ok(anna.post(`/portal/processes/${k.process}`, { data: { what } })); await settle(); return id; };
const say = async (text: string, request?: string) => { await ok(anna.post('/portal/messages', { text, ...(request ? { request } : {}) })); await settle(); };
const answer = async (text: string, more: object = {}) => {
  const { items } = await ok(t.admin.get('/inbox'));
  const r = await ok(t.admin.post(`/inbox/${items[0].id}/messages`, { text, ...more }));
  await settle();
  return r;
};
const told = async (u: Client) => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${u.id} order by created_at, id`).map((n) => n.text);

before(async () => {
  t = await testApp();
  fakeSender('email', 'email');
  k = await kit(t);
  await k.save();
  await k.invite(k.anna);
  anna = await enter(t, 'anna@example.com');
});
after(() => t.close());

test('ответ из «Входящих» появляется там, где клиент спросил: в своей заявке, в закрытой и в общей переписке', async () => {
  const [kettle, iron] = [await start('Чайник'), await start('Утюг')];
  await say('Когда будет готов чайник?', kettle);
  await answer('Завтра');
  assert.deepEqual(await texts(kettle), ['Когда будет готов чайник?', 'Завтра']);
  assert.deepEqual(await texts(iron), [], 'о другой заявке не спрашивали');

  await say('Вы работаете в субботу?');
  await answer('Да, с десяти');
  assert.deepEqual(await texts(), ['Вы работаете в субботу?', 'Да, с десяти']);

  await ok(t.admin.post(`/requests/${kettle}/cancel`, { comment: 'Нет детали' }));
  await say('А почему отменили?', kettle);
  await answer('Деталь больше не делают');
  assert.deepEqual((await texts(kettle)).slice(-2), ['А почему отменили?', 'Деталь больше не делают'], 'заявка закрыта, а утюг ещё в работе');
  assert.deepEqual(await texts(iron), []);

  await say('Спасибо', iron);
  const { messages } = await ok(t.admin.get(`/inbox/${(await ok(t.admin.get('/inbox'))).items[0].id}`));
  await answer('И ещё о чайнике', { replyTo: messages.find((m: { text: string }) => m.text === 'А почему отменили?').id });
  assert.equal((await texts(kettle)).at(-1), 'И ещё о чайнике', 'ответ на выбранное сообщение идёт в его заявку');
});

test('после слов клиента открыли новую заявку: разговор уже о ней', async () => {
  await say('Хочу починить лампу');
  await new Promise((r) => setTimeout(r, 5));
  const lamp = await start('Лампа');
  await answer('Приняли лампу');
  assert.equal((await texts(lamp)).at(-1), 'Приняли лампу');
});

test('общей переписки в кабинете нет: сотрудник сразу видит, что ответ прочитать негде', async () => {
  await say('Последний вопрос без заявки');
  await k.save({ talk: false });
  const { id } = await answer('Ответ в никуда');
  const [m] = await t.sql<{ status: string; error: string }[]>`select status, error from client_messages where id = ${id}`;
  assert.deepEqual([m.status, m.error], ['failed', 'Общей переписки в кабинете нет, и ответ прочитать негде. Напишите клиенту из его заявки']);
  await k.save({ talk: true });
});

test('заявку отменили, пока мастер работает: он узнаёт об этом, и от клиента, и от коллеги', async () => {
  const [a, b] = [await start('Пылесос'), await start('Фен')];
  const from = (await told(k.master)).length;
  await ok(anna.post(`/portal/requests/${a}/cancel`));
  await ok(t.admin.post(`/requests/${b}/cancel`, { comment: 'Ошибка' }));
  await settle();
  const list = (await told(k.master)).slice(from);
  assert.equal(list.length, 2);
  for (const x of list) assert.match(x, /отменена\. Ваша задача в ней больше не нужна$/);
});

test('запись к месту, а не к человеку: об отмене узнаёт руководитель, а не никто', async () => {
  const at = { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...newSlot(), hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '12:00' }], holidays: false, notice: 0, cancel: 1 } };
  const book = await publish(t, { start: { kind: 'button' }, title: 'Примерка', teams: null, form: [at], steps: [step('record', { id: 'write', op: 'create', baseId: k.base.id, set: [{ fieldId: k.base.f.Имя, value: { value: 'Примерка' } }] })] } as never);
  await k.save({ processes: [...k.settings.processes, { ...newPortalProcess(book), name: 'Примерка', cancel: true, fields: [{ id: 'at', name: '', show: 'same' }] }] });
  forgetLimits();
  const from = addDays(ourToday(), 3);
  const time = (await ok(anna.get(`/portal/processes/${book}/slots?field=at&from=${from}`))).days[0].times[0];
  await ok(anna.post(`/portal/processes/${book}`, { data: { at: time } }));
  const [b] = await ok(anna.get('/portal/bookings'));
  await ok(anna.post(`/portal/bookings/${b.id}/cancel`));
  const got = await t.sql<{ user_id: string }[]>`select user_id from notifications where text like 'Клиент отменил запись%'`;
  assert.equal(got.length, 1, 'узнаёт один человек');
});

test('код кабинета действует столько, сколько выбрала компания: начатый вход не закрывается раньше', async () => {
  await ok(t.admin.put('/choices/codeMinutes', { value: 40 }));
  await k.invite(k.vera);
  const b = new (anna.constructor as typeof Browser)(t, { ip: '203.0.113.77' });
  await ok(b.post('/portal/code', { way: 'email', address: 'vera@example.com' }));
  await t.sql`update portal_flows set expires_at = expires_at - interval '35 minutes', created_at = created_at - interval '35 minutes' where address = 'vera@example.com'`;
  await t.sql`update signin_codes set expires_at = expires_at - interval '35 minutes'`;
  assert.deepEqual(await ok(b.post('/portal/enter', { code: await codeFor('vera@example.com') })), { next: 'in' });
  await t.sql`delete from settings where key = 'choices'`;
});
