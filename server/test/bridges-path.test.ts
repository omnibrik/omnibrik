// WhatsApp с обычного номера целиком: «Поставить», вход по коду, сообщение клиента, ответ, обновление моста, неудачное обновление, отключение.
// Стенд и то, что в нём поддельное: bridges-path-kit.ts. То же для Телеграма рядом с работающим WhatsApp: bridges-path-tg.test.ts.
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import type { NumberView } from '@crm/shared/messengers';
import { pathBench, program, type PathBench } from './bridges-path-kit.ts';
import { ok, settle } from './channels-kit.ts';
import { entry } from './upgrade-bridges-kit.ts';

const OWN = '70000000001';
const programs: Record<string, Buffer> = { '0.2612.0': program('0.2612.0'), '0.2613.0': program('0.2613.0'), '0.2614.0': program('0.2614.0', true) };
let p: PathBench;
let t: PathBench['t'];
const number = (id: string): Promise<NumberView> => p.number(id);
before(async () => {
  p = await pathBench({ wa: programs });
  ({ t } = p);
});
after(() => p?.close());

let id = '';
let dialog = '';
test('программа ставится с кнопки: CRM скачивает её у авторов, служба сверяет и запускает', async () => {
  const first = await p.publish(1, [entry('0.2612.0', programs['0.2612.0'])]);
  assert.deepEqual([first.off, first.list.no, first.bridges[0].state, first.bridges[0].next?.version], [null, 1, 'none', '0.2612.0']);
  await ok(t.admin.post('/bridges/wa/ask', { do: 'install' }));
  const going = await p.bridge('wa');
  assert.deepEqual([going.state, going.job?.stage], ['busy', 'loading'], 'ход виден сразу после нажатия');
  const b = await p.rest('wa');
  assert.deepEqual([b.state, b.version, b.error, b.numbers], ['on', '0.2612.0', null, 0], p.log());
  assert.match(b.program.source!, /tree\/v0\.2612\.0$/);
  assert.ok(p.asked.includes('/mautrix/whatsapp/releases/download/v0.2612.0/mautrix-whatsapp-amd64'));
  assert.deepEqual(readdirSync(p.at('data/bridges')), ['bridges.json'], 'второй экземпляр программы место не занимает');
  assert.ok((await p.notices()).some((x) => /Программа моста поставлена/.test(x)));
});

test('номер входит по коду, клиент пишет, ответ доходит и прочитан', async () => {
  ({ id } = await ok(t.admin.post('/channels/accounts', { channel: 'whatsapp_bridge', name: 'Отдел продаж', data: { vanish: 'wipe', calls: 'wait' } })));
  await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1, personal: ['+7 777 000 00 55'] }));
  await p.until('код на экране', async () => (await number(id)).login?.qr && (await p.tell('wa', {})).waiting);
  await p.tell('wa', { do: 'scan', phone: OWN });
  assert.equal((await p.until('вход', async () => { const n = await number(id); return n.login?.step === 'done' && n; })).state, 'on');
  await p.says('wa', OWN, { chat: '77770000001@s.whatsapp.net', phone: '77770000001', name: 'Мария', text: 'Здравствуйте, сколько стоит доставка?' });
  ({ id: dialog } = await p.until('диалог', async () => (await t.sql<{ id: string }[]>`select id from dialogs`)[0]));
  assert.ok(JSON.stringify(await ok(t.admin.get('/inbox'))).includes(dialog), 'диалог во «Входящих»');
  await ok(t.admin.post(`/inbox/${dialog}/messages`, { text: 'Бесплатно', press: 'press-0001' }));
  const sent = await p.until('доставка', async () => (await ok(t.admin.get(`/inbox/${dialog}`))).messages.find((m: any) => m.text === 'Бесплатно' && m.status === 'delivered'));
  assert.equal(sent.incoming, false);
  assert.equal((await p.tell('wa', {})).reached.length, 1);
  // Личный номер, вписанный до входа, сюда не попадает.
  await p.tell('wa', { do: 'says', own: OWN, news: { chat: '77770000055@s.whatsapp.net', phone: '77770000055', name: 'Мама', text: 'Купи хлеб' } });
  await settle(t);
  assert.equal((await t.sql`select 1 from client_messages where text = 'Купи хлеб'`).length, 0);
  assert.equal((await p.bridge('wa')).numbers, 1);
});

test('обновление: номер возвращается на связь, переписка продолжается', async () => {
  const fresh = await p.publish(2, [entry('0.2613.0', programs['0.2613.0']), entry('0.2612.0', programs['0.2612.0'])]);
  assert.equal(fresh.bridges[0].next?.version, '0.2613.0');
  const b = await p.ask('wa', 'update');
  assert.deepEqual([b.state, b.version, b.previous, b.error], ['on', '0.2613.0', '0.2612.0', null], p.log());
  await p.until('номер на связи', async () => (await number(id)).state === 'on');
  await p.says('wa', OWN, { chat: '77770000001@s.whatsapp.net', text: 'Спасибо!' });
  await p.until('сообщение после обновления', async () => (await ok(t.admin.get(`/inbox/${dialog}`))).messages.some((m: any) => m.text === 'Спасибо!'));
});

test('новая версия падает: возвращается прежняя, номер подключён, администратор знает', async () => {
  await p.publish(3, [entry('0.2614.0', programs['0.2614.0']), entry('0.2613.0', programs['0.2613.0']), entry('0.2612.0', programs['0.2612.0'])]);
  const b = await p.ask('wa', 'update');
  assert.deepEqual([b.state, b.version], ['on', '0.2613.0'], p.log());
  assert.match(b.error!, /Работает прежняя версия/);
  assert.ok((await p.notices()).some((x) => /Обновить программу моста: не вышло/.test(x)));
  await ok(t.admin.post(`/inbox/${dialog}/messages`, { text: 'Мы на месте' }));
  await p.until('доставка', async () => (await ok(t.admin.get(`/inbox/${dialog}`))).messages.some((m: any) => m.text === 'Мы на месте' && m.status === 'delivered'));
});

test('отключение: пока номер работает, программу не убрать. Потом не остаётся ни её, ни ключей, а переписка на месте', async () => {
  const no = await t.admin.post('/bridges/wa/ask', { do: 'remove' });
  assert.equal(no.status, 400);
  assert.match(no.body.error.message, /Сначала отключите номера/);
  // Выход ждёт свежего рассказа присмотра, а тот в это время пишет его сам.
  assert.deepEqual(await ok(t.admin.post(`/messengers/${id}/logout`)), { clean: true, text: 'Номер отключён от CRM' });
  await ok(t.admin.del(`/channels/accounts/${id}`));
  const b = await p.ask('wa', 'remove');
  assert.deepEqual([b.state, b.version, b.numbers], ['none', null, 0], p.log());
  for (const x of ['bridge/wa', 'state/bridge-wa.json', 'data/bridge/wa', 'programs/wa/0.2613.0']) assert.ok(!existsSync(p.at(x)), x);
  assert.equal((await ok(t.admin.get(`/inbox/${dialog}`))).messages.length, 4);
  assert.equal(p.state().last.wa!.do, 'remove');
});
