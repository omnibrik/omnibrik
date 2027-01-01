// Раскладка календаря: соседние записи стоят рядом, ночные делятся по дням, часы считаются по поясу компании, а бронь делит день выезда со следующей.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asksFrom, byDays, calendarModes, clockOf, crowdOut, freeSpans, fullTime, gridHours, guestOf, joined, shifted, sideBySide, snap, spansOf, startForm, stayBar, stayFrom, without, type Part, type Span } from '@crm/shared/agenda';
import type { FieldDef } from '@crm/shared/fields';
import { setHabits, USUAL_HABITS } from '@crm/shared/habits';
import { langFrom } from '@crm/shared/i18n';
import { formatInZone, newSlot, newStay } from '@crm/shared/slots';
import { instant } from '@crm/shared/zone';

const NY = 'America/New_York';
const at = (day: string, time: string, zone = NY) => instant(day, time, zone).getTime();
const MIN = 60_000;
const short = (list: Part[]) => list.map((p) => `${p.day.slice(8)} ${clockOf(p.from)}-${clockOf(p.to)}${p.before ? ' <' : ''}${p.after ? ' >' : ''}`);

test('Запись стоит в том дне и часе, какие сейчас в компании, а не там, где смотрят', () => {
  // Один и тот же миг: в Окленде уже завтра, в Нью-Йорке ещё сегодня.
  const start = at('2027-02-10', '20:00');
  assert.deepEqual(short(byDays(start, start + 90 * MIN, NY)), ['10 20:00-21:30']);
  assert.deepEqual(short(byDays(start, start + 90 * MIN, 'Pacific/Auckland')), ['11 14:00-15:30']);
  assert.deepEqual(short(byDays(start, start + 90 * MIN, 'Asia/Kolkata')), ['11 06:30-08:00']);
});

test('Через полночь запись видна в обоих днях, а ровно в полночь следующий день не занимает', () => {
  const late = at('2027-02-10', '23:00');
  assert.deepEqual(short(byDays(late, late + 120 * MIN, NY)), ['10 23:00-24:00 >', '11 00:00-01:00 <']);
  assert.deepEqual(short(byDays(late, late + 60 * MIN, NY)), ['10 23:00-24:00']);
  assert.deepEqual(short(byDays(late, late + 1440 * MIN, NY)), ['10 23:00-24:00 >', '11 00:00-23:00 <']);
});

test('В ночь перевода часов концы записи видны по настенным часам, и ничего не теряется', () => {
  // 14 марта 2027 в Нью-Йорке после 01:59 сразу 03:00.
  const spring = at('2027-03-14', '01:30');
  assert.deepEqual(short(byDays(spring, spring + 60 * MIN, NY)), ['14 01:30-03:30']);
  const night = at('2027-03-13', '23:00');
  assert.deepEqual(short(byDays(night, night + 240 * MIN, NY)), ['13 23:00-24:00 >', '14 00:00-04:00 <']);
  // Днём всё как обычно: после короткой ночи десять часов остаются десятью.
  assert.deepEqual(short(byDays(at('2027-03-14', '10:00'), at('2027-03-14', '11:00'), NY)), ['14 10:00-11:00']);
  // 7 ноября час с 01:00 повторяется. Запись кончилась на час позже, а на часах то же время: на сетке она всё равно не пропадает.
  const first = at('2027-11-07', '00:45') + 45 * MIN;
  const [part] = byDays(first, first + 60 * MIN, NY);
  assert.deepEqual([part.day, clockOf(part.from), clockOf(part.to)], ['2027-11-07', '01:30', '01:30']);
  const [a, b] = sideBySide([part, byDays(first + 60 * MIN, first + 90 * MIN, NY)[0]]);
  assert.deepEqual([a.lanes, b.lanes, a.lane === b.lane], [2, 2, false], 'обе стоят в 01:30, но не друг на друге');
});

test('Одновременные записи стоят рядом, а идущие друг за другом занимают всю ширину', () => {
  const lay = (...list: [number, number][]) => sideBySide(list.map(([from, to]) => ({ from, to }))).map((x) => `${x.from}:${x.lane}/${x.lanes}`);
  assert.deepEqual(lay([600, 660], [660, 720]), ['600:0/1', '660:0/1']);
  assert.deepEqual(lay([600, 660], [630, 700], [610, 620]), ['600:0/3', '610:1/3', '630:1/3'].map((x) => x.replace('/3', '/2')), 'освободившееся место занимает следующая');
  assert.deepEqual(lay([600, 720], [610, 650], [620, 640], [720, 750]), ['600:0/3', '610:1/3', '620:2/3', '720:0/1']);
  // Пять минут занимают на экране четверть часа, и следующая за ними встаёт рядом.
  assert.deepEqual(lay([600, 605], [605, 660]), ['600:0/2', '605:1/2']);
  // Никакие две из сотни случайных не накрывают друг друга.
  const many = sideBySide(Array.from({ length: 100 }, (_, i) => ({ from: (i * 37) % 900, to: ((i * 37) % 900) + 10 + ((i * 13) % 120) })));
  for (const x of many) for (const y of many) if (x !== y && x.lane === y.lane) assert.ok(x.to <= y.from || y.to <= x.from, `${JSON.stringify(x)} ${JSON.stringify(y)}`);
});

test('Сетка показывает часы приёма и всё, что записано вне их', () => {
  const open = spansOf({ '2027-02-10': [[600, 780], [840, 1200]] }, '2027-02-10');
  assert.deepEqual(gridHours(open, []), { from: 600, to: 1200 });
  assert.deepEqual(gridHours(open, [{ from: 510, to: 540 }, { from: 1430, to: 1440 }]), { from: 480, to: 1440 });
  assert.deepEqual(gridHours([], []), { from: 540, to: 1080 }, 'в выходной обычный день, а не пустота');
  assert.deepEqual(without({ from: 480, to: 1260 }, open), [{ from: 480, to: 600 }, { from: 780, to: 840 }, { from: 1200, to: 1260 }], 'обед и края закрыты');
  assert.deepEqual(without({ from: 0, to: 100 }, [{ from: 20, to: 60 }, { from: 40, to: 50 }, { from: 90, to: 300 }]), [{ from: 0, to: 20 }, { from: 60, to: 90 }]);
  assert.deepEqual([snap(614, 15), snap(-20, 15), snap(2000, 30), snap(605, 15, { from: 600, to: 1200 })], [600, 0, 1410, 600]);
});

test('Бронь: день выезда делится с новым заездом, а без этого последний день занят целиком', () => {
  const bar = (turn: boolean, from: string, until: string) => { const b = stayBar('2027-02-01', 14, turn, `2027-02-${from}`, `2027-02-${until}`); return b && [b.from, b.to, b.before, b.after]; };
  const [a, b] = [bar(true, '02', '05')!, bar(true, '05', '06')!];
  assert.deepEqual([a[1], b[0]], [9, 9], 'одна кончается там же, где начинается другая');
  assert.deepEqual(bar(false, '02', '05'), [2, 10, false, false]);
  assert.deepEqual(bar(false, '02', '02'), [2, 4, false, false]);
  assert.deepEqual(bar(true, '10', '20'), [19, 28, false, true]);
  assert.deepEqual(stayBar('2027-02-01', 14, true, '2027-01-20', '2027-02-01'), { from: 0, to: 1, before: true, after: false }, 'выезд в первый день виден');
  assert.equal(stayBar('2027-02-01', 14, false, '2027-01-20', '2027-01-31'), null);
  assert.equal(stayBar('2027-02-01', 14, true, '2027-02-15', '2027-02-16'), null);
  // Месяц с переводом часов: дней столько же, сдвига нет.
  assert.deepEqual(stayBar('2027-03-08', 14, true, '2027-03-13', '2027-03-15'), { from: 11, to: 15, before: false, after: false });
});

test('Форма процесса получает время, дни и к кому запись в свои поля', () => {
  const at: FieldDef = { id: 'vi_at', name: 'Время', type: 'datetime', slot: { ...newSlot(), by: 'vi_who' } };
  const form: FieldDef[] = [{ id: 'a', name: 'Когда позвонить', type: 'datetime' }, { id: 'b', name: 'Время', type: 'datetime', slot: { ...newSlot(), same: 'base.vi_at', by: 'c' } }, { id: 'c', name: 'К кому', type: 'user' }];
  assert.deepEqual(startForm(form, 'base', at, { vi_at: '2027-02-10T15:00:00.000Z', vi_who: 'u1' }), { b: '2027-02-10T15:00:00.000Z', c: 'u1' });
  assert.deepEqual(startForm(form, 'base', at, { vi_at: '2027-02-10T15:00:00.000Z' }), { b: '2027-02-10T15:00:00.000Z' });
  assert.deepEqual([startForm(form, 'other', at, { vi_at: 'x' }), asksFrom(form.slice(0, 1), 'base', 'vi_at')], [{}, undefined], 'чужое время в форму не попадает');
  const later: FieldDef[] = form.map((f) => (f.id === 'b' ? { ...f, showWhen: { match: 'all', items: [{ id: '1', field: 'said', op: 'eq', value: 'later' }, { id: '2', field: 'a', op: 'empty' }] } } : f));
  assert.deepEqual(startForm(later, 'base', at, { vi_at: '2027-02-10T15:00:00.000Z' }), { said: 'later', b: '2027-02-10T15:00:00.000Z' }, 'ответ, при котором время видно, уже выбран');
  const from: FieldDef = { id: 'from', name: 'Заезд', type: 'date', stay: { ...newStay('until'), by: 'flat' } };
  const ask: FieldDef[] = [{ id: 'x', name: 'Заезд', type: 'date', stay: { ...newStay('y'), same: 'base.from', by: 'z' } }];
  assert.deepEqual(startForm(ask, 'base', from, { from: '2027-02-10', until: '2027-02-12', flat: ['r1'] }), { x: '2027-02-10', z: ['r1'], y: '2027-02-12' });
});

test('Свободное время помнит перерыв: после занятого и перед следующей записью', () => {
  const day: Span[] = [{ from: 540, to: 1200 }];
  // Записи 12:00-13:00 и 15:00-16:00, перерыв 30: сервер держит их до 13:30 и до 16:30.
  const held = [{ from: 720, to: 810 }, { from: 900, to: 990 }];
  assert.deepEqual(freeSpans(day, held, 30), [{ from: 540, to: 690 }, { from: 810, to: 870 }, { from: 990, to: 1200 }]);
  assert.deepEqual(freeSpans(day, [{ from: 720, to: 780 }], 0), [{ from: 540, to: 720 }, { from: 780, to: 1200 }], 'без перерыва вплотную');
  assert.deepEqual(freeSpans(day, [{ from: 500, to: 560 }, { from: 570, to: 700 }], 30), [{ from: 700, to: 1200 }], 'промежуток короче перерыва свободным не бывает');
});

test('Перенос: вбок время прежнее, даже если рука дрогнула, а запись стоит не на сетке', () => {
  assert.deepEqual([shifted(720, 719, 15), shifted(720, 720.9, 15), shifted(610, 610, 15), shifted(640, 639.2, 30)], [720, 720, 610, 640]);
  assert.deepEqual([shifted(720, 712, 15), shifted(720, 713, 15), shifted(610, 626, 15)], [705, 720, 625], 'сдвиг встаёт к ближайшему шагу');
  assert.deepEqual([shifted(10, -50, 15), shifted(1400, 1600, 15), shifted(1435, 1434, 15)], [0, 1425, 1435], 'за край дня запись не уходит, а поздняя не сдвигается сама');
});

test('Рядом не помещаются все: первые видны, остальные за числом, по которому открывают день', () => {
  const five = sideBySide([[810, 900], [810, 900], [810, 870], [810, 850], [820, 860], [1020, 1080]].map(([from, to]) => ({ from, to })));
  const { shown, hidden } = crowdOut(five, 2, 2);
  assert.deepEqual(shown.map((x) => `${x.from}:${x.lane}/${x.lanes}${x.more ? '+' : ''}`), ['810:0/2+', '810:1/2+', '1020:0/1']);
  assert.deepEqual(hidden, [{ from: 810, to: 870, n: 3 }]);
  assert.deepEqual(crowdOut(five, 5, 4), { shown: five, hidden: [] });
  // Утром и вечером толпа своя, а длинная запись тянется через весь день.
  const long = sideBySide([[600, 1200], [600, 660], [600, 660], [1100, 1160], [1100, 1160]].map(([from, to]) => ({ from, to })));
  assert.deepEqual(crowdOut(long, 2, 1).hidden.map((x) => [x.from, x.n]), [[600, 2], [1100, 2]]);
});

test('Людей на смене столько же, сколько записей: больше не примет никто', () => {
  assert.deepEqual(joined([{ from: 5, to: 9 }, { from: 1, to: 3 }, { from: 3, to: 4 }, { from: 8, to: 12 }]), [{ from: 1, to: 4 }, { from: 5, to: 12 }]);
  const duty = [{ from: 540, to: 1080 }, { from: 720, to: 1200 }];
  assert.deepEqual(fullTime([{ from: 600, to: 660 }, { from: 800, to: 860 }, { from: 840, to: 900 }, { from: 1100, to: 1160 }], duty), [{ from: 600, to: 660 }, { from: 840, to: 860 }, { from: 1100, to: 1160 }]);
  assert.deepEqual(fullTime([{ from: 100, to: 200 }], duty), [], 'когда не работает никто, это нерабочее время, а не занятое');
});

test('Нажатие на полклетки: слева от заезда свободна прошлая ночь', () => {
  // Бронь с третьего дня: половины 7 и 8 заняты, левая половина третьего дня (6) пустая.
  const taken = [{ from: 7, to: 9 }];
  assert.deepEqual([stayFrom(6, true, taken), stayFrom(4, true, taken), stayFrom(5, true, taken), stayFrom(9, true, taken)], [2, 2, 2, 4]);
  assert.deepEqual([stayFrom(6, false, taken), stayFrom(0, true, [{ from: 1, to: 3 }])], [3, -1], 'последний день занят: клетка не делится; первый день шахматки: заезд накануне');
});

test('На полосе видно гостя, а не место, которое стоит слева', () => {
  assert.deepEqual([guestOf('Номер 12, Ким', 'Номер 12'), guestOf('Ким', 'Номер 12'), guestOf('Номер 120, Ким', 'Номер 12'), guestOf('Номер 12, ', 'Номер 12'), guestOf('Ким', undefined)], ['Ким', 'Ким', 'Номер 120, Ким', 'Номер 12, ', 'Ким']);
});

test('Где часов двенадцать, ноль впереди не пишут, а где двадцать четыре, пишут', () => {
  const look = () => formatInZone(new Date(at('2027-02-10', '08:30')).toISOString(), NY).replace(/\s/g, ' ');
  try {
    langFrom(() => 'en');
    setHabits({ ...USUAL_HABITS, dates: 'us' });
    assert.equal(look(), '8:30 AM');
    setHabits(USUAL_HABITS);
    assert.equal(look(), '08:30');
  } finally {
    setHabits(USUAL_HABITS);
    langFrom(() => 'ru');
  }
  assert.equal(look(), '08:30');
});

test('Виды, которые полю не подходят, не предлагаются', () => {
  assert.deepEqual([calendarModes('datetime', false), calendarModes('date', true), calendarModes('date', false)], [['month', 'week', 'day'], ['month', 'plan'], ['month']]);
});
