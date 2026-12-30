// Случайные процессы: пробный запуск и настоящая заявка с теми же ответами проходят один путь и дают одни числа.
// Больше процессов: COUNT=60 SEED=7. SHOW=1 печатает последний процесс и причины, по которым процесс не опубликовался.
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

test('пробный запуск проходит тот же путь и получает те же числа, что настоящая заявка', async () => {
  const count = Number(process.env.COUNT ?? 12);
  const { ran, wrong } = await compareRuns(t, { count, seed: Number(process.env.SEED ?? 1) });
  assert.ok(ran >= count / 2, `опубликовано ${ran} из ${count}`);
  assert.deepEqual(wrong.map((x) => x.slice(0, 900)), []);
});
