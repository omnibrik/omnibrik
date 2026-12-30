// Полгода жизни компании: сорок человек работают сразу и не по порядку, посреди работы всё меняется и ломается, а потом сверяется.
// Обычный прогон проживает шестнадцать особых дней: перевод часов, концы месяцев, Новый год, 29 февраля.
// Длинный: LIFE_DAYS=183 проживает день за днём. LIFE_SEED меняет порядок событий, LIFE_LIMIT минут не жить дольше, LIFE_LOG=1 рассказывает, что происходит.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { pace, prowl } from './life-checks.ts';
import { openLife, type Stand } from './life-kit.ts';
import { live } from './life-run.ts';
import { blind } from './life-spoil.ts';
import { build, type World } from './life-world.ts';

const DAYS = Number(process.env.LIFE_DAYS ?? 0);
const SEED = Number(process.env.LIFE_SEED ?? 1);
const LIMIT = Number(process.env.LIFE_LIMIT ?? (DAYS ? 60 : 1.5)) * 60_000;
const START = '2027-10-28';
const SPECIAL = ['2027-10-29', '2027-10-30', '2027-10-31', '2027-11-01', '2027-11-05', '2027-11-30', '2027-12-01', '2027-12-06', '2027-12-31', '2028-01-01', '2028-01-05', '2028-02-28', '2028-02-29', '2028-03-01', '2028-03-26', '2028-03-27'];
const days = DAYS ? Array.from({ length: DAYS }, (_, i) => new Date(Date.parse(START) + (i + 1) * 86_400_000).toISOString().slice(0, 10)) : SPECIAL;

let L: Stand;
let w: World;
before(async () => {
  L = await openLife({ start: new Date(`${START}T06:00:00Z`) });
  // Оба процесса поднимаются на пустой базе сразу: схему и наполнение ставит один из них.
  await Promise.all([L.up({ CRM_SEED: 'full' }), L.up({ CRM_SEED: 'full' })]);
  w = await build(L, SEED);
}, { timeout: 240_000 });
after(async () => L?.close(), { timeout: 60_000 });

test('после каждого отрезка жизни всё сходится', { timeout: LIMIT + 300_000 }, async (t) => {
  w.doubles = 0.1;
  const r = await live(w, { days, hours: DAYS ? [7, 11, 16] : [7, 15], acts: DAYS ? 60 : 30, lanes: 8, every: DAYS ? 6 : 7, changes: 0.6, faults: 0.12, heavy: !!DAYS, limit: LIMIT, say: process.env.LIFE_LOG ? console.log : undefined });
  pace(w);
  t.diagnostic(`зерно ${SEED}: мгновений ${r.moments}, дел ${w.acts}, дважды ${w.twice}, сбои ${JSON.stringify(r.faults)}, перемены ${JSON.stringify(r.changes)}`);
  assert.deepEqual(w.problems, [], `зерно ${SEED}`);
  assert.ok(w.acts > 100, `прожито всего ${w.acts} дел`);
});

test('по подсмотренным ссылкам чужое не открывается, и ни один адрес не ломается', { timeout: 240_000 }, async (t) => {
  const who = (['junior', 'sales', 'tester', 'hr'] as const).slice(0, DAYS ? 4 : 2).flatMap((r) => w.with(r)[0] ?? []);
  const was = w.problems.length;
  const asked = await prowl(w, who, DAYS ? 3 : 1);
  t.diagnostic(`адресов открыто: ${asked}`);
  assert.deepEqual(w.problems.slice(was), []);
});

test('сама сверка замечает поломку', { timeout: 120_000 }, async () => {
  assert.deepEqual(await blind(w), []);
});
