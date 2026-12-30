// Дни у самого края календаря. После 31.12.9999 дата не помещается в свой вид, и перебор дней однажды не кончился: один запрос держал весь сервер.
import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import type { DateStart, Step, TaskStep, WaitStep } from '@crm/shared/process';
import { addDays, emptyReport, goalFor, nextStep } from '@crm/shared/report';
import { toIcs } from '@crm/shared/ics';
import { makeStep } from '@crm/shared/steps';
import { makeBase, ok, publish, start, testApp, turn, when, type TestApp } from './bricks-kit.ts';
import { tooFar } from '../src/core/read.ts';
import { dateMoment, dateTick } from '../src/modules/engine/dates.ts';
import { nextDate } from '../src/modules/engine/time.ts';
import { countFinal } from '../src/modules/finance/dismissal.ts';

let t: TestApp;
const LAST = '9999-12-31';
const workdays = { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'America/Los_Angeles' };
before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json(workdays)}) on conflict (key) do update set value = excluded.value`;
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  await turn(t);
});
after(() => t.close());

test('после 31.12.9999 дня нет: счёт обрывается, а не идёт по кругу', () => {
  assert.equal(nextDate('9999-12-30'), LAST);
  assert.equal(addDays('9999-12-30', 1), LAST);
  assert.equal(nextStep('9999-11-30', 'month'), '9999-12-30');
  for (const far of [() => nextDate(LAST), () => addDays(LAST, 1), () => nextStep(LAST, 'day'), () => nextStep('9999-12-01', 'month'), () => nextDate('0000-01-01', -1)]) assert.throws(far, RangeError);
  // Раньше этот вызов не заканчивался.
  assert.throws(() => goalFor({ measure: 'm', per: 'day' as never, plan: [{ key: '*', from: '2026-01-01', value: 5 }] }, '*', { from: '9999-12-30', to: LAST }), RangeError);
  assert.equal(tooFar(new RangeError('Invalid time value'))?.status, 400);
  assert.equal(tooFar(new RangeError('Maximum call stack size exceeded')), null, 'настоящая поломка за дату не выдаётся');
});

test('последний день 31.12.9999: расчёт при увольнении просит проверить дату, а не считает до конца времён', async () => {
  const user = await t.user({ roles: ['junior'], name: 'Анна' });
  await assert.rejects(t.sql.begin((tx) => countFinal(tx, { userId: user.id, lastDay: LAST })), /Анна: последний день больше чем через год, .*9999.*Проверьте дату/);
  const soon = nextDate(new Date().toISOString().slice(0, 10), 200);
  assert.equal((await t.sql.begin((tx) => countFinal(tx, { userId: user.id, lastDay: soon }))).total, 0, 'через полгода можно');
});

test('отчёты и график смен до конца 9999 года отвечают сразу', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, День: { type: 'date' } });
  for (const [Имя, День] of [['Навсегда', LAST], ['Почти', '9999-12-29']]) await b.add({ Имя, День });
  const config = { ...emptyReport('base', b.id), view: 'line', groups: [{ field: b.f.День, step: 'day' }], period: { field: b.f.День, kind: 'all' } };
  const r = await ok(t.admin.post('/data/reports/run', { config }));
  assert.deepEqual(r.rows.map((x: any) => x.key), ['9999-12-29', '9999-12-30', LAST]);
  const month = await ok(t.admin.post('/data/reports/run', { config: { ...config, period: { field: b.f.День, kind: 'custom', from: '9999-12-01', to: LAST } } }));
  assert.equal(month.rows.length, 31);
  assert.deepEqual((await ok(t.admin.get(`/shifts/mine?from=9999-12-01&to=${LAST}`))).shifts, []);
  const board = await t.admin.get(`/shifts?from=9999-12-01&to=${LAST}`);
  assert.equal(board.status, 400);
  assert.match(board.body.error.message, /такой даты нет/);
});

test('старт по датам: строка «навсегда» и сдвиг за край календаря не мешают остальным', async () => {
  const s: DateStart = { kind: 'date', baseId: 'b', field: 'f', shift: { n: 1, unit: 'month', dir: 'after' }, time: '10:00', filter: { match: 'all', items: [] } };
  assert.equal(dateMoment(s, LAST, workdays), null);
  assert.equal(dateMoment({ ...s, shift: { n: 1, unit: 'day', dir: 'after' } }, LAST, workdays), null);
  assert.ok(dateMoment({ ...s, shift: { n: 1, unit: 'day', dir: 'before' } }, LAST, workdays));
  const b = await makeBase(t, { Имя: { type: 'text' }, Конец: { type: 'date' } });
  for (const [Имя, Конец] of [['Навсегда', LAST], ['Срок', '2027-03-10']]) await b.add({ Имя, Конец });
  const steps: Step[] = [{ id: 'e', kind: 'end', label: 'Готово', outcome: 'ok' }];
  const make = (shift: DateStart['shift'], yearly = false) => publish(t, { start: { ...s, baseId: b.id, field: b.f.Конец, shift, yearly, filter: when(b.f.Имя, 'filled') }, title: `{{row.${b.f.Имя}}}`, steps });
  const [near, far, old] = [await make({ n: 0, unit: 'day', dir: 'after' }), await make({ n: 1000, unit: 'month', dir: 'before' }), await make({ n: 1000, unit: 'month', dir: 'after' }, true)];
  const from = new Date('2027-03-09T12:00:00-08:00');
  await t.sql`update date_checks set until = ${from}`;
  const log = mock.method(console, 'error', () => {});
  const now = new Date('2027-03-10T12:00:00-08:00');
  await dateTick(t.sql, now);
  assert.equal(log.mock.callCount(), 0, String(log.mock.calls[0]?.arguments[1]));
  log.mock.restore();
  assert.deepEqual((await t.sql`select process_id, title from requests where process_id = any(${[near, far, old]}::uuid[])`).map((r) => [r.process_id, r.title]), [[near, 'Срок']]);
  assert.equal((await t.sql`select 1 from date_checks where until = ${now}`).length, 3, 'каждый процесс проверен до конца');
});

test('срок из поля «31.12.9999»: задача без срока, а ожидание до этого дня просто ждёт', async () => {
  const steps: Step[] = [
    { ...(makeStep('task') as TaskStep), id: 'do', who: { kind: 'starter' }, action: 'делает', due: { ref: 'data.till' } },
    { ...(makeStep('wait') as WaitStep), id: 'wait', mode: 'date', until: 'data.till' },
  ];
  const p = await publish(t, { form: [{ id: 'till', name: 'Действует до', type: 'date' }], steps });
  const id = await start(t.admin, p, { data: { till: LAST } });
  await turn(t);
  const [task] = await t.sql`select id, due_at from tasks where request_id = ${id}`;
  assert.equal(task.due_at, null);
  await ok(t.admin.post(`/tasks/${task.id}/complete`, { data: {} }));
  await turn(t);
  const [r] = await t.sql`select status, error from requests where id = ${id}`;
  assert.deepEqual([r.status, r.error], ['active', null]);
});

test('календарь телефона: событие в последний день не портит остальные', () => {
  const event = { uid: 'a', about: '', url: 'http://x', changed: new Date('2026-12-30T00:00:00Z') };
  const text = toIcs('Дела', [{ ...event, title: 'Навсегда', at: LAST }, { ...event, uid: 'b', title: 'Завтра', at: '2026-12-31' }, { ...event, uid: 'c', title: 'Под конец', at: new Date('9999-12-31T23:50:00Z') }]);
  assert.match(text, /DTSTART;VALUE=DATE:99991231\r\nSUMMARY/);
  assert.match(text, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/);
  assert.match(text, /DTSTART:99991231T235000Z\r\nSUMMARY/);
  assert.doesNotMatch(text, /[:-]\+/);
});
