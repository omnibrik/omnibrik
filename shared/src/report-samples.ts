// Готовые отчёты: с них начинают в конструкторе, из них же собраны начальное наполнение и шаблоны. Это обычные отчёты, их меняют как угодно.
import type { Condition, Filter } from './fields.ts';
import { mark } from './i18n.ts';
import { emptyReport, type Measure, type Period, type ReportConfig, type ReportGroup } from './report.ts';
import type { Block } from './section.ts';

export interface ReportSample {
  id: string;
  name: string;
  about: string;
  config: ReportConfig;
}
type Say = (text: string) => string;

export const is = (field: string, op: Condition['op'], value?: Condition['value']): Condition => ({ id: `${field}-${op}`, field, op, ...(value === undefined ? {} : { value }) });
export const only = (...items: Condition[]): Filter => ({ match: 'all', items });
export const period = (kind: Period['kind'], field: string | null = null): Period => ({ field, kind });
export const by = (field: string, step?: ReportGroup['step']): ReportGroup => (step ? { field, step } : { field });
export const count = (id: string, name: string, filter?: Filter, good?: 'down'): Measure => ({ id, name, fn: 'count', field: null, ...(filter ? { filter } : {}), ...(good ? { good } : {}) });
export const calc = (id: string, name: string, fn: 'sum' | 'avg' | 'min' | 'max', field: string, filter?: Filter, good?: 'down'): Measure => ({ id, name, fn, field, ...(filter ? { filter } : {}), ...(good ? { good } : {}) });
export const report = (source: string, of: string | null, more: Partial<ReportConfig>): ReportConfig => ({ ...emptyReport(source, of), ...more });

const closed = only(is('status', 'eq', 'done'));
const ready = only(is('status', 'in', ['done', 'rejected']));
const late = only(is('late', 'eq', true));

/** Отчёты, которым не нужны ни базы, ни процессы компании: работают в любой системе. */
export function commonSamples(t: Say = (x) => x): ReportSample[] {
  const list: ReportSample[] = [
    {
      id: 'people', name: mark('Работа сотрудников'), about: mark('Сколько задач сделал каждый, сколько просрочил и сколько времени уходит на одну'),
      config: report('tasks', null, {
        view: 'rating', compare: 'prev', groups: [by('doer')],
        measures: [count('done', mark('Сделано'), ready), count('late', mark('Просрочено'), late, 'down'), calc('hours', mark('Среднее время'), 'avg', 'hours', undefined, 'down')],
      }),
    },
    {
      id: 'teams', name: mark('Команды за неделю'), about: mark('Сколько заявок закрыла каждая команда и как изменилось к прошлой неделе'),
      config: report('requests', null, { view: 'rating', compare: 'prev', period: period('week', 'finished'), groups: [by('team')], measures: [count('closed', mark('Закрыто'), closed), count('late', mark('С просрочкой'), late, 'down')] }),
    },
    {
      id: 'plan', name: mark('План и факт'), about: mark('Сколько закрыла каждая команда, сколько осталось до цели. Цель и меру можно поменять, команды заменить людьми'),
      config: report('requests', null, {
        view: 'rating', compare: 'prev', period: period('month', 'finished'), groups: [by('team')], measures: [count('closed', mark('Закрыто'), closed)],
        goal: { measure: 'closed', per: 'month', plan: [{ key: '*', from: '2020-01-01', value: 30 }] },
      }),
    },
    {
      id: 'processes', name: mark('Процессы'), about: mark('Сколько заявок у каждого процесса, сколько они длятся и где просрочки'),
      config: report('requests', null, {
        groups: [by('process')], limit: 50,
        measures: [count('all', mark('Заявок')), count('closed', mark('Закрыто'), closed), calc('hours', mark('Среднее время'), 'avg', 'hours', undefined, 'down'), count('late', mark('С просрочкой'), late, 'down')],
      }),
    },
    {
      id: 'steps', name: mark('Самые медленные шаги'), about: mark('На каких шагах заявки стоят дольше всего'),
      config: report('tasks', null, { groups: [by('step')], limit: 15, filter: ready, measures: [calc('hours', mark('Среднее время'), 'avg', 'hours', undefined, 'down'), calc('max', mark('Самое долгое'), 'max', 'hours', undefined, 'down'), count('all', mark('Сделано'))] }),
    },
    {
      id: 'issued', name: mark('Выдача строк'), about: mark('Сколько строк выдано, обработано и возвращено по командам и людям'),
      config: report('issued', null, { groups: [by('team'), by('user')], limit: 50, measures: [count('all', mark('Выдано')), count('done', mark('Обработано'), only(is('status', 'eq', 'done'))), count('back', mark('Возвращено'), only(is('status', 'eq', 'returned')), 'down'), count('now', mark('В работе'), only(is('status', 'eq', 'active')))] }),
    },
    {
      id: 'money', name: mark('Движение денег'), about: mark('Доходы, расходы и разница по месяцам'),
      config: report('operations', null, {
        view: 'bars', period: period('year'), groups: [by('date', 'month')],
        measures: [calc('in', mark('Доходы'), 'sum', 'amount', only(is('type', 'eq', 'income'))), calc('out', mark('Расходы'), 'sum', 'amount', only(is('type', 'eq', 'expense')), 'down'), calc('flow', mark('Разница'), 'sum', 'flow')],
      }),
    },
    {
      id: 'expenses', name: mark('На что уходят деньги'), about: mark('Расходы месяца по статьям'),
      config: report('operations', null, { view: 'shares', groups: [by('category')], filter: only(is('type', 'eq', 'expense')), measures: [calc('sum', mark('Расходы'), 'sum', 'amount', undefined, 'down')] }),
    },
    {
      id: 'compare', name: mark('Этот месяц и прошлый'), about: mark('Новые заявки по дням рядом с прошлым месяцем'),
      config: report('requests', null, { view: 'line', compare: 'prev', groups: [by('created', 'day')], measures: [count('new', mark('Новые заявки'))] }),
    },
    {
      id: 'pivot', name: mark('Команды и процессы'), about: mark('Сводная таблица: какая команда чем занята'),
      config: report('requests', null, { view: 'pivot', groups: [by('team'), by('process')], limit: 50, measures: [count('all', mark('Заявок'))] }),
    },
  ];
  return list.map((s) => ({ ...s, name: t(s.name), about: t(s.about), config: { ...s.config, measures: s.config.measures.map((m) => ({ ...m, name: t(m.name) })) } }));
}

/** Воронка одного процесса: этапы конструктор расставит сам, у каждого процесса они свои. */
export const funnelSample = (processId: string, t: Say = (x) => x): ReportSample => ({
  id: 'funnel', name: t(mark('Воронка')), about: t(mark('Сколько заявок дошло до каждого шага и где они теряются')), config: report('requests', processId, { view: 'funnel' }),
});

const own = (id: string, width: Block['width'], title: string, config: ReportConfig): Block => ({ id, kind: 'report', width, title, reportId: null, config });
/** Готовый раздел «Команды»: работает в любой системе, где есть команды и процессы. */
export function teamsBlocks(t: Say = (x) => x): Block[] {
  const teams = commonSamples(t).find((s) => s.id === 'teams')!.config;
  return [
    own('week', 'half', t(mark('Закрыто за неделю')), teams), own('month', 'half', t(mark('Закрыто за месяц')), { ...teams, period: period('month', 'finished') }),
    own('best', 'half', t(mark('Лучшие люди месяца')), report('tasks', null, { view: 'rating', compare: 'prev', period: period('month', 'done'), groups: [by('doer')], limit: 10, filter: ready, measures: [count('done', t(mark('Сделано'))), count('late', t(mark('С опозданием')), late, 'down')] })),
    own('late', 'half', t(mark('Просрочено сейчас')), report('tasks', null, { view: 'bars', period: period('all'), groups: [by('team')], filter: only(is('status', 'eq', 'open'), is('late', 'eq', true)), measures: [count('late', t(mark('Просрочено')), undefined, 'down')] })),
  ];
}
/** Обзор: свои задачи и общее состояние процессов. */
export function overviewBlocks(t: Say = (x) => x): Block[] {
  const list = commonSamples(t);
  const of = (id: string) => list.find((s) => s.id === id)!;
  return [{ id: 'tasks', kind: 'tasks', width: 'half', title: '' }, own('new', 'half', t(mark('Новые заявки')), of('compare').config), own('all', 'full', of('processes').name, of('processes').config)];
}
