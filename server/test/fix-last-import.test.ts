// Загрузка из файла: тип новой колонки берётся по большинству значений, а непохожие значения видны до переноса.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { parseValue } from '@crm/shared/fields';
import { makeBase, ok, testApp, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase>>;
before(async () => {
  t = await testApp();
  base = await makeBase(t, { Имя: { type: 'text' } });
});
after(() => t?.close());

interface Up { id: string; columns: { index: number; name: string; type: string; fieldId: string | null; samples: string[] }[] }
const upload = async (columns: Record<string, string[]>): Promise<Up> => {
  const names = Object.keys(columns);
  const size = Math.max(...names.map((n) => columns[n].length));
  const rows = [names, ...Array.from({ length: size }, (_, i) => names.map((n) => columns[n][i] ?? ''))];
  const mark = 'crm-test-part';
  const text = rows.map((r) => r.map((x) => `"${x.replaceAll('"', '""')}"`).join(',')).join('\r\n');
  const r = await t.app.inject({
    method: 'POST', url: `/api/bases/${base.id}/import`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${mark}` },
    payload: `--${mark}\r\ncontent-disposition: form-data; name="file"; filename="файл.csv"\r\ncontent-type: text/csv\r\n\r\n${text}\r\n--${mark}--\r\n`,
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.json() as Up;
};
const types = async (columns: Record<string, string[]>): Promise<Record<string, string>> => Object.fromEntries((await upload(columns)).columns.map((c) => [c.name, c.type]));

test('одно слово среди чисел, дат и ссылок не делает колонку текстом, половина делает', async () => {
  assert.deepEqual(await types({
    Сумма: ['100', '2 500,50', 'договор 00123456789012345678', '300'], День: ['25.12.2026', 'скоро', '2026-12-26', '27.12.2026'], Встреча: ['25.12.2026', '26.12.2026 14:30', '27.12.2026 10:00', 'потом'],
    Сайт: ['https://a.example', 'www.b.example', 'нет', 'https://c.example'], Согласие: ['да', 'нет', 'уточнить', 'Да'], Пополам: ['1', 'два', '3', 'четыре'], Слова: ['Анна', 'Борис', '5', 'Вера'],
  }), { Сумма: 'number', День: 'date', Встреча: 'datetime', Сайт: 'url', Согласие: 'bool', Пополам: 'text', Слова: 'text' });
});

test('слово из таблицы не становится ссылкой, а адрес без https:// становится', () => {
  const url = (text: string) => { const r = parseValue({ id: 'u', name: 'Сайт', type: 'url' }, text); return r.ok ? r.value : null; };
  assert.deepEqual(['нет', 'скоро будет', 'b.example/страница', 'www.b.example', 'http://localhost:3000/x', 'https://intranet'].map(url), [null, null, 'https://b.example/страница', 'https://www.b.example', 'http://localhost:3000/x', 'https://intranet']);
});

test('начало файла не решает за всю колонку', async () => {
  const words = Array.from({ length: 220 }, (_, i) => `слово ${i}`);
  assert.deepEqual(await types({ Код: [...words, ...Array.from({ length: 900 }, (_, i) => String(i + 1))] }), { Код: 'number' });
});

test('телефон и почта узнаются по содержимому', async () => {
  assert.deepEqual(await types({
    Связь: ['+49 151 2345678', '+1 (202) 555-0123', 'нет', '0044 20 7946 0958'], Местный: ['0151 234-56-78', '(030) 1234567', '030 7654321', ''], Адрес: ['anna@example.com', 'boris@example.com', 'не дал', 'Vera@Example.com'],
    Телефон: ['2025550123', '2025550124', '2025550125', ''],
  }), { Связь: 'phone', Местный: 'phone', Адрес: 'email', Телефон: 'phone' });
  // Похожее на номер, но не номер: цена, день, код товара, счёт, адрес машины в сети.
  assert.deepEqual(await types({
    Цена: ['1 234 567', '2 500 000', '3 100 000'], День: ['2026-12-25', '2026-12-26', '2026-12-27'], Код: ['00123', '00456', '789'], Карта: ['1234567890123456', '1234567890123457', '1234567890123458'],
    Сеть: ['192.168.100.10', '192.168.100.11', '192.168.100.12'], Номер: ['2025550123', '2025550124', '2025550125'], Договор: ['2024-0001', '2024-0002', '2024-0003'],
  }), { Цена: 'number', День: 'date', Код: 'text', Карта: 'text', Сеть: 'text', Номер: 'number', Договор: 'text' });
});

test('номер без плюса узнаётся по стране, которую выбрала компания', async () => {
  const columns = { Связь: ['12025550123', '2025550124', '202 555 01 25'], Код: ['1234567', '7654321', '1112223'] };
  assert.deepEqual(await types(columns), { Связь: 'text', Код: 'number' });
  await ok(t.admin.put('/choices/phoneCountry', { value: 'US' }));
  try {
    assert.deepEqual(await types(columns), { Связь: 'phone', Код: 'number' });
  } finally {
    await ok(t.admin.put('/choices/phoneCountry', { value: null }));
  }
});

test('непохожие значения показаны списком до переноса, а тип человек выбирает сам', async () => {
  const up = await upload({ Кто: ['Анна', 'Борис', 'Вера', 'Глеб'], Сумма: ['100', '200', 'договорная', '300'] });
  const plan = (type: string) => ({ columns: [{ index: 0, fieldId: base.f.Имя }, { index: 1, create: { name: 'Сумма', type } }], mode: 'create', dedupe: null, tz: 'UTC' });
  const seen = await ok(t.admin.post(`/imports/${up.id}/check`, plan(up.columns[1].type)));
  assert.deepEqual([seen.create, seen.errorCount, seen.errors], [3, 1, [{ line: 4, column: 'Сумма', message: 'Нужно число', value: 'договорная' }]]);
  const text = await ok(t.admin.post(`/imports/${up.id}/check`, plan('text')));
  assert.deepEqual([text.create, text.errorCount], [4, 0], 'выбрали текст: переносится всё');
  await ok(t.admin.post(`/imports/${up.id}/run`, plan('number')));
  let done: any;
  for (let i = 0; i < 200 && (done = await ok(t.admin.get(`/imports/${up.id}`))).status !== 'done'; i++) await new Promise((next) => setTimeout(next, 50));
  // В отчёте, который остаётся в базе, самих значений файла нет: в нём бывают чужие телефоны.
  assert.deepEqual([done.report.created, done.report.errors], [3, [{ line: 4, column: 'Сумма', message: 'Нужно число' }]]);
});
