// Личное и скрытое в Телеграме: обычно не уходит, по решению компании уходит только тому, кто и в CRM видит поле целиком. Секреты не уходят никогда.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ProcessDef, Step } from '@crm/shared/process';
import { config } from '../src/config.ts';
import { calm, connect, link, ok, Phone, publishDef, telegram, testApp, type Client, type FakeBot, type Telegram, type TestApp } from './telegram-kit.ts';

let t: TestApp;
let tg: Telegram;
let staff: FakeBot;
let [anna, boris]: Client[] = [];
let [a, b]: Phone[] = [];
const url = config.publicUrl;
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const [PHONE, PASSPORT, CARD, SECRET, PLAIN] = ['+1 202 555 01 23', 'AB1234567', '4000111122223333', 'пароль-от-кабинета', 'Срочно'];

before(async () => {
  config.publicUrl = 'https://crm.example.com';
  tg = await telegram();
  t = await testApp();
  staff = tg.bot(9101, 'team_bot');
  await connect(t, staff);
  // Право «Видеть личные данные» есть только у Анны.
  await t.sql`insert into roles (key, name) values ('knows', 'Видит личное')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'personal', 'true' from roles where key = 'knows'`;
  [anna, boris] = [await t.user({ roles: ['lead', 'knows'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Борис' })];
  a = await link(t, tg, anna, staff, 901);
  b = await link(t, tg, boris, staff, 902);
});
after(async () => {
  await t.close();
  await tg.close();
  config.publicUrl = url;
});

const everyone = { who: [], rest: 'full' };
const form = [
  { id: 'note', name: 'Заметка', type: 'text' }, { id: 'phone', name: 'Телефон', type: 'phone', personal: true }, { id: 'passport', name: 'Паспорт', type: 'text', personal: true, see: everyone },
  { id: 'card', name: 'Карта', type: 'text', mask: 4, see: { who: [{ who: 'step:first', show: 'full' }], rest: 'dots' } }, { id: 'key', name: 'Ключ', type: 'secret', see: everyone },
];
const task = (id: string, who: Client) => ({ id, kind: 'task', who: { kind: 'user', userId: who.id }, action: 'проверяет', form: [], due: null, late: 'remind', watchers: [] }) as Step;
const text = 'Личное: {{data.phone}}, {{data.passport}}, {{data.card}}, {{data.key}}, {{data.note}}';
const say = (id: string, to: Client) => ({ id, kind: 'action', action: 'telegram.send', inputs: { to: { value: 'user' }, userId: { value: to.id }, text: { value: text } } }) as Step;
const values = { note: PLAIN, phone: PHONE, passport: PASSPORT, card: CARD, key: SECRET };

test('личное и скрытое уходит сотруднику только по решению компании и только тому, кто видит его в CRM; секрет не уходит никогда', async () => {
  const process = await publishDef(t, [say('w1', anna), say('w2', boris), { id: 'both', kind: 'parallel', join: 'all', branches: [{ id: 'x', label: 'А', rule: null, steps: [task('first', anna)] }, { id: 'y', label: 'Б', rule: null, steps: [task('second', boris)] }] } as never as Step], { form } as Partial<ProcessDef>);
  await ok(t.admin.put('/telegram/settings', { ...(await ok(t.admin.get('/telegram'))).settings, details: [process] }));
  const begin = async (): Promise<[string, string]> => {
    const [x, y] = [a.got.length, b.got.length];
    await ok(t.admin.post(`/processes/${process}/start`, { data: values }));
    await calm(t, tg);
    const all = (p: Phone, from: number) => p.got.slice(from).map((m) => m.params.text).join('\n');
    return [all(a, x), all(b, y)];
  };
  const has = (s: string) => ({ note: s.includes(PLAIN), phone: /202.?555.?01.?23/.test(s), passport: s.includes(PASSPORT), card: s.includes(CARD), secret: s.includes(SECRET) });
  const none = { note: true, phone: false, passport: false, card: false, secret: false };

  for (const s of await begin()) assert.deepEqual(has(s), none, 'обычно личное и скрытое не уходит никому');
  await choose('phonePersonal', true);
  const [toAnna, toBoris] = await begin();
  assert.deepEqual(has(toAnna), { note: true, phone: true, passport: true, card: true, secret: false });
  assert.deepEqual(has(toBoris).phone, false, 'без права на личные данные телефон закрыт и здесь');
  assert.deepEqual([has(toBoris).card, has(toBoris).secret], [false, false]);
  assert.equal(/•••/.test(toBoris), true);
  await choose('phonePersonal', false);
  for (const s of await begin()) assert.deepEqual(has(s), none);
});
