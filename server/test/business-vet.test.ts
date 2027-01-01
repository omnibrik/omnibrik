// Ветеринарная клиника: хозяин и питомец это две карточки, прививка зовёт обратно, после операции звонят, а об умершем питомце система молчит. Под людьми нужных ролей.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Client } from './helpers.ts';
import { day, phone, Stand, type Data } from './business-kit.ts';

const stands: Stand[] = [];
const stand = async (): Promise<Stand> => { const s = await Stand.of('vet', ['desk', 'doctor', 'owner'], { examples: true }); stands.push(s); return s; };
after(async () => { for (const s of stands) await s.close(); });

const row = async (s: Stand, base: string, id: string): Promise<Data> => (await s.rows(base)).find((r) => r.id === id)!.data;
const closed = async (who: Client, s: Stand, base: string): Promise<boolean> => (await who.post(`/bases/${await s.base(base)}/query`, {})).status !== 200;
const service = async (s: Stand, name: string): Promise<string> => (await s.rows('price_list')).find((r) => r.data.sv_name === name)!.id;
const free = async (s: Stand, serviceId: string): Promise<string> => (await s.open('visit_link', 'bk_at', { service: serviceId }))[0];
/** Приём прошёл: ресепшен отметил приход и оплату, врач записал осмотр. */
const held = async (s: Stand, visit: string, doctor: Data, paid: Data = { bf_paid: 'now', bf_sum: 8_000_00 }): Promise<void> => {
  await s.move('visits', visit, 'vi_at', -2);
  await s.tick();
  await s.done(s.as.desk, 'отмечает, как прошёл визит', { bf_said: 'came', ...paid });
  await s.done(s.as.doctor, 'записывает осмотр и назначения', { vcl_done: 'Здоров', ...doctor });
};
const ANNA = { bk_name: 'Анна', bk_phone: '+77010000001', bk_rule: true };

test('хозяин записывается сам: второй питомец это вторая карточка, а хозяин один. Врач видит питомца, но не телефон', async () => {
  const s = await stand();
  assert.deepEqual(await s.issues(), []);
  const rabies = await service(s, 'Прививка от бешенства');
  for (const [pet, kind] of [['Барсик', 'cat'], ['Рекс', 'dog'], ['барсик', 'cat']]) {
    const r = await s.link('visit_link', { ...ANNA, bk_service: [rabies], bk_at: await free(s, rabies), bk_pet: pet, bk_kind: kind });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  assert.equal((await s.rows('clients')).length, 1);
  assert.deepEqual((await s.rows('pets')).map((r) => [r.data.pet_name, r.data.pet_kind, r.data.pet_ahead]), [['Барсик', 'cat', 2], ['Рекс', 'dog', 1]]);
  assert.deepEqual((await s.rows('visits')).map((r) => r.data.vi_name), ['Барсик, Анна', 'Рекс, Анна', 'барсик, Анна']);
  assert.equal((await s.rows('clients'))[0].data.pet_n, 2);

  // Врач: приём, вес и прививка. Срок повтора подставлен из услуги, деньги записаны один раз.
  const [first] = await s.rows('visits');
  await held(s, first.id, { vcl_weight: 4.2, vcl_jab: 'rabies', vcl_drug: 'Серия 17', vcl_next: day(365) });
  const [barsik] = await s.rows('pets');
  assert.deepEqual([barsik.data.pet_weight, barsik.data.pet_last, barsik.data.pet_next, barsik.data.pet_mood ?? null], [4.2, day(0), day(365), null]);
  assert.deepEqual((await s.rows('pet_shots')).map((r) => [r.data.jab_name, r.data.jab_next, r.data.jab_drug, r.data.jab_status]), [['Барсик: Прививка от бешенства', day(365), 'Серия 17', 'on']]);
  assert.deepEqual(await s.money(), [['income', 8_000_00]]);
  assert.equal((await s.rows('clients', s.as.doctor))[0].data.cl_phone ?? null, null);
  assert.ok(await closed(s.as.doctor, s, 'payments'));
  assert.ok(!(await s.rows('visits', s.as.desk)).some((r) => 'vi_done' in r.data));
  assert.equal((await s.rows('visits', s.as.doctor)).find((r) => r.id === first.id)!.data.vi_done, 'Здоров');
  assert.deepEqual(await s.broken(), []);
});

test('пора на прививку: зовут за две недели, записанного не тревожат, новая прививка закрывает прежнюю', async () => {
  const s = await stand();
  const anna = await s.add('clients', { cl_name: 'Анна', cl_phone: '+77010000001' }, s.as.desk);
  const rex = await s.add('pets', { pet_name: 'Рекс', pet_owner: [anna], pet_kind: 'dog' }, s.as.desk);
  await s.add('pet_shots', { jab_name: 'Рекс: От клещей и блох', jab_pet: [rex], jab_client: [anna], jab_what: 'ticks', jab_next: day(10) }, s.as.doctor);
  await s.tick();
  assert.match(JSON.stringify(await s.task(s.as.desk, 'зовёт на прививку')), /Рекс.*77010000001/);
  await s.done(s.as.desk, 'зовёт на прививку', { vjb_said: 'later', vjb_day: day(2) });
  // Записали постоянного питомца: ни хозяина, ни кличку вписывать заново не нужно.
  const ticks = await service(s, 'Обработка от клещей');
  await s.start('visit_desk', { bd_client: [anna], bd_known: [rex], bd_service: [ticks], bd_master: s.as.doctor.id, bd_at: await free(s, ticks) }, s.as.desk);
  const [visit] = await s.rows('visits');
  assert.deepEqual([visit.data.vi_name, visit.data.pet_link[0], (await s.rows('pets')).length], ['Рекс, Анна', rex, 1]);
  await s.skip();
  assert.deepEqual((await s.tasks(s.as.desk)).filter((x) => /прививку/.test(JSON.stringify(x))), []);
  await held(s, visit.id, { vcl_jab: 'ticks', vcl_next: day(30) }, { bf_paid: 'later', bf_sum: 3_000_00, bf_until: day(5) });
  assert.deepEqual((await s.rows('pet_shots')).map((r) => [r.data.jab_status, r.data.jab_next]), [['again', day(10)], ['on', day(30)]]);
  // Со связью сначала пишут, а звонят, только если хозяин за два дня не записался.
  const p = phone();
  try {
    await s.move('pet_shots', (await s.rows('pet_shots'))[1].id, 'jab_next', day(12));
    await s.tick();
    assert.deepEqual(p.sent.map((x) => /Рекс.*подходит срок: От клещей и блох/.test(x.text)), [true]);
    assert.equal((await s.tasks(s.as.desk)).length, 0);
    await s.skip();
    await s.done(s.as.desk, 'зовёт на прививку', { vjb_said: 'no' });
  } finally { p.off(); }
  assert.equal((await s.rows('pet_shots'))[1].data.jab_status, 'no');
  assert.deepEqual(await s.money(), []);
  // Задача позвонить уже стоит, а питомец умер: она уходит сама.
  const call = async () => (await s.tasks(s.as.desk)).filter((x) => /прививку/.test(JSON.stringify(x))).length;
  await s.add('pet_shots', { jab_name: 'Рекс: Комплексная', jab_pet: [rex], jab_client: [anna], jab_what: 'complex', jab_next: day(9) }, s.as.doctor);
  await s.tick();
  await s.skip();
  assert.equal(await call(), 1);
  await s.edit('pets', rex, { pet_state: 'gone' }, s.as.desk);
  assert.equal(await call(), 0);
  assert.deepEqual(await s.broken(), []);
});

test('после операции звонят узнать, как он. Питомец умер: о нём больше не напоминают никогда', async () => {
  const s = await stand();
  const surgery = await service(s, 'Стерилизация');
  const at = await free(s, await service(s, 'УЗИ'));
  await s.start('visit_desk', { bd_name: 'Борис', bd_phone: '+77010000002', bd_pet: 'Мурка', bd_kind: 'cat', bd_service: [surgery], bd_master: s.as.doctor.id, bd_at: at }, s.as.desk);
  const [visit] = await s.rows('visits');
  // Перед операцией хозяину скажут, как подготовить питомца.
  await s.move('visits', visit.id, 'vi_at', 23);
  await s.tick();
  assert.match(JSON.stringify(await s.task(s.as.desk, 'напоминает хозяину о записи')), /Не кормите питомца 12 часов/);
  await s.done(s.as.desk, 'напоминает хозяину о записи', { br_said: 'yes' });
  await held(s, visit.id, { vcl_call: 3, vcl_jab: 'complex', vcl_next: day(365), vcl_weight: 3 });
  assert.equal((await row(s, 'visits', visit.id)).pet_ask, day(3));
  const ring = async (visitId: string) => { await s.move('visits', visitId, 'pet_ask', day(-1)); await s.tick(); };
  await ring(visit.id);
  await s.done(s.as.desk, 'узнаёт, как себя чувствует питомец после приёма', { vcr_how: 'worse', vcr_words: 'Не ест второй день' });
  // Телефона и суммы врач не видит и через заявку: свой визит он откроет, а звонок хозяину ему не виден.
  const close = (await s.requests()).find((r) => r.process === 'visit_close')!;
  const mine = JSON.stringify((await s.as.doctor.get(`/requests/${close.id}`)).body);
  assert.deepEqual([mine.includes('Здоров'), mine.includes('800000'), mine.includes('77010000002')], [true, false, false]);
  assert.ok(!JSON.stringify((await s.as.doctor.get(`/requests/${(await s.requests()).find((r) => r.process === 'pet_ask')!.id}`)).body).includes('77010000002'));
  assert.ok(!('vi_sum' in (await s.rows('visits', s.as.doctor))[0].data));
  assert.match((await s.notices(s.as.doctor)).join(' '), /стало хуже: Мурка, Борис. Не ест второй день/);

  const [murka] = await s.rows('pets');
  await s.start('visit_desk', { bd_client: murka.data.pet_owner, bd_known: [murka.id], bd_service: [surgery], bd_master: s.as.doctor.id, bd_at: await free(s, surgery).catch(() => at) }, s.as.desk);
  // Задача узнать, как он, уже стоит, а питомец умер: она уходит сама.
  await s.edit('visits', visit.id, { pet_ask: day(0) });
  await ring(visit.id);
  const calls = async () => (await s.tasks(s.as.desk)).filter((x) => /чувствует питомец/.test(JSON.stringify(x))).length;
  assert.equal(await calls(), 1);
  await s.edit('pets', murka.id, { pet_state: 'gone' }, s.as.desk);
  assert.equal(await calls(), 0);
  assert.deepEqual([(await row(s, 'pets', murka.id)).pet_next ?? null, (await s.rows('pet_shots'))[0].data.jab_status, (await s.rows('visits'))[1].data.vi_status], [null, 'off', 'cancel']);
  await s.move('pet_shots', (await s.rows('pet_shots'))[0].id, 'jab_next', day(5));
  await s.move('visits', (await s.rows('visits'))[1].id, 'vi_at', 20);
  const before = (await s.tasks(s.as.desk)).length;
  await s.tick();
  assert.equal((await s.tasks(s.as.desk)).length, before);

  // Год не были: зовут на осмотр.
  const vera = await s.add('clients', { cl_name: 'Вера', cl_phone: '+77010000003' }, s.as.desk);
  const kesha = await s.add('pets', { pet_name: 'Кеша', pet_owner: [vera], pet_kind: 'bird', pet_next: day(-1) }, s.as.desk);
  await s.tick();
  await s.done(s.as.desk, 'зовёт на осмотр', { vbk_said: 'left' });
  assert.equal((await row(s, 'pets', kesha)).pet_state, 'left');
  assert.deepEqual(await s.broken(), []);
});
