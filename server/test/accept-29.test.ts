// Приёмка, пункт 29. Одно и то же время разом занимают клиенты в своих кабинетах, человек по ссылке с сайта и администратор в таблице: достаётся одному.
// И каждый клиент видит в кабинете только себя. Полный обход чужих заявок, файлов и переписки: portal.test.ts.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { newPortalProcess } from '@crm/shared/portal';
import { newSlot } from '@crm/shared/slots';
import { enter, fakeSender, forgetLimits, kit, makeBase, nextIp, ok, publish, step, testApp, type Browser, type TestApp } from './portal-kit.ts';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
const day = (n: number) => addDays(ourToday(), n);
before(async () => {
  t = await testApp();
  fakeSender('email', 'email');
  k = await kit(t);
  await k.save();
});
after(() => t.close());

test('десять клиентов в кабинетах, человек по ссылке и администратор на одно время: записан ровно один, остальным сказано выбрать другое', async () => {
  const visits = await makeBase(t, { Клиент: { type: 'text' } });
  const at = (await ok(t.admin.post(`/bases/${visits.id}/fields`, { name: 'Время', type: 'datetime', slot: { ...newSlot(), hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '12:00' }], holidays: false, notice: 0 } }))).id;
  const def = (kind: string) => ({
    start: { kind }, title: 'Запись', teams: null, form: [{ id: 'name', name: 'Имя', type: 'text' }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...newSlot(), same: `${visits.id}.${at}` } }],
    steps: [step('record', { id: 'write', op: 'create', baseId: visits.id, set: [{ fieldId: visits.f.Клиент, value: { ref: 'data.name' } }, { fieldId: at, value: { ref: 'data.at' } }] })],
  }) as never;
  const [book, link] = [await publish(t, def('button')), await publish(t, def('link'))];
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${link}`;
  await k.save({ processes: [...k.settings.processes, { ...newPortalProcess(book), name: 'Запись', fields: [{ id: 'at', name: '', show: 'same' }, { id: 'name', name: '', show: 'same' }] }] });

  const people: { name: string; b: Browser }[] = [];
  for (let i = 0; i < 10; i++) {
    const id = await k.base.add({ Имя: `Клиент-${i}`, Почта: `client${i}@example.com` });
    await k.invite(id);
    forgetLimits();
    people.push({ name: `Клиент-${i}`, b: await enter(t, `client${i}@example.com`) });
  }
  const url = `/portal/processes/${book}`;
  for (let round = 0; round < 3; round++) {
    forgetLimits();
    const [time] = (await ok(people[0].b.get(`${url}/slots?field=at&from=${day(3 + round)}`))).days[0].times as string[];
    const all = await Promise.all([
      ...people.map(async ({ name, b }) => { const r = await b.post(url, { data: { name, at: time } }); return { who: name, status: r.status, error: r.body?.error }; }),
      t.app.inject({ method: 'POST', url: `/api/start/${token}`, remoteAddress: nextIp(), payload: { data: { name: 'По ссылке', at: time } } }).then((r) => ({ who: 'По ссылке', status: r.statusCode, error: r.json().error })),
      t.admin.post(`/bases/${visits.id}/rows`, { data: { [visits.f.Клиент]: 'Из таблицы', [at]: time } }).then((r) => ({ who: 'Из таблицы', status: r.status, error: r.body.error })),
    ]);
    const won = all.filter((x) => x.status === 200);
    assert.equal(won.length, 1, JSON.stringify(all));
    for (const x of all.filter((x) => x.status !== 200)) assert.deepEqual([x.status, x.error.code], [400, 'taken'], `${x.who}: ${JSON.stringify(x.error)}`);
    await t.settle();
    const rows = await t.sql<{ who: string }[]>`select data ->> ${visits.f.Клиент} as who from rows where base_id = ${visits.id} and deleted_at is null and data ->> ${at} = ${time}`;
    assert.deepEqual(rows.map((r) => r.who), [won[0].who], 'в таблице одна запись, и она того, кому ответили «записаны»');
    assert.ok(!(await ok(people[1].b.get(`${url}/slots?field=at&from=${day(3 + round)}`))).days[0].times.includes(time), 'время больше никому не предлагают');
  }

  // Каждый видит только свои записи и заявки: ни имён, ни числа чужих.
  for (const { name, b } of people) {
    forgetLimits();
    const seen = JSON.stringify([await ok(b.get('/portal/requests')), await ok(b.get('/portal/bookings')), await ok(b.get('/portal/me'))]);
    for (const other of [...people.map((p) => p.name), 'По ссылке', 'Из таблицы', 'Анна', 'Вера'].filter((x) => x !== name)) assert.ok(!seen.includes(other), `${name} видит «${other}»`);
  }
});
