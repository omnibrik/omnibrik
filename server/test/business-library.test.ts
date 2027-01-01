// Случаи, на которых готовые процессы раньше останавливались: статус поставили руками, у человека нет входа в CRM, заместителем выбрали самого себя.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, ok, Stand, type Data } from './business-kit.ts';

const stands: Stand[] = [];
after(async () => { for (const s of stands) await s.close(); });
const keep = async (stand: Promise<Stand>): Promise<Stand> => { const s = await stand; stands.push(s); return s; };
const shelf = (...a: Parameters<typeof Stand.shelf>) => keep(Stand.shelf(...a));

/** Бронь: шаблон, база, кто отвечает, строка со статусом «Ждём предоплату». */
const HOLDS: [id: string, base: string, key: string, who: string, row: (s: Stand, client: string) => Promise<Data>][] = [
  ['stay', 'stays', 'sty', 'desk', async (s, client) => ({ sty_name: 'Домик', sty_client: [client], sty_place: [await s.add('rooms', { rmm_name: 'Домик', rmm_price: 100_00 })], sty_from: day(5), sty_until: day(7) })],
  ['rental', 'rentals', 'rnl', 'manager', async (s, client) => ({ rnl_name: 'Дрель', rnl_client: [client], rnl_place: [await s.add('rent_things', { rth_name: 'Дрель', rth_price: 10_00 })], rnl_from: day(5), rnl_until: day(7) })],
  ['events', 'parties', 'pty', 'manager', async (_, client) => ({ pty_name: 'Свадьба', pty_client: [client], pty_day: day(40), pty_sum: 500_00 })],
  ['photo', 'shoots', 'sht', 'photographer', async (_, client) => ({ sht_name: 'Портрет', sht_client: [client], sht_sum: 100_00 })],
];
for (const [id, base, key, who, row] of HOLDS) test(`${id}: «Ждём предоплату» поставили в карточке без срока, и ждут два дня`, async () => {
  const s = await keep(Stand.of(id, [who]));
  const client = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' });
  const card = await s.add(base, { ...(await row(s, client)), [`${key}_status`]: 'new', [`${key}_pre`]: 50_00 });
  await s.edit(base, card, { [`${key}_status`]: 'hold' });
  const mine = async () => (await s.rows(base)).find((r) => r.id === card)!.data;
  assert.deepEqual([(await mine())[`${key}_status`], (await mine())[`${key}_hold`]], ['hold', day(2)]);
  const [bill] = await s.rows('payments');
  assert.deepEqual([bill.data.pm_sum, bill.data.pm_until, bill.data.pm_status], [50_00, day(2), 'wait']);
  // Срок назвали сами: он не меняется.
  const other = await s.add(base, { ...(await row(s, client)), ...(key === 'pty' || key === 'sht' ? {} : { [`${key}_from`]: day(15), [`${key}_until`]: day(17) }), [`${key}_status`]: 'new', [`${key}_pre`]: 20_00 });
  await s.edit(base, other, { [`${key}_status`]: 'hold', [`${key}_hold`]: day(9) });
  assert.equal((await s.rows(base)).find((r) => r.id === other)!.data[`${key}_hold`], day(9));
  assert.deepEqual(await s.broken(), []);
});

test('увольнение: у человека нет входа в CRM, и расчёт считает финансист', async () => {
  const s = await shelf(['dismissal'], ['finance', 'findir'], { bases: ['staff'] });
  const { finance, author } = s.as;
  const begin = () => author.post(`/processes/${p}/start`, { data: {} });
  const p = await s.process('dismissal');
  // Без основной валюты зарплату не посчитать, и об этом сказано сразу, а не в середине увольнения.
  assert.match(JSON.stringify((await begin()).body), /Сначала выберите основную валюту/);
  await ok(s.t.admin.put('/finance/main', { currency: 'USD' }));
  assert.doesNotMatch(JSON.stringify((await begin()).body), /основную валюту/);
  const [card, paid] = [await s.add('staff', { st_name: 'Разнорабочий', st_status: 'works' }), await s.add('staff', { st_name: 'Сторож', st_status: 'works' })];
  const leave = (id: string) => s.start('dismissal', { ds_person: [id], ds_reason: 'По желанию', ds_last: day(0) }, author);
  const state = async () => (await s.rows('staff')).map((r) => [r.data.st_status, r.data.st_left ?? null]);
  await leave(card);
  await s.done(finance, 'считает и выплачивает окончательный расчёт', { ds_given: 300_00 });
  await leave(paid);
  await s.done(finance, 'считает и выплачивает окончательный расчёт', { ds_given: 0 });
  assert.deepEqual([await state(), await s.money(), await s.broken()], [[['dismissed', day(0)], ['dismissed', day(0)]], [['expense', 300_00]], []]);
  assert.deepEqual((await s.requests()).map((r) => r.status), ['done', 'done']);
});

test('отпуск: заменить самого себя нельзя, и об этом сказано до согласования', async () => {
  const s = await shelf(['day_off'], ['owner']);
  const { owner, author } = s.as;
  await s.start('day_off', { vc_kind: 'rest', vc_from: day(1), vc_to: day(3), vc_instead: author.id }, author);
  const [r] = await s.requests();
  assert.deepEqual([r.status, r.result, await s.tasks(owner)], ['failed', 'Заменить вас должен другой человек. Выберите его и подайте заявку ещё раз', []]);
  await s.start('day_off', { vc_kind: 'rest', vc_from: day(1), vc_to: day(3) }, author);
  await s.decide(owner, 'согласует дни', true);
  assert.deepEqual([(await s.requests()).at(-1)!.status, await s.broken()], ['done', []]);
});

test('отчёт команды: спрашивать некого, и об этом сказано', async () => {
  const s = await shelf(['week_answer', 'week_report'], ['owner']);
  await s.add('staff', { st_name: 'Без входа', st_status: 'works' });
  await s.clock();
  const [r] = await s.requests();
  assert.deepEqual([r.status, r.result], ['failed', 'Спрашивать некого: заведите карточки сотрудников и укажите в них вход в CRM']);
  assert.deepEqual(await s.broken(), []);
});

test('запись по ссылке на пустой системе: клиенту сказано, что делать, а администратору, чего не хватает', async () => {
  const s = await keep(Stand.empty());
  const { todo } = await s.take('visit_link');
  assert.ok(todo.some((x) => /^Назначьте людей/.test(x)), todo.join('\n'));
  assert.ok(todo.some((x) => /Добавьте строки в базу «Услуги»/.test(x)), todo.join('\n'));
  const [{ token }] = await s.t.sql`select token from process_links where process_id = ${await s.process('visit_link')}`;
  const page = (await s.t.app.inject({ url: `/api/start/${token}` })).json();
  const field = (type: string) => page.form.find((f: { type: string; outside?: object }) => f.type === type && (type !== 'link' || f.outside)).id;
  const pick = (await s.t.app.inject({ method: 'POST', url: `/api/start/${token}/pick`, payload: { field: field('link'), q: '', data: {} } })).json();
  assert.deepEqual([pick.rows, pick.why], [[], 'Сейчас выбрать нечего. Позвоните или напишите нам']);
  const free = (await s.t.app.inject({ url: `/api/start/${token}/slots?field=${field('datetime')}` })).json();
  assert.deepEqual([free.days, free.why], [[], 'Сейчас записаться нельзя. Позвоните или напишите нам']);
  // Появились люди и услуги: говорить больше не о чем.
  await s.person('master');
  await s.add('price_list', { sv_name: 'Стрижка', sv_minutes: 30, sv_open: true });
  const rows = (await s.t.app.inject({ method: 'POST', url: `/api/start/${token}/pick`, payload: { field: field('link'), q: '', data: {} } })).json();
  assert.deepEqual([rows.rows.length, rows.why], [1, undefined]);
  assert.equal((await s.t.app.inject({ url: `/api/start/${token}/slots?field=${field('datetime')}` })).json().why, undefined);
});
