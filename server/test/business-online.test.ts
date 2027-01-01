// Онлайн-школа: заявка, место на потоке, взносы по срокам, доступ после оплаты, отставший ученик и конец курса. Под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Client } from './helpers.ts';
import { day, phone, Stand, type Data } from './business-kit.ts';

const stands: Stand[] = [];
const stand = async (): Promise<Stand> => { const s = await Stand.of('online_school', ['manager', 'curator', 'owner'], { examples: true }); stands.push(s); return s; };
after(async () => { for (const s of stands) await s.close(); });

const row = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((r) => r.id === id)!.data;
const closed = async (who: Client, s: Stand, base: string): Promise<boolean> => (await who.post(`/bases/${await s.base(base)}/query`, {})).status !== 200;
/** Поток из примеров: цена, даты, куратор и ссылка на уроки. */
const ready = async (s: Stand, more: Data = {}): Promise<string> => {
  const [stream] = await s.rows('streams');
  await s.edit('streams', stream.id, { flw_price: 90_000_00, flw_from: day(7), flw_until: day(60), flw_curator: s.as.curator.id, flw_url: 'https://uroki.example/a', ...more }, s.as.owner);
  return stream.id;
};
/** Ученик оформлен: форма менеджера и задача с ценой. */
const joined = async (s: Stand, stream: string, name: string, tel: string, more: Data = {}): Promise<string> => {
  const client = await s.add('clients', { cl_name: name, cl_phone: tel }, s.as.manager);
  const id = await s.add('studies', { sdy_client: [client], sdy_stream: [stream] }, s.as.manager);
  await s.done(s.as.manager, `оформляет ученика на поток: ${name}`, { ocj_said: 'go', ocj_stream: [stream], ocj_sum: 90_000_00, ocj_first: 30_000_00, ocj_count: 2, ocj_day: day(30), ...more });
  return id;
};
const bills = async (s: Stand, study: string) => (await s.rows('payments')).filter((r) => r.data.sdy_pay?.[0] === study);

test('от заявки до первого урока: место, взносы по срокам и доступ только после оплаты', async () => {
  const s = await stand();
  assert.deepEqual(await s.issues(), []);
  const stream = await ready(s);
  const form = await s.link('lead_new', { ln_name: 'Анна', ln_phone: '+77010000001', ln_want: 'Сменить профессию', ln_stream: [stream] });
  assert.equal(form.status, 200, JSON.stringify(form.body));
  await s.done(s.as.manager, 'связывается с человеком', { ln_said: 'won' });
  assert.equal((await s.rows('leads'))[0].data.ld_status, 'won');
  // Числа не сошлись: задача вернулась с подсказкой.
  await s.done(s.as.manager, 'оформляет ученика на поток', { ocj_said: 'go', ocj_stream: [stream], ocj_sum: 90_000_00, ocj_first: 100_000_00, ocj_count: 2, ocj_day: day(30) });
  await s.done(s.as.manager, 'предоплата не больше всей суммы', { ocj_said: 'go', ocj_stream: [stream], ocj_sum: 90_000_00, ocj_first: 30_000_00, ocj_count: 2, ocj_day: day(30) });
  const [study] = await s.rows('studies');
  assert.deepEqual([study.data.sdy_name, study.data.sdy_status, study.data.sdy_curator], ['Анна, Курс для начинающих, первый поток', 'wait', s.as.curator.id]);
  const list = await bills(s, study.id);
  assert.deepEqual(list.map((r) => [r.data.pm_sum, r.data.pm_status]), [[30_000_00, 'wait'], [30_000_00, 'wait'], [30_000_00, 'wait']]);
  assert.deepEqual([(await row(s, 'streams', stream)).flw_taken, (await row(s, 'streams', stream)).flw_free], [1, 19]);
  await s.done(s.as.manager, 'сообщает ученику, как оплатить');
  // До оплаты куратора не тревожат.
  assert.equal((await s.tasks(s.as.curator)).length, 0);
  await s.edit('payments', list[0].id, { pm_status: 'paid' }, s.as.manager);
  await s.done(s.as.curator, 'открывает доступ к урокам', { oop_due: day(7) });
  assert.match(JSON.stringify(await s.task(s.as.curator, 'отправляет ученику ссылку на уроки')), /Анна/);
  await s.done(s.as.curator, 'отправляет ученику ссылку на уроки');
  assert.deepEqual([(await row(s, 'studies', study.id)).sdy_status, (await row(s, 'studies', study.id)).sdy_due], ['on', day(7)]);
  // Второй взнос доступ второй раз не открывает.
  await s.edit('payments', list[1].id, { pm_status: 'paid' }, s.as.manager);
  assert.equal((await s.tasks(s.as.curator)).length, 0);
  assert.deepEqual(await s.money(), [['income', 30_000_00], ['income', 30_000_00]]);
  // Денег куратор не видит, а менеджер не видит финансов.
  assert.ok(await closed(s.as.curator, s, 'payments'));
  assert.deepEqual([(await s.rows('studies', s.as.curator))[0].data.sdy_price ?? null, (await s.rows('streams', s.as.curator))[0].data.flw_price ?? null], [null, null]);
  assert.equal((await s.as.manager.get('/finance/operations')).status, 403);
  assert.deepEqual(await s.broken(), []);
});

test('мест нет: менеджер выбирает другой поток, а отказ платить освобождает место и закрывает доступ', async () => {
  const s = await stand();
  const stream = await ready(s, { flw_places: 1 });
  const other = (await s.rows('streams'))[1].id;
  const anna = await joined(s, stream, 'Анна', '+77010000001');
  const boris = await joined(s, stream, 'Борис', '+77010000002');
  assert.equal((await row(s, 'studies', boris)).sdy_status, 'new');
  await s.done(s.as.manager, 'мест уже нет, выберите другой', { ocj_said: 'go', ocj_stream: [other], ocj_sum: 50_000_00, ocj_first: null, ocj_count: 1, ocj_day: day(3) });
  assert.deepEqual([(await row(s, 'studies', boris)).sdy_status, (await bills(s, boris)).length, (await row(s, 'streams', stream)).flw_taken], ['wait', 1, 1]);
  const [first] = await bills(s, anna);
  await s.move('payments', first.id, 'pm_until', day(-2));
  await s.tick();
  await s.done(s.as.manager, 'узнаёт, когда придёт оплата', { pl_said: 'no' });
  assert.deepEqual([(await row(s, 'studies', anna)).sdy_status, (await row(s, 'streams', stream)).flw_taken], ['no', 0]);
  assert.deepEqual((await bills(s, anna)).map((r) => r.data.pm_status), ['cancel', 'cancel', 'cancel']);
  assert.match((await s.notices(s.as.curator)).join(' '), /закройте доступ к урокам: Анна/);
  // Передумал: строка остаётся с понятным статусом, оплат нет.
  const client = await s.add('clients', { cl_name: 'Вера', cl_phone: '+77010000003' }, s.as.manager);
  const vera = await s.add('studies', { sdy_client: [client] }, s.as.manager);
  await s.done(s.as.manager, 'оформляет ученика на поток: Вера', { ocj_said: 'no' });
  assert.deepEqual([(await row(s, 'studies', vera)).sdy_status, (await bills(s, vera)).length], ['no', 0]);
  assert.deepEqual(await s.money(), []);
  assert.deepEqual(await s.broken(), []);
});

test('отстал, взял паузу, вернулся и сдал. Курс закончился: кто дошёл до конца, тому предложат следующий', async () => {
  const s = await stand();
  const stream = await ready(s);
  const ids = [];
  for (const [name, tel] of [['Анна', '+77010000001'], ['Борис', '+77010000002']]) {
    const id = await joined(s, stream, name, tel, { ocj_first: null, ocj_count: 1, ocj_day: day(0) });
    ids.push(id);
    await s.edit('payments', (await bills(s, id))[0].id, { pm_status: 'paid' }, s.as.manager);
    await s.done(s.as.curator, `открывает доступ к урокам и знакомится: ${name}`, { oop_due: day(7) });
  }
  const [anna, boris] = ids;
  const late = async (id: string, ago: number, data: Data) => { await s.move('studies', id, 'sdy_due', day(-ago)); await s.tick(); await s.done(s.as.curator, 'узнаёт, что с работой', data); };
  await late(anna, 4, { olg_said: 'pause', olg_back: day(20) });
  assert.deepEqual([(await row(s, 'studies', anna)).sdy_status, (await row(s, 'studies', anna)).sdy_due], ['pause', day(20)]);
  await late(anna, 3, { olg_said: 'more', olg_day: day(5) });
  await s.move('studies', anna, 'sdy_due', day(-5));
  await s.tick();
  await s.done(s.as.curator, 'узнаёт, что с работой', { olg_said: 'done' });
  assert.deepEqual([(await row(s, 'studies', anna)).sdy_status, (await row(s, 'studies', anna)).sdy_works, (await row(s, 'studies', anna)).sdy_due ?? null], ['on', 1, null]);
  await s.move('streams', stream, 'flw_until', day(-2));
  await s.tick();
  await s.done(s.as.curator, 'отмечает, кто не дошёл до конца', { oen_lost: [boris] });
  assert.deepEqual([(await row(s, 'studies', anna)).sdy_status, (await row(s, 'studies', boris)).sdy_status, (await row(s, 'streams', stream)).flw_status], ['done', 'off', 'done']);
  const people = await s.rows('clients');
  assert.deepEqual(people.map((r) => r.data.cl_last ?? null), [day(0), null]);
  // Через несколько дней следующий курс предлагают только Анне, и только если она уже нигде не учится.
  const p = phone();
  try {
    await s.edit('clients', people[0].id, { cl_agree: true }, s.as.manager);
    await s.move('clients', people[0].id, 'cl_last', day(-6));
    await s.tick();
    assert.deepEqual(p.sent.map((x) => /следующий курс/.test(x.text)), [true]);
  } finally { p.off(); }
  assert.deepEqual(await s.broken(), []);
});

test('поток ещё не начался: первую работу ждут после старта, в письме названа дата. Ссылки нет: куратор её впишет', async () => {
  const s = await stand();
  const stream = await ready(s, { flw_from: day(40), flw_until: day(90) });
  const p = phone();
  try {
    const anna = await joined(s, stream, 'Анна', '+77010000001', { ocj_first: null, ocj_count: 1, ocj_day: day(0) });
    await s.edit('payments', (await bills(s, anna))[0].id, { pm_status: 'paid' }, s.as.manager);
    const open = async () => JSON.stringify((await s.as.curator.get(`/tasks/${(await s.task(s.as.curator, 'открывает доступ к урокам')).id}`)).body);
    assert.ok((await open()).includes(day(47)), 'неделя после старта');
    await s.done(s.as.curator, 'открывает доступ к урокам', { oop_due: day(47) });
    assert.match(p.sent.at(-1)!.text, /доступ открыт \(начинаем .+\)\. Уроки здесь: https:\/\/uroki\.example\/a\./);
    const sent = p.sent.length;
    await s.edit('streams', stream, { flw_url: null, flw_from: day(-3) }, s.as.owner);
    const boris = await joined(s, stream, 'Борис', '+77010000002', { ocj_first: null, ocj_count: 1, ocj_day: day(0) });
    await s.edit('payments', (await bills(s, boris))[0].id, { pm_status: 'paid' }, s.as.manager);
    assert.ok((await open()).includes(day(7)), 'курс уже идёт: неделя от сегодня');
    await s.done(s.as.curator, 'открывает доступ к урокам', { oop_due: day(7) });
    await s.done(s.as.curator, 'вписывает её в базе «Потоки»');
    assert.ok(p.sent.slice(sent).every((x) => !x.text.includes('Уроки здесь')));
  } finally { p.off(); }
  assert.deepEqual(await s.broken(), []);
});

test('бросил курс: о взносах не напоминают, пока менеджер не решит, отменить их или платить дальше', async () => {
  const s = await stand();
  const stream = await ready(s);
  const quit = async (name: string, tel: string, said: string) => {
    const id = await joined(s, stream, name, tel);
    const list = await bills(s, id);
    await s.edit('payments', list[0].id, { pm_status: 'paid' }, s.as.manager);
    await s.done(s.as.curator, `открывает доступ к урокам и знакомится: ${name}`, { oop_due: day(7) });
    await s.edit('studies', id, { sdy_status: 'off', sdy_why: 'time' }, s.as.curator);
    // Пока решают, срок взноса подошёл: никого не просят платить.
    await s.move('payments', list[1].id, 'pm_until', day(-2));
    await s.tick();
    assert.equal((await s.tasks(s.as.manager)).filter((x) => /когда придёт оплата|напоминает об оплате/i.test(JSON.stringify(x))).length, 0);
    await s.done(s.as.manager, `что со взносами: ${name}`, { oqt_said: said });
    return (await bills(s, id)).map((r) => r.data.pm_status);
  };
  assert.deepEqual(await quit('Анна', '+77010000001', 'off'), ['paid', 'cancel', 'cancel']);
  assert.deepEqual(await quit('Борис', '+77010000002', 'keep'), ['paid', 'wait', 'wait']);
  // Все взносы уплачены: спрашивать не о чем.
  const vera = await joined(s, stream, 'Вера', '+77010000003', { ocj_first: null, ocj_count: 1, ocj_day: day(0) });
  await s.edit('payments', (await bills(s, vera))[0].id, { pm_status: 'paid' }, s.as.manager);
  await s.done(s.as.curator, 'открывает доступ к урокам и знакомится: Вера', { oop_due: day(7) });
  await s.edit('studies', vera, { sdy_status: 'off', sdy_why: 'time' }, s.as.curator);
  assert.equal((await s.tasks(s.as.manager)).filter((x) => JSON.stringify(x).includes('со взносами: Вера')).length, 0);
  assert.deepEqual(await s.broken(), []);
});
