// Недвижимость, когда всё идёт не по плану: клиент вернулся, тот же собственник, повторная заявка, показ уже завтра, одно уведомление на агента, сделка без комиссии.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { dateTick } from '../src/modules/engine/dates.ts';
import { due } from './business-deals-kit.ts';
import { day, phone, Stand } from './business-kit.ts';

const stands: Stand[] = [];
const office = async (): Promise<Stand> => { const x = await Stand.of('realty', ['realtor', 'owner']); stands.push(x); return x; };
after(async () => { for (const s of stands) await s.close(); });

const ASK = { hc_name: 'Асель', hc_phone: '+77010000001', hc_step: 'Позвонить', hc_day: day(3) };
const client = async (s: Stand, n = 0) => (await s.rows('clients'))[n].data;

test('клиент вернулся: закрытый этап снят, следующий шаг снова приходит, а тот же объект второй раз не заводится', async () => {
  const s = await office();
  const { realtor } = s.as;
  await s.start('home_client', { ...ASK, hc_side: ['buy'], hc_budget: 20_000_000_00, hc_want: 'Третий этаж' }, realtor);
  const [{ id }] = await s.rows('clients');
  await s.edit('clients', id, { rb_stage: 'won' });
  await s.start('home_client', { ...ASK, hc_side: ['sell'], hc_home: 'Абая 1' }, realtor);
  assert.deepEqual([(await client(s)).rb_stage ?? null, (await client(s)).rb_side], [null, ['sell']]);
  await due(s, 'clients', id, 'rb_day');
  await s.done(realtor, 'связывается с клиентом: Асель', { hn_said: 'lost', hn_why: 'mind' });
  // Отказался и позвонил ещё раз про ту же квартиру.
  await s.start('home_client', { ...ASK, hc_side: ['sell'], hc_home: 'абая 1' }, realtor);
  assert.deepEqual([(await client(s)).rb_stage ?? null, (await client(s)).rb_why ?? null, (await s.rows('homes')).map((r) => r.data.ho_name)], [null, null, ['Абая 1']]);
  await due(s, 'clients', id, 'rb_day');
  await s.task(realtor, 'связывается с клиентом: Асель');
  // Телефона нет: хватит почты, и по ней клиента потом найдут.
  for (const hc_side of [['rent'], ['rent', 'let']]) await s.start('home_client', { ...ASK, hc_name: 'Олжас', hc_phone: undefined, hc_email: 'olzhas@example.com', hc_side, hc_home: 'Сатпаева 5' }, realtor);
  assert.deepEqual([(await s.rows('clients')).length, (await client(s, 1)).rb_side], [2, ['rent', 'let']]);
  assert.deepEqual(await s.broken(), []);
});

test('повторная заявка по ссылке: карточка прежняя, пока с клиентом не поговорили, пустое ничего не стирает, сделку не откатывает', async () => {
  const s = await office();
  const { realtor } = s.as;
  await s.start('home_client', { ...ASK, hc_side: ['buy'], hc_budget: 20_000_000_00, hc_want: 'Третий этаж' }, realtor);
  const [{ id }] = await s.rows('clients');
  await s.edit('clients', id, { rb_stage: 'deal' });
  const before = await client(s);
  assert.equal((await s.link('home_lead', { hl_name: 'Кто-то', hl_phone: ASK.hc_phone, hl_side: ['sell'], hl_want: 'Гараж' })).status, 200);
  assert.deepEqual(await client(s), before);
  await s.done(realtor, 'звонит по заявке: Кто-то, +77010000001', { hl_said: 'talk', hl_home: 'Гараж 7', hl_step: 'Осмотреть', hl_day: day(2) });
  const now = await client(s);
  assert.deepEqual([now.rb_stage, now.rb_side, now.rb_budget, now.rb_want, now.rb_step], ['deal', ['buy', 'sell'], 20_000_000_00, 'Третий этаж. Гараж', 'Осмотреть']);
  assert.deepEqual((await s.rows('homes')).map((r) => [r.data.ho_name, r.data.ho_who]), [['Гараж 7', realtor.id]]);
  // Три раза не дозвонились: чужая заявка сделку отказом не делает, а новый клиент станет отказом.
  const silent = async (words: string) => { for (let i = 0; i < 3; i++) { await s.done(realtor, words, { hl_said: 'none' }); await s.skip(); } };
  await s.link('home_lead', { hl_name: 'Кто-то', hl_phone: ASK.hc_phone, hl_side: ['rent'] });
  await silent('звонит по заявке: Кто-то');
  await s.link('home_lead', { hl_name: 'Новый', hl_phone: '+77010000009', hl_side: ['rent'] });
  assert.equal((await client(s, 1)).rb_stage, 'new');
  await silent('звонит по заявке: Новый');
  assert.deepEqual((await s.rows('clients')).map((r) => r.data.rb_stage), ['deal', 'lost']);
  // У семьи один телефон на две карточки: разговор меняет только ту, о которой говорили.
  await s.add('clients', { cl_name: 'Жена', cl_phone: ASK.hc_phone, rb_stage: 'look' }, realtor);
  const his = await client(s);
  await s.link('home_lead', { hl_name: 'Жена', hl_phone: ASK.hc_phone, hl_side: ['rent'], hl_want: 'Студия' });
  await s.done(realtor, 'звонит по заявке: Жена', { hl_said: 'talk', hl_step: 'Подобрать', hl_day: day(2) });
  assert.deepEqual([await client(s), (await client(s, 2)).rb_step], [his, 'Подобрать']);
  assert.deepEqual(await s.broken(), []);
});

test('подходящий объект: одно уведомление на агента, без бюджета не зовут, снижение цены сообщают новым, сорванная бронь не повторяет', async () => {
  const s = await office();
  const { realtor } = s.as;
  const second = await s.t.user({ roles: ['realtor'], name: 'Вера' });
  for (let i = 0; i < 4; i++) await s.add('clients', { cl_name: `Покупатель ${i}`, cl_phone: `+7701000010${i}`, rb_side: ['buy'], rb_stage: 'look', rb_budget: 20_000_000_00 }, realtor);
  await s.add('clients', { cl_name: 'Без бюджета', rb_side: ['buy'], rb_stage: 'look' }, second);
  await s.add('clients', { cl_name: 'Скромный', rb_side: ['buy'], rb_stage: 'look', rb_budget: 10_000_000_00 }, second);
  const told = async (who = realtor) => (await s.notices(who)).filter((x) => x.startsWith('Подходящий объект'));
  const home = await s.add('homes', { ho_name: 'Абая 1', ho_deal: 'sell', ho_price: 21_000_000_00, ho_status: 'open' }, realtor);
  const first = await told();
  assert.equal(first.length, 1, JSON.stringify(first));
  assert.match(first[0], /Ваших покупателей под эту цену: 4, например Покупатель 0/);
  assert.deepEqual(await told(second), []);
  await s.edit('homes', home, { ho_price: 10_500_000_00 }, realtor);
  assert.deepEqual([(await told()).length, (await told(second)).length], [1, 1], 'подешевел: узнаёт только тот, у кого появился покупатель');
  await s.edit('homes', home, { ho_status: 'hold' }, realtor);
  await s.edit('homes', home, { ho_status: 'open' }, realtor);
  assert.deepEqual([(await told()).length, (await told(second)).length], [1, 1]);
  assert.deepEqual(await s.broken(), []);
});

test('показ меньше чем через сутки подтверждают сразу, а сделка без комиссии не оставляет ни долга, ни ошибки', async () => {
  const s = await office();
  const { realtor } = s.as;
  const home = await s.add('homes', { ho_name: 'Абая 1', ho_deal: 'sell', ho_price: 21_000_000_00, ho_status: 'open' }, realtor);
  const buyer = await s.add('clients', { cl_name: 'Марат', cl_phone: '+77010000003', rb_side: ['buy'], rb_stage: 'look' }, realtor);
  await dateTick(s.t.sql);
  const line = phone();
  await s.start('home_show', { hs_client: [buyer], hs_home: [home], hs_at: new Date(Date.now() + 20 * 3_600_000).toISOString() }, realtor);
  // Проверка дат без сдвига назад: так она идёт на сервере.
  await dateTick(s.t.sql);
  await s.rest();
  line.off();
  assert.deepEqual(line.sent.map((x) => [x.to, x.text.startsWith('Здравствуйте! Ждём вас на показе')]), [['77010000003', true]]);
  await s.start('home_deal', { hd_home: [home], hd_client: [buyer], hd_price: 20_000_000_00, hd_fee: 0, hd_payer: 'buyer', hd_until: day(5) }, realtor);
  await s.done(realtor, 'ведёт сделку до подписания', { hd_said: 'sign', hd_how: 'paid' });
  assert.deepEqual([await s.rows('payments'), (await client(s)).rb_stage, await s.broken()], [[], 'won', []]);
  assert.deepEqual(await s.issues(), []);
});
