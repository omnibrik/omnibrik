// Первый день недели, вид дат на английском и бумага: решает компания, и новый ответ сразу действует везде.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChoiceId } from '@crm/shared/choices';
import { parseDate } from '@crm/shared/fields';
import { habits, weekOrder } from '@crm/shared/habits';
import { under } from '@crm/shared/i18n';
import { MAIL_PRESETS } from '@crm/shared/mail';
import { excelDate } from '@crm/shared/money';
import { emptyPaper, pageSize } from '@crm/shared/papers';
import { emptyReport, rangeOf, startOf, type ReportResult } from '@crm/shared/report';
import { makePdf } from '../src/core/pdf.ts';
import { parseMoment } from '../src/modules/bases/convert.ts';
import { dayText } from '../src/modules/finance/common.ts';
import { testApp, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
const choose = async (id: ChoiceId, value: string) => ok(await t.admin.put(`/choices/${id}`, { value }));
before(async () => {
  t = await testApp();
});
after(async () => {
  for (const [id, value] of [['weekStart', 'monday'], ['dateLook', 'gb'], ['paperSize', 'A4']] as const) await choose(id, value);
  await t.close();
});

test('неделя начинается с дня, который выбрала компания: периоды, отчёты, порядок дней', async () => {
  const base = ok(await t.admin.post('/bases', { name: 'Дела' })).id as string;
  await t.sql`update fields set required = false where base_id = ${base}`;
  await t.sql`insert into fields (id, base_id, name, type, config, position) values ('w_day', ${base}, 'День', 'date', '{}', 1), ('w_at', ${base}, 'Время', 'datetime', '{}', 2)`;
  await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json({ timezone: 'UTC' })}) on conflict (key) do update set value = excluded.value`;
  // Пятница, суббота, воскресенье, понедельник.
  for (const day of ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28']) ok(await t.admin.post(`/bases/${base}/rows`, { data: { w_day: day, w_at: `${day}T12:00:00.000Z` } }));
  const weeks = async (field: string) => {
    const config = { ...emptyReport('base', base), view: 'table' as const, period: { field: null, kind: 'all' as const }, groups: [{ field, step: 'week' as const }], measures: [{ id: 'n', name: 'Сколько', fn: 'count' as const, field: null }] };
    const r = ok(await t.admin.post('/data/reports/run', { config })) as ReportResult;
    return r.rows.map((x) => [x.key, x.cells[0][0].v]);
  };
  const expected = {
    monday: { week: { from: '2026-12-28', to: '2027-01-03' }, order: [1, 2, 3, 4, 5, 6, 7], rows: [['2026-12-21', 3], ['2026-12-28', 1]] },
    sunday: { week: { from: '2026-12-27', to: '2027-01-02' }, order: [7, 1, 2, 3, 4, 5, 6], rows: [['2026-12-20', 2], ['2026-12-27', 2]] },
    saturday: { week: { from: '2026-12-26', to: '2027-01-01' }, order: [6, 7, 1, 2, 3, 4, 5], rows: [['2026-12-19', 1], ['2026-12-26', 3]] },
  };
  for (const [first, x] of Object.entries(expected)) {
    await choose('weekStart', first);
    assert.deepEqual(rangeOf({ kind: 'week' }, '2026-12-30'), x.week, first);
    assert.equal(startOf(x.week.from, 'week'), x.week.from, `${first}: первый день сам себе начало`);
    assert.deepEqual(weekOrder(), x.order);
    assert.deepEqual([await weeks('w_day'), await weeks('w_at')], [x.rows, x.rows], `${first}: группы отчёта`);
    assert.equal((await t.admin.get('/brand')).body.habits.week, first, 'сайт узнаёт об ответе');
  }
});

test('даты на английском пишутся и читаются по-местному, по-русски всегда одинаково', async () => {
  const seen = () => under('en', () => [dayText('2026-12-31'), excelDate(), parseDate('05/12/2026'), parseDate('12/31/2026'), parseDate('31.12.2026'), parseDate('2026-12-31')]);
  await choose('dateLook', 'gb');
  assert.deepEqual(seen(), ['31/12/2026', 'dd/mm/yyyy', '2026-12-05', null, '2026-12-31', '2026-12-31']);
  await choose('dateLook', 'us');
  assert.deepEqual(seen(), ['12/31/2026', 'mm/dd/yyyy', '2026-05-12', '2026-12-31', '2026-12-31', '2026-12-31']);
  assert.equal(parseMoment('12/31/2026 14:30', 'UTC'), '2026-12-31T14:30:00.000Z');
  await choose('dateLook', 'iso');
  assert.deepEqual(seen(), ['2026-12-31', 'yyyy-mm-dd', '2026-12-05', null, '2026-12-31', '2026-12-31']);
  for (const look of ['gb', 'us', 'iso']) {
    await choose('dateLook', look);
    assert.deepEqual([dayText('2026-12-31'), excelDate()], ['31.12.2026', 'dd.mm.yyyy']);
  }
});

test('расчётный листок и новый шаблон выходят на бумаге компании', async () => {
  const sheet = async () => /\/MediaBox \[([^\]]+)\]/.exec((await makePdf({ content: 'Проверка' })).toString('latin1'))![1].split(' ').slice(2).map((x) => Math.round(Number(x)));
  assert.deepEqual([await sheet(), pageSize(emptyPaper().page)], [[595, 842], [210, 297]]);
  await choose('paperSize', 'Letter');
  assert.deepEqual([await sheet(), pageSize(emptyPaper().page)], [[612, 792], [215.9, 279.4]]);
});

test('проба документа ничего не меняет, откат возвращает, остальные процессы узнают', async () => {
  await choose('weekStart', 'monday');
  const doc = { version: 1, parts: { choices: { weekStart: 'sunday' } } };
  const plan = ok(await t.admin.post('/config/plan', { doc }));
  assert.deepEqual([plan.problems, habits().week], [[], 'monday']);
  const told: string[] = [];
  const line = await t.sql.listen('crm', (x) => void told.push(JSON.parse(x).topic));
  ok(await t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
  assert.equal(habits().week, 'sunday');
  for (let i = 0; i < 1500 && !told.includes('lang'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(told.includes('lang'), 'другой процесс сервера перечитает ответ');
  await line.unlisten();
  const undo = ok(await t.admin.get('/config/history')).items[0].id;
  ok(await t.admin.post('/config/apply', { undo, stamp: ok(await t.admin.post('/config/plan', { undo })).stamp }));
  assert.equal(habits().week, 'monday');
});

test('заготовки почты: шифрование всегда, предел в час не больше суточного предела почты', () => {
  assert.equal(new Set(MAIL_PRESETS.map((p) => p.id)).size, MAIL_PRESETS.length);
  for (const p of MAIL_PRESETS) {
    assert.ok(p.smtp.tls !== 'none' && p.imap.tls === 'ssl' && p.imap.port === 993, p.id);
    assert.equal(p.smtp.port, p.smtp.tls === 'ssl' ? 465 : 587, p.id);
    assert.ok(p.hourly * 24 <= 1000 && p.help.startsWith('https://') && p.checker, p.id);
  }
});
