// Фотограф: заявка, предоплата, напоминание, отбор, обработка к сроку, остаток до отдачи и повторная съёмка через год.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { day, ok, phone, Stand } from './business-kit.ts';
import { answer, due, figures, screens, wake } from './business-deals-kit.ts';

const stands: Stand[] = [];
const clear = async () => { for (const s of stands.splice(0)) await s.close(); };
const open = async (): Promise<Stand> => { await clear(); const s = await Stand.of('photo', ['photographer', 'retoucher'], { examples: true }); stands.push(s); return s; };
after(clear);
const shoot = async (s: Stand) => (await s.rows('shoots')).at(-1)!;
const at = (n: number, time = '09:00') => new Date(`${day(n)}T${time}:00Z`).toISOString();
const bills = async (s: Stand) => (await s.rows('payments')).map((p) => [p.data.pm_what, p.data.pm_sum, p.data.pm_status]);

test('съёмка: заявка по ссылке, предоплата, отбор по ссылке, ретушёр, остаток до отдачи, отзыв и приглашение через год', async () => {
  const s = await open();
  const { photographer: me, retoucher } = s.as;
  assert.deepEqual(await s.issues(), []);
  const services = await s.rows('price_list');
  assert.ok(services.length >= 4 && services.every((x) => x.data.sv_price === undefined), 'примеры услуг без цен');
  const family = services.find((x) => x.data.sv_name === 'Семейная съёмка')!.id;
  await s.edit('price_list', family, { sv_price: '300' }, me);
  const sent = await s.link('shoot_link', { shl_name: 'Анна', shl_phone: '+77010000001', shl_service: [family], shl_day: day(5), shl_place: 'Парк', shl_public: true, shl_agree: true, shl_from: 'social' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  await s.done(me, 'договаривается о съёмке: Семейная съёмка, Анна', { shl_said: 'talk', shl_what: [family], shl_at: at(5), shl_where: 'Парк', shl_pre: 100_00, shl_until: day(2) });
  const card = await shoot(s);
  assert.deepEqual([card.data.sht_name, card.data.sht_status, card.data.sht_sum, card.data.sht_public, await bills(s)], ['Семейная съёмка: Анна', 'hold', 300_00, true, [['Предоплата за съёмку: Семейная съёмка: Анна', 100_00, 'wait']]]);
  // На то же время вторую съёмку не поставить.
  const twice = await me.post(`/processes/${await s.process('shoot_new')}/start`, { data: { shn_name: 'Борис', shn_phone: '+77010000002', shn_service: [family], shn_at: at(5) } });
  assert.equal(twice.status, 400, JSON.stringify(twice.body));
  await s.task(me, 'просит предоплату');
  await s.edit('payments', (await s.rows('payments'))[0].id, { pm_status: 'paid' }, me);
  assert.deepEqual([(await shoot(s)).data.sht_status, await s.tasks(me)], ['sure', []]);

  const tel = phone();
  await s.move('shoots', card.id, 'sht_at', 20);
  await s.tick();
  assert.ok(tel.sent.some((m) => m.text.includes('Напоминаем о съёмке') && m.text.includes('Подберите одежду')), JSON.stringify(tel.sent));
  await s.move('shoots', card.id, 'sht_at', -3);
  await s.tick();
  await s.edit('shoots', card.id, { sht_who: (await s.t.sql`select id from users where name = ${'Сотрудник 2'}`)[0].id }, me);
  await s.done(me, 'отмечает, как прошла съёмка', { shw_said: 'pick', shw_raw: 'https://cloud.example.com/a' });
  assert.ok(tel.sent.at(-1)!.text.includes('https://cloud.example.com/a') && tel.sent.at(-1)!.text.includes('30'), tel.sent.at(-1)!.text);
  const page = await answer(s, 'shoot_pick', { shp_said: 'list', shp_list: '3, 7, 12' });
  assert.ok(page.includes('https://cloud.example.com/a') && !/300|Предоплата/.test(page), 'клиент видит снимки, а не деньги');
  assert.deepEqual([(await shoot(s)).data.sht_status, (await shoot(s)).data.sht_due, (await shoot(s)).data.sht_picked], ['edit', day(14), '3, 7, 12']);
  // Ретушёр видит, что и к какому сроку, но не деньги и не телефон.
  const [seen] = await s.rows('shoots', retoucher);
  assert.deepEqual([seen.data.sht_picked, Object.keys(seen.data).filter((k) => /sum|pre$|paid|left|hold/.test(k)), 'cl_phone' in (await s.rows('clients', retoucher))[0].data, (await retoucher.get('/finance/operations')).status], ['3, 7, 12', [], false, 403]);
  const job = await s.task(retoucher, 'обрабатывает снимки: Семейная съёмка: Анна');
  assert.ok(job.dueAt.slice(0, 10) >= day(13), job.dueAt);
  await s.done(retoucher, 'обрабатывает снимки', { she_link: 'https://cloud.example.com/ready' });
  assert.deepEqual([(await shoot(s)).data.sht_status, (await bills(s)).at(-1)], ['ready', ['Остаток за съёмку: Семейная съёмка: Анна', 200_00, 'wait']]);
  assert.ok(!tel.sent.some((m) => m.text.includes('/ready')), 'до оплаты ссылка не ушла');
  await s.edit('payments', (await s.rows('payments'))[1].id, { pm_status: 'paid' }, me);
  assert.ok(tel.sent.some((m) => m.text.includes('https://cloud.example.com/ready')));
  assert.deepEqual([(await shoot(s)).data.sht_status, await s.money(), await s.tasks(me), (await s.rows('clients'))[0].data.cl_last], ['done', [['income', 100_00], ['income', 200_00]], [], day(0)]);
  await wake(s);
  assert.ok(tel.sent.at(-1)!.text.includes('Как вам снимки?'));
  const [anna] = await s.rows('clients');
  await s.move('clients', anna.id, 'cl_last', day(-331));
  await s.tick();
  assert.ok(tel.sent.at(-1)!.text.includes('Прошёл почти год'), tel.sent.at(-1)!.text);
  tel.off();
  assert.deepEqual(await s.broken(), []);
  assert.deepEqual(Object.keys(await screens(s, retoucher)), ['Снимки в обработке']);
  assert.ok((await screens(s, me))['Мои съёмки']);
  assert.ok((await figures(me))['Какие съёмки приносят больше'].rows.length);
});

test('съёмка без каналов: звонит сам, перенос, отдал без оплаты, отмена возвращает время и деньги', async () => {
  const s = await open();
  const { photographer: me } = s.as;
  const [service] = await s.rows('price_list');
  const book = (more: object) => s.start('shoot_new', { shn_name: 'Борис', shn_phone: '+77010000002', shn_service: [service.id], shn_at: at(3), shn_where: 'Студия', shn_sum: 200_00, ...more }, me);
  await book({});
  const card = await shoot(s);
  assert.deepEqual([card.data.sht_status, await bills(s)], ['sure', []]);
  await s.move('shoots', card.id, 'sht_at', 20);
  await s.tick();
  await s.done(me, 'напоминает клиенту о съёмке', {});
  await s.move('shoots', card.id, 'sht_at', -3);
  await s.tick();
  // Перенесли: вопрос придёт снова к новому времени.
  await s.done(me, 'отмечает, как прошла съёмка', { shw_said: 'move', shw_service: [service.id], shw_new: at(6) });
  assert.deepEqual([(await shoot(s)).data.sht_at, (await shoot(s)).data.sht_status], [at(6), 'sure']);
  await s.move('shoots', card.id, 'sht_at', -4);
  await s.tick();
  await s.done(me, 'отмечает, как прошла съёмка', { shw_said: 'edit' });
  // Ретушёра не назначили: задача у самого фотографа. Остаток не пришёл, но снимки отдали.
  await s.done(me, 'обрабатывает снимки', { she_link: 'https://cloud.example.com/b' });
  await s.done(me, 'говорит клиенту, что снимки готовы', {});
  await s.done(me, 'Отдаёте без оплаты?', {});
  await s.done(me, 'отправляет готовые снимки', {});
  assert.deepEqual([(await shoot(s)).data.sht_status, await s.money(), (await bills(s))[0][2]], ['done', [], 'wait']);
  await wake(s);
  await s.done(me, 'просит отзыв о съёмке', {});
  // Обещанные деньги не пришли в срок: о них спросят, и доход запишется сам.
  await due(s, 'payments', (await s.rows('payments'))[0].id, 'pm_until');
  assert.equal((await bills(s))[0][2], 'late');
  await s.done(me, 'узнаёт, когда придёт оплата: Борис', { pl_said: 'paid' });
  assert.deepEqual([await s.money(), await s.tasks(me)], [[['income', 200_00]], []]);

  // Отмена: время снова свободно, предоплату вернули.
  await book({ shn_name: 'Вера', shn_phone: '+77010000003', shn_at: at(8), shn_pre: 50_00 });
  await s.edit('payments', (await s.rows('payments'))[1].id, { pm_status: 'paid' }, me);
  const second = await shoot(s);
  await s.edit('shoots', second.id, { sht_status: 'cancel' }, me);
  await s.done(me, 'решает, вернуть ли предоплату', { sho_sum: 50_00 });
  assert.deepEqual([(await shoot(s)).data.sht_at, (await shoot(s)).data.sht_was, await s.money()], [undefined, at(8), [['income', 200_00], ['income', 50_00], ['expense', 50_00]]]);
  await ok(me.post(`/processes/${await s.process('shoot_new')}/start`, { data: { shn_name: 'Глеб', shn_phone: '+77010000004', shn_service: [service.id], shn_at: at(8), shn_sum: 100_00 } }));
  await s.rest();
  assert.deepEqual([(await shoot(s)).data.sht_at, await s.broken()], [at(8), []]);
});
