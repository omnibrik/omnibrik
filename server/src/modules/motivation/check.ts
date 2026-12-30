// «Проверить на прошлом месяце»: тот же расчёт, что и при начислении, только ничего не записывается.
import { mainCurrency } from '@crm/shared/money';
import type { CheckReply, CommissionDef } from '@crm/shared/motivation';
import { companiesOf } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import type { Db } from '../../db.ts';
import { instant } from '../engine/time.ts';
import { addMonths, firstDay } from '../finance/common.ts';
import { Counter, fit, limitCurrencyOf, loadClosed } from './count.ts';
import { loadGrades } from './rules.ts';

const PORTION = 200;
interface Tally {
  gradeId: string | null;
  requests: number;
  amounts: Map<string, number>;
  main: number | null;
  used: number;
  cut: boolean;
}
const add = (m: Map<string, number>, key: string, n: number) => m.set(key, (m.get(key) ?? 0) + n);
const sums = (m: Map<string, number>) => [...m].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => a.currency.localeCompare(b.currency));

export async function checkMonth(db: Db, u: SessionUser, def: CommissionDef, month: string): Promise<CheckReply> {
  const c = await Counter.open(db);
  c.early = true;
  const [from, to] = [month, addMonths(month, 1)].map((m) => instant(firstDay(m), '00:00', c.workdays.timezone));
  const ids = (await db<{ id: string }[]>`select r.id from requests r join processes p on p.id = r.process_id where r.status = 'done' and r.finished_at >= ${from} and r.finished_at < ${to}
    and (r.process_id = any(${def.processes}::uuid[]) or p.kind_id = any(${def.kinds}::uuid[])) order by r.finished_at, r.id`).map((r) => r.id);
  const only = companiesOf(u.access, ['motivation']);
  const main = mainCurrency();
  const limitIn = limitCurrencyOf(def);
  const people = new Map<string, Tally>();
  const totals = new Map<string, number>();
  const problems = new Map<string, number>();
  let matched = 0;
  // Порциями: за месяц бывают тысячи заявок, а задачи к ним читаются одним запросом на порцию.
  for (let i = 0; i < ids.length; i += PORTION) {
    const list = await loadClosed(db, db`r.id = any(${ids.slice(i, i + PORTION)}::uuid[])`, PORTION);
    await c.prefetch(list);
    for (const r of list) {
      if (only && !only.includes(await c.companyOf(r))) continue;
      const shares = await c.count(def, r);
      if (!shares) continue;
      matched++;
      for (const x of shares) {
        let problem = x.problem;
        let amount = x.amount;
        let t = people.get(x.userId);
        if (!t) people.set(x.userId, (t = { gradeId: null, requests: 0, amounts: new Map(), main: 0, used: 0, cut: false }));
        t.gradeId = x.gradeId;
        if (!problem && amount > 0 && limitIn) {
          const inLimit = await c.inCurrency(r, amount, x.currency!, limitIn);
          if (inLimit === null) problem = `${x.currency} → ${limitIn}`;
          else {
            const fits = fit(def, limitIn, t.used, amount, inLimit);
            if (fits.amount < amount) t.cut = true;
            amount = fits.amount;
            t.used += fits.spent;
          }
        }
        if (problem) {
          add(problems, problem, 1);
          continue;
        }
        t.requests++;
        if (!amount) continue;
        add(t.amounts, x.currency!, amount);
        add(totals, x.currency!, amount);
        const inMain = await c.inCurrency(r, amount, x.currency!, main);
        t.main = t.main === null || inMain === null ? null : t.main + inMain;
      }
    }
  }
  const names = new Map((await db<{ id: string; name: string }[]>`select id, name from users where id = any(${[...people.keys()]}::uuid[])`).map((x) => [x.id, x.name]));
  const { grades } = await loadGrades(db);
  const rows = [...people].map(([id, t]) => ({ user: { id, name: names.get(id) ?? '' }, grade: grades.find((g) => g.id === t.gradeId)?.name ?? null, requests: t.requests, amounts: sums(t.amounts), main: t.main, cut: t.cut }));
  rows.sort((a, b) => (b.main ?? 0) - (a.main ?? 0) || a.user.name.localeCompare(b.user.name));
  return {
    month, main, requests: ids.length, matched, people: rows, totals: sums(totals), total: rows.some((r) => r.main === null) ? null : rows.reduce((s, r) => s + r.main!, 0),
    problems: [...problems].map(([text, count]) => ({ text, count })),
  };
}
