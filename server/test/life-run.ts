// Ход жизни: часы идут вперёд, в каждый миг работает пачка людей, что-то меняется и ломается, а потом всё сверяется.
import { setTimeout as sleep } from 'node:timers/promises';
import { choose } from './life-acts.ts';
import { CHANGES, lost } from './life-changes.ts';
import { check, quiet, seen } from './life-checks.ts';
import { until, type Mood, type Person, type Reply } from './life-kit.ts';
import type { World } from './life-world.ts';

const DAY = 86_400_000;
const local = (at: number, zone: string) => new Date(at).toLocaleString('sv-SE', { timeZone: zone });

export interface Plan {
  /** Дни ГГГГ-ММ-ДД, которые проживают. Между ними часы прыгают. */
  days: string[];
  /** Часы внутри рабочего дня по Гринвичу. В выходной берётся первый. */
  hours: number[];
  /** Сколько дел в одном мгновении и сколько людей работает сразу. */
  acts: number;
  lanes: number;
  /** Через сколько мгновений сверять всё. */
  every: number;
  /** Как часто в одно мгновение случается перемена и сбой. */
  changes: number;
  faults: number;
  /** Вместе с пробной копией: ей нужна память ещё на один сервер. */
  heavy?: boolean;
  say?: (text: string) => void;
  /** Остановиться на первом расхождении: нужно, чтобы искать причину. */
  strict?: boolean;
  /** Больше этого времени не жить, мс. */
  limit?: number;
}
const MOODS: Mood[] = ['slow', 'error', 'junk', 'cut', 'hang'];

export async function live(w: World, plan: Plan): Promise<{ moments: number; faults: Record<string, number>; changes: Record<string, number> }> {
  const { L, rnd } = w;
  const began = performance.now();
  const moments = plan.days.flatMap((d) => ([0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()) ? plan.hours.slice(0, 1) : plan.hours).map((h) => Date.parse(`${d}T00:00:00Z`) + h * 3_600_000)).filter((x) => x > L.now());
  const later: { at: number; run: () => Promise<unknown> }[] = [];
  const faults: Record<string, number> = {};
  const changes: Record<string, number> = {};
  const all = CHANGES.filter((c) => plan.heavy || !c.heavy);
  let order = [...all];
  let reborn: Promise<void> | null = null;
  let done = 0;
  let told = 0;

  /** Упавший сервер поднимают заново, пока другой работает. */
  // Связь могли оборвать прямо на запуске. Тогда сервер выходит с ошибкой, и его поднимают снова, как это делает Docker.
  const raise = () => void (reborn ??= (async () => {
    for (let misses = 0; L.alive().length < 2 && misses < 4; ) await L.up().catch((e) => { if (++misses === 4) w.say(`сервер не поднялся с четырёх раз: ${(e as Error).message.slice(0, 600)}`); });
  })().finally(() => (reborn = null)));
  async function fault(): Promise<void> {
    const kind = rnd.one(['kill', 'cut', 'cut', 'part', 'mood', 'mood', 'both', 'flood'] as const);
    if ((kind === 'kill' || kind === 'both') && (reborn || L.alive().length < 2)) return;
    faults[kind] = (faults[kind] ?? 0) + 1;
    plan.say?.(`  сбой: ${kind}`);
    if (kind === 'cut') return void (await L.cut());
    if (kind === 'part') return void (await L.cut(0.4));
    if (kind === 'mood') return L.outside.be(rnd.one(MOODS));
    // Полторы тысячи событий впереди очереди: настоящие ждут за ними, но не теряются и не выполняются дважды.
    if (kind === 'flood') return void (await L.sql`insert into outbox (kind, payload, run_at) select 'push', '{"userIds": "all", "topic": "life"}'::jsonb, now() - interval '1 hour' from generate_series(1, 1500)`);
    const list = L.alive();
    await L.kill(rnd.one(list));
    if (kind === 'both') await L.kill(L.alive()[0]);
    raise();
  }

  for (const at of moments) {
    if (plan.limit && performance.now() - began > plan.limit) break;
    w.step++;
    done++;
    const from = L.now();
    if (at > from) {
      // Ночное расписание обязано сработать в каждую ночь, через которую часы прошли не прыжком.
      const [a, b] = [local(from, w.zone()), local(at, w.zone())];
      if (at - from < 1.5 * DAY) for (let d = Date.parse(`${a.slice(0, 10)}T00:00:00Z`) + DAY; new Date(d).toISOString().slice(0, 10) <= b.slice(0, 10); d += DAY) {
        const day = new Date(d).toISOString().slice(0, 10);
        if ((day < b.slice(0, 10) || b.slice(11, 13) >= '04') && !w.shifted.has(day)) w.nights.add(day);
      }
      // Корзина хранит удалённое месяц. Перед долгим прыжком всё возвращают, иначе система сотрёт это по своему же правилу.
      if (at - from > 5 * DAY) for (const x of later.splice(0)) await x.run().catch(() => {});
      if (at - from >= 0.8 * DAY) w.jumped.add(b.slice(0, 10));
      await L.move(at);
    }
    w.moments.push(local(at, w.zone()).slice(0, 16));
    if (rnd.odds(0.4)) L.outside.be('fine');
    const busy = new Set<Person>();
    let left = plan.acts;
    const lane = async () => {
      while (left-- > 0) {
        const x = choose(w, busy);
        if (!x) return;
        if (x.who !== w.admin) busy.add(x.who);
        await x.act.run(w, x.who).catch((e) => w.say(`дело «${x.act.name}» упало в самой проверке: ${(e as Error).stack?.slice(0, 500)}`));
        busy.delete(x.who);
      }
    };
    const jobs: Promise<unknown>[] = Array.from({ length: plan.lanes }, lane);
    if (rnd.odds(plan.changes)) {
      if (!order.length) order = [...all];
      const [c] = order.splice(rnd.int(order.length), 1);
      changes[c.name] = (changes[c.name] ?? 0) + 1;
      plan.say?.(`  перемена: ${c.name}`);
      jobs.push((async () => {
        const back = await c.run(w);
        if (typeof back === 'function') later.push({ at: w.step + 2 + rnd.int(12), run: back as () => Promise<unknown> });
      })().catch((e) => w.say(`перемена «${c.name}» упала в самой проверке: ${(e as Error).stack?.slice(0, 500)}`)));
    }
    for (const x of later.filter((y) => y.at <= w.step)) {
      later.splice(later.indexOf(x), 1);
      jobs.push(x.run().then((r) => { if ((r as Reply | undefined)?.status !== undefined && lost(r as Reply)) later.push({ at: w.step + 1, run: x.run }); }, (e) => w.say(`возврат упал в самой проверке: ${(e as Error).message}`)));
    }
    if (rnd.odds(plan.faults)) jobs.push(sleep(rnd.int(300)).then(fault));
    await Promise.all(jobs);
    // Момент длится секунду, а утро в жизни часы: расписание, которое уже пора начать, успевает начаться до следующего прыжка.
    if (!L.alive().length) await reborn;
    // Даты из строк проверяются раз в полминуты. Не подождать их здесь, и на занятом компьютере часы перепрыгнут через неделю, за которую поздравляют опоздавших.
    await until('даты проверены', 15, async () => !(await L.sql`select 1 from date_checks c join processes p on p.id = c.process_id where p.archived_at is null and c.until < now() - interval '3 minutes' limit 1`.catch(() => [1])).length).catch(() => {});
    await until('расписания начались', 15, async () => !(await L.sql`select 1 from timers t join processes p on p.id = t.process_id where t.kind = 'schedule' and t.done_at is null and t.fire_at <= now() limit 1`.catch(() => [1])).length).catch(() => {});
    await seen(w);
    if (w.step % plan.every === 0 || at === moments.at(-1)) {
      await reborn;
      await until('связь вернулась', 20, () => L.calm());
      await quiet(w);
      await check(w);
      for (const m of await L.memory()) (w.heap.get(m.n) ?? w.heap.set(m.n, []).get(m.n)!).push(m.heap);
    }
    for (; told < w.problems.length; told++) plan.say?.(` ! ${w.problems[told].slice(0, 900)}`);
    plan.say?.(`${local(at, w.zone()).slice(0, 16)} шаг ${w.step}, дел ${w.acts}, дважды ${w.twice}, находок ${w.problems.length}, ${Math.round((performance.now() - began) / 1000)} с`);
    if (plan.strict && w.problems.length) break;
  }
  // Всё возвращают на место и сверяют последний раз.
  for (const x of later) await x.run().catch(() => {});
  L.outside.be('fine');
  await reborn;
  await until('связь вернулась', 20, () => L.calm());
  await quiet(w);
  await check(w);
  return { moments: done, faults, changes };
}
