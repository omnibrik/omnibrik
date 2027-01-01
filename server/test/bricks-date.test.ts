import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { DateStart } from '@crm/shared/process';
import { edit, makeBase, ok, publish, testApp, when, type TestApp } from './bricks-kit.ts';
import { drain } from '../src/core/events.ts';
import { dateMoment, dateTick } from '../src/modules/engine/dates.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: [], timezone: 'Asia/Karachi' })}) on conflict (key) do update set value = excluded.value`;
});
after(() => t.close());

/** Момент по часам компании. */
const at = (text: string) => new Date(`${text.replace(' ', 'T')}:00+05:00`);
const titles = async (p: string) => (await t.sql<{ title: string }[]>`select title from requests where process_id = ${p} order by created_at`).map((r) => r.title);
/** Дни проверки идут подряд, как на сервере, который не выключали. */
const watch = async (p: string, from: string, moments: string[]) => {
  await t.sql`insert into date_checks (process_id, until) values (${p}, ${at(from)}) on conflict (process_id) do update set until = excluded.until`;
  for (const m of moments) await dateTick(t.sql, at(m));
};
const before3 = (baseId: string, field: string, o: Partial<DateStart> = {}): DateStart => ({ kind: 'date', baseId, field, shift: { n: 3, unit: 'day', dir: 'before' }, time: '10:00', filter: { match: 'all', items: [] }, ...o });
const steps = [{ id: 'e', kind: 'end' as const, label: 'Готово', outcome: 'ok' as const }];

test('за 3 дня до даты: один раз, перенесли дважды: сработает только по новой, три проверки разом не дают повтора', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Конец: { type: 'date' }, Живой: { type: 'bool' } });
  const p = await publish(t, { start: before3(b.id, b.f.Конец, { filter: when(b.f.Живой, 'eq', true) }), title: `{{row.${b.f.Имя}}} {{row.${b.f.Конец}}}`, steps });
  const [moved, still] = [await b.add({ Имя: 'Перенос', Конец: '2027-03-10', Живой: true }), await b.add({ Имя: 'Срок', Конец: '2027-03-10', Живой: true })];
  await b.add({ Имя: 'Закрыт', Конец: '2027-03-10', Живой: false });
  const move = (Конец: string) => ok(edit(t, moved, { [b.f.Конец]: Конец }));

  await watch(p, '2027-03-07 09:00', ['2027-03-07 09:59']);
  assert.deepEqual(await titles(p), []);
  // До срабатывания дату перенесли дважды: ни старая, ни промежуточная уже не нужны.
  await move('2027-03-12');
  await move('2027-03-15');
  await Promise.all([1, 2, 3].map(() => dateTick(t.sql, at('2027-03-07 10:00'))));
  assert.deepEqual(await titles(p), ['Срок 10.03.2027']);
  await watch(p, '2027-03-07 10:00', ['2027-03-07 10:01', '2027-03-08 10:00', '2027-03-09 10:05', '2027-03-11 10:05']);
  assert.deepEqual(await titles(p), ['Срок 10.03.2027'], 'повторная проверка тех же минут ничего не добавила');
  await watch(p, '2027-03-11 10:05', ['2027-03-12 10:00']);
  assert.deepEqual(await titles(p), ['Срок 10.03.2027', 'Перенос 15.03.2027']);
  // Дату перенесли уже после срабатывания: по новой процесс начнётся ещё раз.
  await ok(edit(t, still, { [b.f.Конец]: '2027-04-10' }));
  await watch(p, '2027-04-06 10:00', ['2027-04-07 10:00', '2027-04-07 10:01']);
  assert.deepEqual((await titles(p)).slice(2), ['Срок 10.04.2027']);
  const [r] = await t.sql`select l.text from request_log l join requests r on r.id = l.request_id where r.process_id = ${p} and l.kind = 'start' order by l.id limit 1`;
  assert.equal(r.text, 'Заявка создана по дате 10.03.2027 из строки № 2');
});

test('сервер стоял: пропущенное за неделю догоняется, а новый процесс прошлое не поднимает', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, День: { type: 'date' } });
  for (const [Имя, День] of [['Давно', '2027-05-01'], ['Вчера', '2027-05-19'], ['Сегодня', '2027-05-20']]) await b.add({ Имя, День });
  const p = await publish(t, { start: before3(b.id, b.f.День, { shift: { n: 0, unit: 'day', dir: 'after' } }), title: `{{row.${b.f.Имя}}}`, steps });
  const [mark] = await t.sql<{ until: Date }[]>`select until from date_checks where process_id = ${p}`;
  assert.ok(Math.abs(Date.now() - mark.until.getTime()) < 60_000, 'отсчёт начинается с публикации');
  await watch(p, '2027-05-01 09:00', ['2027-05-20 12:00']);
  assert.deepEqual((await titles(p)).sort(), ['Вчера', 'Сегодня']);
  await ok(t.admin.post(`/processes/${p}/archive`));
  await drain(t.sql);
  assert.equal((await t.sql`select 1 from date_checks where process_id = ${p}`).length, 0);
  await dateTick(t.sql, at('2027-05-21 12:00'));
  assert.equal((await titles(p)).length, 2);
});

test('за рабочий день до даты: о выходных и понедельнике вспоминают в пятницу', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, День: { type: 'date' } });
  for (const [Имя, День] of [['Пятница', '2027-08-06'], ['Суббота', '2027-08-07'], ['Воскресенье', '2027-08-08'], ['Понедельник', '2027-08-09'], ['Вторник', '2027-08-10']]) await b.add({ Имя, День });
  const p = await publish(t, { start: before3(b.id, b.f.День, { shift: { n: 1, unit: 'workday', dir: 'before' } }), title: `{{row.${b.f.Имя}}}`, steps });
  await watch(p, '2027-08-06 09:50', ['2027-08-06 10:00']);
  assert.deepEqual((await titles(p)).sort(), ['Воскресенье', 'Понедельник', 'Суббота']);
  await watch(p, '2027-08-09 09:50', ['2027-08-09 10:00']);
  assert.deepEqual((await titles(p)).slice(3), ['Вторник']);
});

test('каждый год, 29 февраля, минуты до встречи и конец месяца', async () => {
  const w = { days: [1], from: '09:00', to: '18:00', holidays: [], timezone: 'Asia/Karachi' };
  const s = (o: Partial<DateStart>) => before3('b', 'f', o);
  const show = (d: Date | null) => d?.toLocaleString('sv-SE', { timeZone: w.timezone }).slice(0, 16);
  assert.equal(show(dateMoment(s({ yearly: true, shift: { n: 0, unit: 'day', dir: 'after' } }), '2000-02-29', w, 2027)), '2027-02-28 10:00');
  assert.equal(show(dateMoment(s({ shift: { n: 1, unit: 'month', dir: 'after' } }), '2027-01-31', w)), '2027-02-28 10:00');
  assert.equal(show(dateMoment(s({ shift: { n: 45, unit: 'min', dir: 'before' }, time: null }), '2027-01-31T06:00:00.000Z', w)), '2027-01-31 10:15');
  assert.equal(show(dateMoment(s({ shift: { n: 1, unit: 'week', dir: 'after' }, time: null }), '2027-01-31T19:30:00.000Z', w)), '2027-02-08 00:30', 'день считается по часам компании, а не по Гринвичу');
  // Рабочими днями: о понедельнике и воскресенье говорят в пятницу, а праздник пропускают. 1 января 2027 года это пятница.
  const five = { ...w, days: [1, 2, 3, 4, 5], holidays: ['2027-01-01'] };
  const work = (value: string, dir: 'before' | 'after', n = 1) => show(dateMoment(s({ shift: { n, unit: 'workday', dir } }), value, five))?.slice(0, 10);
  assert.deepEqual([work('2027-01-11', 'before'), work('2027-01-10', 'before'), work('2027-01-12', 'before'), work('2027-01-04', 'before'), work('2027-01-08', 'after'), work('2027-01-11', 'before', 2)], ['2027-01-08', '2027-01-08', '2027-01-11', '2026-12-31', '2027-01-11', '2027-01-07']);

  const b = await makeBase(t, { Имя: { type: 'text' }, Рождение: { type: 'date' }, Встреча: { type: 'datetime' } });
  for (const [Имя, Рождение] of [['Февраль', '1996-02-29'], ['Март', '1990-03-01'], ['Не родился', '2027-02-28']]) await b.add({ Имя, Рождение });
  await b.add({ Имя: 'Созвон', Встреча: '2027-02-28T05:30:00.000Z' });
  const birthday = await publish(t, { start: before3(b.id, b.f.Рождение, { yearly: true, shift: { n: 0, unit: 'day', dir: 'after' }, filter: when('@no', 'gt', 0) }), title: `{{row.${b.f.Имя}}}`, steps });
  await watch(birthday, '2026-02-28 09:00', ['2026-02-28 10:00']);
  assert.deepEqual(await titles(birthday), ['Февраль'], 'будущие даты в прошлом не празднуют');
  await watch(birthday, '2027-02-28 09:00', ['2027-02-28 10:00', '2027-02-28 10:01', '2027-03-01 10:00']);
  assert.deepEqual(await titles(birthday), ['Февраль', 'Февраль', 'Не родился', 'Март']);

  const soon = await publish(t, { start: before3(b.id, b.f.Встреча, { shift: { n: 15, unit: 'min', dir: 'before' }, time: null }), title: `{{row.${b.f.Имя}}}`, steps });
  await watch(soon, '2027-02-28 10:00', ['2027-02-28 10:14']);
  assert.deepEqual(await titles(soon), []);
  await dateTick(t.sql, at('2027-02-28 10:15'));
  assert.deepEqual(await titles(soon), ['Созвон']);
});

test('опоздавшие строки: раньше даты начинаются сразу, пока она впереди, позже даты только тронутые, и всегда один раз', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Срок: { type: 'date' }, Встреча: { type: 'datetime' } });
  const title = `{{row.${b.f.Имя}}}`;
  const two = { shift: { n: 2, unit: 'week', dir: 'before' } } as const;
  // Таблицу заполнили раньше, чем включили процесс.
  for (const [Имя, Срок] of [['Прошло', '2027-03-09'], ['Сегодня', '2027-03-10'], ['Скоро', '2027-03-15'], ['Потом', '2027-06-01']]) await b.add({ Имя, Срок });
  const plain = await publish(t, { start: before3(b.id, b.f.Срок, two), title, steps });
  const quick = await publish(t, { start: before3(b.id, b.f.Срок, { ...two, missed: true }), title, steps });
  for (const p of [plain, quick]) await watch(p, '2027-03-10 12:00', ['2027-03-10 12:01', '2027-03-10 12:02']);
  assert.deepEqual(await titles(plain), [], 'без отметки всё как прежде');
  assert.deepEqual((await titles(quick)).sort(), ['Сегодня', 'Скоро']);
  const late = await b.add({ Имя: 'Внесли поздно', Срок: '2027-03-20' });
  await dateTick(t.sql, at('2027-03-10 12:03'));
  await dateTick(t.sql, at('2027-03-11 12:03'));
  assert.deepEqual((await titles(quick)).slice(2), ['Внесли поздно']);
  // Продлили на близкий день: начинается снова. Далёкий ждёт своего часа.
  await ok(edit(t, late, { [b.f.Срок]: '2027-03-18' }));
  await dateTick(t.sql, at('2027-03-11 12:04'));
  await ok(edit(t, late, { [b.f.Срок]: '2027-05-01' }));
  await dateTick(t.sql, at('2027-03-11 12:05'));
  assert.equal((await titles(quick)).length, 4);

  // Позже даты: публикация не поднимает старые долги, а тронутая после неё строка начинается сразу.
  const debt = await makeBase(t, { Имя: { type: 'text' }, Срок: { type: 'date' } });
  await debt.add({ Имя: 'Старый долг', Срок: '2020-01-01' });
  const seen = await debt.add({ Имя: 'Тронули', Срок: '2021-01-01' });
  await t.sql`update rows set updated_at = '2020-01-01' where base_id = ${debt.id}`;
  const after = await publish(t, { start: before3(debt.id, debt.f.Срок, { shift: { n: 1, unit: 'day', dir: 'after' }, missed: true }), title: `{{row.${debt.f.Имя}}}`, steps });
  await dateTick(t.sql, new Date());
  assert.deepEqual(await titles(after), []);
  await ok(edit(t, seen, { [debt.f.Имя]: 'Тронули снова' }));
  await dateTick(t.sql, new Date());
  await dateTick(t.sql, new Date());
  assert.deepEqual(await titles(after), ['Тронули снова']);

  // Время в самом поле и ежегодная дата.
  await b.add({ Имя: 'Через час', Встреча: at('2027-04-01 13:00').toISOString() });
  await b.add({ Имя: 'Час назад', Встреча: at('2027-04-01 11:00').toISOString() });
  const visit = await publish(t, { start: before3(b.id, b.f.Встреча, { shift: { n: 1, unit: 'day', dir: 'before' }, time: null, missed: true }), title, steps });
  await watch(visit, '2027-04-01 12:00', ['2027-04-01 12:01']);
  assert.deepEqual(await titles(visit), ['Через час']);
  const born = await makeBase(t, { Имя: { type: 'text' }, Рождение: { type: 'date' } });
  for (const [Имя, Рождение] of [['Был', '1990-12-20'], ['Скоро', '1991-01-05'], ['Нескоро', '1992-06-01']]) await born.add({ Имя, Рождение });
  const birthday = await publish(t, { start: before3(born.id, born.f.Рождение, { ...two, yearly: true, missed: true }), title: `{{row.${born.f.Имя}}}`, steps });
  await watch(birthday, '2027-12-31 12:00', ['2027-12-31 12:01', '2028-01-01 12:00']);
  assert.deepEqual(await titles(birthday), ['Скоро']);
  // Каждый год «позже даты»: прошлогоднюю не поднимает.
  const wish = await publish(t, { start: before3(born.id, born.f.Рождение, { shift: { n: 3, unit: 'day', dir: 'after' }, yearly: true, missed: true }), title: `{{row.${born.f.Имя}}}`, steps });
  await watch(wish, '2027-08-01 12:00', ['2027-08-01 12:01']);
  assert.deepEqual(await titles(wish), []);
});
