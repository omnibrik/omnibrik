// Дополнения к любому делу: подписки без платёжного сервиса, рассылка по общим клиентам и документы внутри других шаблонов.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, ok, phone, Stand } from './business-kit.ts';
import { receive } from '../src/core/channels.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { figures, screens, wake } from './business-deals-kit.ts';
import { connectOne, net, openFakes, says } from './channels-kit.ts';
import { fileOf, makeDoc, pdfText } from './papers-kit.ts';

const stands: Stand[] = [];
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const open = async (id: string): Promise<Stand> => { await clear(); const s = await Stand.of(id, ['manager', 'owner']); stands.push(s); return s; };
after(clear);
const plus = (from: string, months: number): string => { const d = new Date(`${from}T00:00:00Z`); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0)).getUTCDate(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, Math.min(d.getUTCDate(), last))).toISOString().slice(0, 10); };

test('подписка: счёт за три дня, оплата сдвигает срок, просрочка видна, пауза и уход', async () => {
  const s = await open('client_subs');
  const { manager, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const sub = async (n = -1) => (await s.rows('client_subs')).at(n)!;
  // Первый период оплачен: доход один, а следующий счёт придёт через месяц.
  await s.start('sub_new', { sbn_name: 'Анна', sbn_phone: '+77010000001', sbn_what: 'Клуб', sbn_price: 30_00, sbn_months: 1, sbn_day: day(0), sbn_paid: 'yes' }, manager);
  const first = await sub();
  assert.deepEqual([first.data.sbs_name, first.data.sbs_until, await s.money(), (await s.rows('clients')).length], ['Клуб', plus(day(0), 1), [['income', 30_00]], 1]);
  await s.tick();
  assert.deepEqual([(await s.rows('payments')).length, await s.tasks(manager)], [1, []], 'до срока далеко: никого не просят');
  // Второй клиент платит раз в квартал и ещё не платил: счёт сразу.
  await s.start('sub_new', { sbn_name: 'Борис', sbn_phone: '+77010000002', sbn_what: 'Обслуживание сайта', sbn_price: 300_00, sbn_months: 3, sbn_day: day(0), sbn_paid: 'no' }, manager);
  await s.tick();
  await s.done(manager, 'просит оплатить следующий период: Борис', {});
  const bill = (await s.rows('payments')).at(-1)!;
  assert.deepEqual([bill.data.pm_what, bill.data.pm_sum, bill.data.pm_until, bill.data.pm_status, (await sub()).data.sbs_month], ['Подписка: Обслуживание сайта', 300_00, day(0), 'wait', 100_00]);
  // Срок прошёл: подписка ждёт оплату, а спрашивает о деньгах один общий процесс.
  await wake(s);
  assert.equal((await sub()).data.sbs_status, 'late');
  await s.move('payments', bill.id, 'pm_until', day(-1));
  await s.tick();
  assert.equal((await s.tasks(manager)).length, 1, JSON.stringify((await s.tasks(manager)).map((x) => x.title)));
  await s.done(manager, 'узнаёт, когда придёт оплата', { pl_said: 'paid' });
  assert.deepEqual([(await sub()).data.sbs_until, (await sub()).data.sbs_status, await s.money(), await s.broken()], [plus(day(0), 3), 'active', [['income', 30_00], ['income', 300_00]], []]);

  // Подходит срок у первой: сообщение ушло само, задач нет. Клиент ушёл: счёт больше не ждут.
  const tel = phone();
  await s.edit('client_subs', first.id, { sbs_until: day(2) }, manager);
  await s.tick();
  assert.ok(tel.sent.at(-1)!.text.includes('Клуб') && tel.sent.at(-1)!.to === '77010000001', JSON.stringify(tel.sent));
  assert.deepEqual(await s.tasks(manager), []);
  await s.edit('client_subs', first.id, { sbs_status: 'off', sbs_why: 'price' }, manager);
  assert.deepEqual([(await s.rows('payments')).at(-1)!.data.pm_status, (await s.money()).length], ['cancel', 2]);
  // Вернулась после паузы: вписали новую дату, и счёт пришёл снова.
  await s.edit('client_subs', first.id, { sbs_status: 'active', sbs_until: day(1) }, manager);
  await s.tick();
  await s.edit('payments', (await s.rows('payments')).at(-1)!.id, { pm_status: 'paid' }, manager);
  assert.deepEqual([(await sub(0)).data.sbs_until, (await sub(0)).data.sbs_total], [plus(day(1), 1), 60_00]);
  tel.off();
  assert.ok((await screens(s, manager))['Подписки клиентов'] && (await screens(s, owner))['Подписки клиентов']);
  assert.ok((await figures(owner))['Кто должен']);
  assert.deepEqual([await s.broken(), await s.tasks(manager)], [[], []]);
});

test('рассылка: только с согласия, давно не были, никому не дошло, «стоп» снимает отметку', async () => {
  const s = await open('mailing');
  const { manager, owner } = s.as;
  assert.deepEqual(await s.issues(), []);
  const send = (more: object = {}) => s.start('mailing', { mlg_name: 'Весна', mlg_who: 'all', mlg_topic: 'news', mlg_text: 'Мы открылись', ...more }, manager);
  await send();
  assert.match((await s.requests()).at(-1)!.result!, /^Писать некому/);
  await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001', cl_agree: true, cl_last: day(-90) });
  await s.add('clients', { cl_name: 'Борис', cl_phone: '+77010000002', cl_agree: true, cl_last: day(-5) });
  await s.add('clients', { cl_name: 'Вера', cl_phone: '+77010000003', cl_last: day(-90) });
  await s.add('clients', { cl_name: 'Глеб', cl_agree: true });
  // Каналов ещё нет: письма не ушли, и отправитель узнаёт почему.
  await send();
  await s.decide(owner, 'разрешает рассылку «Весна», получателей: 3', true);
  assert.ok((await s.notices(manager)).some((x) => /никому не дошла/.test(x)), JSON.stringify(await s.notices(manager)));
  const tel = phone();
  await send({ mlg_name: 'Лето' });
  await s.decide(owner, 'разрешает рассылку «Лето»', true);
  assert.deepEqual(tel.sent.map((m) => m.to).sort(), ['77010000001', '77010000002'], 'без согласия не пишут, а у Глеба нет адреса');
  assert.match(tel.sent[0].text, /^(Анна|Борис), здравствуйте!\n\nМы открылись\n\nНе хотите получать/);
  const [last] = (await s.rows('mailings')).slice(-1);
  assert.deepEqual([last.data.ml_name, last.data.ml_total, last.data.ml_done, last.data.ml_failed], ['Лето', 3, 2, 1]);
  await send({ mlg_name: 'Скучаем', mlg_who: 'quiet', mlg_days: 60 });
  await s.decide(owner, 'получателей: 1', true);
  assert.equal(tel.sent.at(-1)!.to, '77010000001');
  // Управляющий против: никто ничего не получил.
  await send({ mlg_name: 'Спам' });
  await s.decide(owner, 'разрешает рассылку «Спам»', false);
  assert.equal(tel.sent.length, 3);
  // Анна ответила «стоп»: отметка снята, ей ответили, и в следующей рассылке её уже нет. Незнакомый номер ищет человек.
  const write = async (address: string, text: string, n: number) => { await s.t.sql.begin((tx) => receive(tx, { channel: 'probe', address, name: 'Анна', text, externalId: `in-${n}` } as never)); await s.rest(); };
  // «Стоп-сигнал» и «стопка» не просьба, а длинное сообщение сначала читает человек.
  await write('+77010000001', 'Не горит стоп-сигнал, можно записаться?', 10);
  assert.equal((await s.requests()).some((r) => r.process === 'mailing_stop'), false);
  await write('+77010000001', 'Не горит стоп, можно записаться?', 11);
  await s.done(manager, 'просит ли клиент больше не писать? Анна', { mls_said: 'no' });
  assert.deepEqual([(await s.rows('clients')).find((r) => r.data.cl_name === 'Анна')!.data.cl_agree, tel.sent.length], [true, 3]);
  await write('+77010000001', 'СТОП', 1);
  assert.equal((await s.rows('clients')).find((r) => r.data.cl_name === 'Анна')!.data.cl_agree ?? false, false, JSON.stringify(await s.requests()));
  assert.match(tel.sent.at(-1)!.text, /^Хорошо, новостей больше не будет/);
  await write('+77010000099', 'Отписаться', 2);
  await s.done(manager, 'находит клиента и снимает отметку', {});
  await send({ mlg_name: 'Осень' });
  await s.decide(owner, 'получателей: 2', true);
  tel.off();
  assert.ok((await screens(s, manager))['Письма клиентам']);
  assert.ok((await figures(owner))['Доставка рассылок'].rows.length);
});

test('документы внутри шаблонов: менеджер печатает счёт и договор из карточки, и в них то, что в заказе', async () => {
  const print = async (s: Stand, row: string): Promise<Record<string, string>> => {
    const { manager } = s.as;
    const { papers } = await ok<{ papers: { id: string; name: string }[] }>(manager.get(`/papers/for?rowId=${row}`));
    const out: Record<string, string> = {};
    for (const p of papers) out[p.name] = pdfText(await fileOf(s.t as never, (await makeDoc(manager, { paperId: p.id, rowId: row })).pdf)).replace(/\s+/g, ' ');
    return out;
  };
  const same = (text: string, ...words: string[]) => { for (const w of words) assert.ok(text.includes(w), `«${w}»: ${text}`); };

  let s = await open('shop');
  let goods = await s.add('goods', { gd_name: 'Кружка', gd_price: '10', gd_left: 5 });
  await s.start('order_new', { onw_name: 'Анна', onw_phone: '+77010000001', onw_g1: [goods], onw_n1: 2, onw_way: 'ship', onw_address: 'Садовая 5', onw_ship: 3_00, onw_deal: 'after' }, s.as.manager);
  let docs = await print(s, (await s.rows('orders'))[0].id);
  assert.deepEqual(Object.keys(docs), ['Счёт покупателю']);
  same(docs['Счёт покупателю'], 'Анна', 'Кружка', '20', '23');

  s = await open('wholesale');
  goods = await s.add('goods', { gd_name: 'Рис', gd_price: '10', whg_small: '8', gd_left: 50 });
  await s.start('trade_order_new', { whn_name: 'Кафе «Угол»', whn_phone: '+77010000001', whn_g1: [goods], whn_n1: 10, whn_deal: 'after' }, s.as.manager);
  docs = await print(s, (await s.rows('trade_orders'))[0].id);
  assert.deepEqual(Object.keys(docs).sort(), ['Договор поставки', 'Накладная к заказу', 'Счёт на оптовый заказ']);
  for (const text of Object.values(docs)) same(text, 'Кафе «Угол»', 'Рис', '80');

  s = await open('events');
  const client = await s.add('clients', { cl_name: 'Вера', cl_phone: '+77010000001' });
  const party = await s.add('parties', { pty_name: 'Свадьба: Вера', pty_client: [client], pty_day: day(40), pty_sum: '900' });
  await s.add('party_lines', { ptl_party: [party], ptl_name: 'Ведущий', ptl_price: '400', ptl_cost: '333' });
  await s.add('party_lines', { ptl_party: [party], ptl_name: 'Фейерверк', ptl_price: '777', ptl_state: 'off' });
  docs = await print(s, party);
  assert.deepEqual(Object.keys(docs).sort(), ['Договор на праздник', 'Смета и счёт на праздник']);
  for (const text of Object.values(docs)) { same(text, 'Вера', 'Ведущий', '400', '900'); assert.ok(!/333|Фейерверк/.test(text), 'ни наших расходов, ни того, что убрали'); }
});

test('рассылка через обычный номер мессенджера не уходит, и система говорит об этом до установки и после отправки', async () => {
  // Совет «подключите мессенджер» вёл к номеру, через который рассылок нет ни у кого.
  for (const id of ['mailing', 'newsletter', 'subscriptions']) {
    const b = BUILTIN.find((x) => x.id === id)!;
    const text = JSON.stringify([b.about, b.lacks, b.parts().sections]);
    assert.ok(!/почт[ау] или мессенджер/.test(text), id);
    assert.match(text, /обычный номер/, id);
  }
  const s = await open('mailing');
  const { manager, owner } = s.as;
  openFakes();
  const account = await connectOne(s.t, 'own', 'Наш WhatsApp', { robots: true });
  await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001', cl_agree: true });
  await says(s.t as never, { channel: 'own', account, address: 'chat-1', externalId: 'in-1', name: 'Анна', confirmed: { phone: '+77010000001' } } as never);
  await s.rest();
  await s.start('mailing', { mlg_name: 'Весна', mlg_who: 'all', mlg_topic: 'news', mlg_text: 'Мы открылись' }, manager);
  await s.decide(owner, 'разрешает рассылку «Весна»', true);
  await s.rest();
  assert.equal(net.sent.length, 0);
  assert.ok((await s.notices(manager)).some((x) => /никому не дошла.*обычный номер/.test(x)), JSON.stringify(await s.notices(manager)));
});
