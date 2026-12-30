// Случайные процессы с отказами, исполнителями прошлых шагов и выбранной строкой: пробный запуск и настоящая заявка идут одинаково.
// Больше процессов: COUNT=60 SEED=7. SHOW=1 печатает последний процесс.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type TestApp } from './bricks-kit.ts';
import { compareRuns, rates } from './fuzz-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
  await rates(t);
});
after(() => t?.close());

test('отказы, исполнители и строка базы: пробный запуск не расходится с настоящей заявкой', async () => {
  const count = Number(process.env.COUNT ?? 30);
  const { ran, refused, wrong } = await compareRuns(t, { count, seed: Number(process.env.SEED ?? 5), people: true });
  assert.ok(ran >= count / 2, `опубликовано ${ran} из ${count}`);
  assert.ok(refused > 0, 'хотя бы одна заявка закончилась отказом');
  assert.deepEqual(wrong.map((x) => x.slice(0, 900)), []);
});
