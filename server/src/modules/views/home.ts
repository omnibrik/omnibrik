// Главная: что делать сегодня и показатели, на которые у человека есть права.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Condition } from '@crm/shared/fields';
import { live, tr } from '@crm/shared/i18n';
import { emptyReport, type Home, type Measure, type ReportConfig } from '@crm/shared/report';
import { can, isAdmin, reachOf } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { me, type SessionUser } from '../../core/access.ts';
import { missing } from '../../core/errors.ts';
import { listTasks } from '../engine/read.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { drill } from './reports.ts';
import { drillReport, mayRun, reading, runReport } from './run.ts';

const is = (field: string, op: Condition['op'], value?: Condition['value']): Condition => ({ id: field, field, op, value });
const count = (name: string): Measure => ({ id: 'n', name, fn: 'count', field: null });
/** Показатель это обычный отчёт: права, сравнение с прошлым и список записей работают так же. */
interface Metric {
  id: string;
  name: string;
  link: string | null;
  show: (u: SessionUser) => boolean;
  config: () => ReportConfig;
}
const watches = (u: SessionUser) => isAdmin(u.access) || u.access.roles.some((r) => [...Object.values(r.kinds), ...Object.values(r.processes)].some((g) => g.watch === 'all' || (g.watch === 'team' && reachOf(u.access).length > 0)));
const number = (source: string, period: ReportConfig['period'], measure: Measure, items: Condition[], compare = true): ReportConfig =>
  ({ ...emptyReport(source), view: 'number', period, measures: [measure], filter: { match: 'all', items }, compare: compare ? 'prev' : 'none' });
const METRICS: Metric[] = live<Metric[]>([
  { id: 'mine_done', name: 'Моих задач сделано за неделю', link: '/tasks', show: (u) => !isAdmin(u.access), config: () => number('tasks', { field: 'done', kind: 'week' }, count(tr('Сделано')), [is('doer', 'eq', { ref: 'me' }), is('status', 'in', ['done', 'rejected'])]) },
  { id: 'closed', name: 'Заявок закрыто за неделю', link: null, show: watches, config: () => number('requests', { field: 'finished', kind: 'week' }, count(tr('Закрыто')), [is('status', 'eq', 'done')]) },
  { id: 'open', name: 'Заявок в работе', link: null, show: watches, config: () => number('requests', { field: null, kind: 'all' }, count(tr('В работе')), [is('status', 'in', ['active', 'error'])], false) },
  { id: 'late', name: 'Просрочено задач', link: null, show: watches, config: () => number('tasks', { field: null, kind: 'all' }, { ...count(tr('Просрочено')), good: 'down' }, [is('status', 'eq', 'open'), is('late', 'eq', true)], false) },
  { id: 'flow', name: 'Доходы минус расходы за месяц', link: '/finance', show: (u) => can(u.access, 'finance_view'), config: () => number('operations', { field: null, kind: 'month' }, { id: 's', name: tr('Итого'), fn: 'sum', field: 'flow' }, []) },
  { id: 'earned', name: 'Мне начислено за месяц', link: '/finance/mine', show: () => true, config: () => number('accruals', { field: null, kind: 'month' }, { id: 's', name: tr('Начислено'), fn: 'sum', field: 'amount' }, [is('user', 'eq', { ref: 'me' })]) },
]);

export default async function home(app: FastifyInstance) {
  const { sql } = app;
  app.get('/home', async (req): Promise<Home> => {
    const u = me(req);
    const { timezone } = await loadWorkdays(sql);
    const [cards, today] = [await listTasks(sql, u), zoned(new Date(), timezone).date];
    const mine = cards.filter((c) => c.kind === 'task' && c.assigneeId === u.id);
    const isToday = (at: string | null) => !!at && zoned(new Date(at), timezone).date === today;
    const numbers = await reading(sql, async (tx) => {
      const out: Home['numbers'] = [];
      for (const m of METRICS) {
        const config = m.config();
        if (!m.show(u) || !(await mayRun(tx, u, config))) continue;
        const result = await runReport(tx, u, config);
        // Начисления показываем тому, у кого они бывают.
        if (m.id !== 'earned' || result.count || result.prevTotal?.[0]?.length) out.push({ id: m.id, name: tr(m.name), result, link: m.link });
      }
      return out;
    });
    return {
      tasks: { late: mine.filter((c) => c.late).length, today: mine.filter((c) => !c.late && isToday(c.dueAt)).length, later: mine.filter((c) => !c.late && !isToday(c.dueAt)).length, free: cards.filter((c) => c.kind === 'task' && !c.assigneeId).length, approvals: cards.filter((c) => c.kind === 'approval').length },
      numbers,
    };
  });
  app.post('/data/home/:metric/rows', async (req) => {
    const u = me(req);
    const { metric } = read(z.object({ metric: z.string().max(40) }), req.params);
    const m = METRICS.find((x) => x.id === metric);
    if (!m?.show(u)) throw missing();
    return reading(sql, (tx) => drillReport(tx, u, m.config(), read(drill, req.body)));
  });
}
