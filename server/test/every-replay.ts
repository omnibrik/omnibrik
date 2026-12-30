// Длинный прогон странных данных: после любой проверки портит её же настоящие запросы, пока её компания, люди и заявки ещё живы.
//   CRM_FUZZ=60 [CRM_SEED=42] node --test server/test/talk.test.ts
// Подключает helpers.ts, когда переменная задана.
import { done } from './every-read.ts';
import { HANDS_OFF, openPages, rangeOf, twist, worldOf } from './every-kit.ts';
import type { TestApp } from './helpers.ts';

export async function replay(t: TestApp): Promise<void> {
  const seed = Number(process.env.CRM_SEED) || Math.floor(Math.random() * 1e9);
  const { forgetLimits } = await import('../src/modules/engine/public.ts');
  const w = await worldOf(t, seed);
  const range = await rangeOf(w);
  // Проверка могла оставить поломку нарочно: спрашиваем только с того, что сделано отсюда.
  await t.sql`update outbox set error = null where error is not null`;
  const pages = await openPages(t, () => true);
  try {
    const shots = [...done].filter(([route]) => !HANDS_OFF.some((x) => x.test(route))).map(([, list]) => list);
    const end = performance.now() + Number(process.env.CRM_FUZZ) * 1000;
    for (let n = 0; shots.length && performance.now() < end; n++) {
      if (n % 200 === 0) {
        await t.sql`delete from hits`;
        await t.sql`update sessions set proved_at = now()`;
        forgetLimits();
        await range.writes();
      }
      const s = w.r.of(w.r.of(shots));
      if (s.method !== 'GET' && w.r.is(0.05)) await range.twice(s);
      else {
        const { shot, how } = twist(w, s);
        await range.shoot(shot, how);
      }
    }
    await range.settle();
    const left = await openPages(t, (r) => pages.includes(r));
    for (const r of pages.filter((x) => !left.includes(x))) range.fault(`${r}: раньше открывалась, а после странных данных нет`, '');
    await range.writes();
    for (const list of shots) if (list[0].method === 'GET') await range.shoot(w.r.of(list), 'чтение после всего');
  } finally {
    range.stop();
  }
  console.log(`Странные данные: адресов ${done.size}, запросов ${range.shots()}, зерно ${seed}`);
  const found = range.report();
  if (found) throw new Error(found);
}
