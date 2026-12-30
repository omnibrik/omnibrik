// Правила о Телеграме: можно ли решать в нём то, что касается зарплаты и прав, и сколько заявок принимает бот от одного человека.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ProcessDef, Step } from '@crm/shared/process';
import { config } from '../src/config.ts';
import { forgetClients } from '../src/modules/telegram/client.ts';
import { forgetOften } from '../src/modules/telegram/updates.ts';
import { calm, connect, link, ok, Phone, publishDef, telegram, testApp, type Client, type FakeBot, type Telegram, type TestApp } from './telegram-kit.ts';

let t: TestApp;
let tg: Telegram;
let [staff, shop]: FakeBot[] = [];
let [anna, boris, keeper]: Client[] = [];
let a: Phone;
let shopId: string;
const url = config.publicUrl;
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const usual = async () => { await t.sql`delete from settings where key = 'choices'`; };
const wait = () => calm(t, tg);

before(async () => {
  config.publicUrl = 'https://crm.example.com';
  tg = await telegram();
  t = await testApp();
  [staff, shop] = [tg.bot(9001, 'team_bot'), tg.bot(9002, 'shop_bot')];
  await connect(t, staff);
  shopId = await connect(t, shop, { name: 'Магазин', kind: 'client' });
  [anna, boris] = [await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Борис' })];
  await t.sql`insert into roles (key, name) values ('keeper', 'Настройщик')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', c, 'true' from roles, unnest(array['settings', 'telegram']) c where key = 'keeper'`;
  keeper = await t.user({ roles: ['keeper'], name: 'Настройщик' });
  a = await link(t, tg, anna, staff, 901);
});
after(async () => {
  await t.close();
  await tg.close();
  config.publicUrl = url;
});

test('решение о правах и зарплате: обычно только в CRM, по решению администратора и кнопкой в боте', async () => {
  const process = await publishDef(t, [
    { id: 'agree', kind: 'approval', who: { kind: 'user', userId: anna.id }, action: 'закрывает вход', mode: 'one', reject: null, form: [], due: null, late: 'remind', watchers: [] } as Step,
    { id: 'block', kind: 'action', action: 'user.block', inputs: { userId: { value: boris.id } } } as Step,
  ]);
  const begin = async () => { forgetOften(); const r = await ok(t.admin.post(`/processes/${process}/start`, { data: {} })); await wait(); return r.requestId as string; };
  const status = async (id: string) => (await t.sql`select status from requests where id = ${id}`)[0].status;
  const task = async (id: string) => (await t.sql`select id from tasks where request_id = ${id}`)[0].id;
  const first = await begin();
  assert.match(a.last.text, /такие решения принимают только в CRM/);
  a.data(`t:y:${await task(first)}`);
  await wait();
  assert.equal(await status(first), 'active');

  assert.equal((await keeper.put('/choices/phoneRisky', { value: true })).status, 403, 'это правило меняет только администратор');
  await choose('phoneRisky', true);
  const second = await begin();
  assert.doesNotMatch(a.last.text, /только в CRM/);
  a.press('Подтвердить');
  await wait();
  assert.equal(await status(second), 'done');
  assert.equal((await t.sql`select status from users where id = ${boris.id}`)[0].status, 'blocked');
  assert.doesNotMatch(a.got.map((x) => x.params.text).join('\n'), /Борис/, 'имена и суммы таких заявок в бот не приходят при любом ответе');
  await usual();
});

test('сколько заявок принимает бот от одного человека за сутки', async () => {
  const open = await publishDef(t, [{ id: 'work', kind: 'task', who: { kind: 'user', userId: anna.id }, action: 'звонит', form: [], due: null, late: 'remind', watchers: [] } as Step], { start: { kind: 'link' }, form: [{ id: 'name', name: 'Имя', type: 'text', required: true }] } as Partial<ProcessDef>);
  await ok(t.admin.post(`/processes/${open}/link`, {}));
  await ok(t.admin.patch(`/telegram/bots/${shopId}`, { menu: [{ kind: 'start', name: 'Заявка', command: 'order', roleIds: [], processId: open, reportId: null, text: '', sums: false }] }));
  const send = async (id: number, times: number) => {
    const c = new Phone(shop, id);
    for (let i = 0; i < times; i++) {
      forgetClients();
      c.say('/order');
      await wait();
      c.say(`Клиент ${id}`);
      await wait();
      c.press('Отправить');
      await wait();
    }
    return (await t.sql`select count(*)::int as n from requests where process_id = ${open} and data ->> 'name' = ${`Клиент ${id}`}`)[0].n;
  };
  assert.equal(await send(911, 6), 5, 'обычно 20 за сутки и не больше пяти за час');
  await ok(keeper.put('/choices/botForms', { value: 2 }));
  assert.equal(await send(912, 3), 2);
  await choose('botForms', 40);
  assert.equal(await send(913, 7), 7);
  assert.equal((await anna.put('/choices/botForms', { value: 1000 })).status, 403);
  await usual();
});
