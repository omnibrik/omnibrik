// Мотивация: уровни, правила комиссий, условия повышения. Типы, фразы и расчёты, общие для сервера и интерфейса.
import { isDyn, isEmpty, isGroup, kindOf, needsValue, OPS, type Condition, type FieldDef, type Filter, type Json } from './fields.ts';
import { minds, type Refusal } from './flow.ts';
import { locale, mark, quoted, tr } from './i18n.ts';
import { currencyLabel, formatMoney, withCurrency } from './money.ts';
import type { ProcessDef } from './process.ts';
import { allSteps, startBaseId } from './tree.ts';

// ——— Правило комиссии ———

export type Who = 'doers' | 'starter' | 'step' | 'lead';
export const WHO: Record<Who, string> = {
  doers: mark('Всем исполнителям поровну'), starter: mark('Тому, кто запустил'), step: mark('Исполнителю выбранного шага'), lead: mark('Руководителю команды заявки'),
};
export type How = 'percent' | 'fixed' | 'formula';
export const HOW: Record<How, string> = { percent: mark('Процент от суммы'), fixed: mark('Постоянная сумма'), formula: mark('Формула') };

export interface CommissionDef {
  /** За что: заявки этих процессов и всех процессов этих видов. */
  processes: string[];
  kinds: string[];
  /** Дополнительные условия, поля записаны ссылками заявки: data.x, row.x, req.x. */
  filter: Filter;
  who: Who;
  /** Для step: id шагов. Если их несколько, получает тот, кто сделал последний. */
  steps: string[];
  how: How;
  /** Для percent: денежные поля заявки. Берётся первое заполненное: у разных процессов поля разные. */
  of: string[];
  /** Для formula: выражение, где {rate} это ставка уровня. */
  expr: string;
  /** Процент, сумма в основных единицах или значение {rate}. */
  rate: number;
  /** Линейка, от уровня в которой зависит ставка. null: ставка одна для всех. */
  lineId: string | null;
  /** Ставки уровней, у остальных действует rate. */
  rates: Record<string, number>;
  /** null: для percent валюта самого поля, иначе основная. */
  currency: string | null;
  /** Не больше за месяц на человека, в основных единицах. */
  limit: number | null;
  limitCurrency: string | null;
  /** Срок действия правила по дню закрытия заявки, обе даты входят. */
  from: string | null;
  to: string | null;
}
export const RATE_REF = 'rate';
export const emptyCommission = (): CommissionDef => ({
  processes: [], kinds: [], filter: { match: 'all', items: [] }, who: 'doers', steps: [], how: 'percent', of: [], expr: '', rate: 0, lineId: null, rates: {}, currency: null, limit: null, limitCurrency: null, from: null, to: null,
});
/** Ставку ещё не вписали. Такое правило можно только подготовить: платить ему нечем. */
export const rateless = (def: Pick<CommissionDef, 'how' | 'rate' | 'rates'>): boolean => def.how !== 'formula' && [def.rate, ...Object.values(def.rates)].every((r) => r === 0);
export const rateOf = (def: Pick<CommissionDef, 'rate' | 'rates'>, gradeId: string | null | undefined): number => (gradeId ? def.rates[gradeId] : undefined) ?? def.rate;

/** Названия того, на что правило ссылается. */
export interface MotivationNames {
  process: (id: string) => string;
  kind: (id: string) => string;
  field: (ref: string) => string;
  step: (id: string) => string;
  grade: (id: string) => string;
  /** Описание поля: по нему значение условия пишется словами. */
  about?: (ref: string) => FieldDef | undefined;
}
export const plainNumber = (n: number): string => n.toLocaleString(locale(), { maximumFractionDigits: 8 });
export const majorText = (n: number, code: string | null | undefined): string => withCurrency(plainNumber(n), currencyLabel(code));
/** «1,5%», «500 $» или само число для формулы. */
export const rateText = (how: How, rate: number, currency: string | null | undefined): string => (how === 'percent' ? `${plainNumber(rate)}%` : how === 'fixed' ? majorText(rate, currency) : plainNumber(rate));
const names = (list: string[]) => list.map(quoted).join(', ');

function valueText(c: Condition, n: MotivationNames, main: string | null): string {
  if (isDyn(c.value)) return quoted(c.value.ref === 'today' || c.value.ref === 'now' ? tr('сегодня') : n.field(c.value.ref));
  const f = n.about?.(c.field);
  const type = f && kindOf(f);
  const one = (v: Json): string => {
    const option = f?.options?.find((o) => o.id === v);
    if (option) return quoted(option.label);
    if (type === 'money' && typeof v === 'number') return formatMoney(v, f?.currency ?? (f?.currencyField ? null : main));
    if (typeof v === 'number') return plainNumber(v);
    if (typeof v === 'boolean') return v ? tr('да') : tr('нет');
    if (type === 'date') return new Date(`${String(v).slice(0, 10)}T00:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC' });
    // Человек, команда или строка базы: во фразе хватит того, что значение выбрано.
    return ['user', 'team', 'link'].includes(type ?? '') || f?.pick ? tr('выбранное значение') : quoted(String(v));
  };
  const v = c.value as Json | undefined;
  return v === undefined || isEmpty(v) ? '…' : (Array.isArray(v) ? v : [v]).map(one).join(', ');
}
/** «Размер» равно «Крупная» и «Сумма» больше 500 $. */
export const filterPhrase = (f: Filter, n: MotivationNames, main: string | null): string =>
  f.items.map((x) => (isGroup(x) ? `(${filterPhrase(x, n, main)})` : `${x.field ? quoted(n.field(x.field)) : '…'} ${tr(OPS[x.op])}${needsValue(x.op) ? ` ${valueText(x, n, main)}` : ''}`)).join(` ${f.match === 'all' ? tr('и') : tr('или')} `);

/** «За закрытую заявку «P2P-сделка» исполнители получают поровну 1% от поля «Сумма сделки», на уровне «Старший» 1,5%». */
export function commissionPhrase(def: CommissionDef, n: MotivationNames, main: string | null): string {
  const list = names([...def.processes.map(n.process), ...def.kinds.map(n.kind)]) || '…';
  const what = def.filter.items.length ? tr('{what}, если {when},', { what: list, when: filterPhrase(def.filter, n, main) }) : list;
  const currency = def.currency ?? main;
  const empty = rateless(def);
  const rate = def.how === 'percent' ? tr('{rate} от поля {field}', { rate: empty ? '… %' : rateText('percent', def.rate, null), field: names(def.of.map(n.field)) || '…' }) : def.how === 'fixed' ? (empty ? '…' : rateText('fixed', def.rate, currency)) : tr('сумму по формуле');
  const start = {
    doers: tr('За закрытую заявку {what} исполнители получают поровну {rate}', { what, rate }),
    starter: tr('За закрытую заявку {what} тот, кто её запустил, получает {rate}', { what, rate }),
    step: tr('За закрытую заявку {what} исполнитель шага {step} получает {rate}', { what, rate, step: names(def.steps.map(n.step)) || '…' }),
    lead: tr('За закрытую заявку {what} руководитель команды получает {rate}', { what, rate }),
  }[def.who];
  const levels = Object.entries(def.rates).map(([id, r]) => tr('на уровне «{name}» {rate}', { name: n.grade(id), rate: def.how === 'formula' ? tr('ставка {rate}', { rate: plainNumber(r) }) : rateText(def.how, r, currency) }));
  const limit = def.limit === null ? [] : [tr('не больше {sum} за месяц', { sum: majorText(def.limit, def.limitCurrency ?? main) })];
  return [start, ...levels, ...limit].join(', ');
}

/** Отказ, после которого заявка процесса всё же закрывается успешно. step: название шага, на котором отказали. */
export interface RuleRefusal extends Pick<Refusal, 'kind' | 'known' | 'ok'> {
  step: string;
}
/** Отказы, за которые правило заплатит: его условия о них молчат. */
export const paidRefusals = (def: Pick<CommissionDef, 'processes' | 'kinds' | 'filter'>, o: Pick<RuleOptions, 'processes'>): (RuleRefusal & { process: string })[] =>
  o.processes.filter((p) => def.processes.includes(p.id) || def.kinds.includes(p.kindId)).flatMap((p) => (p.refusals ?? []).filter((r) => !minds(def.filter, r)).map((r) => ({ ...r, process: p.name })));
export function refusalText({ kind, step, process }: Pick<RuleRefusal, 'kind' | 'step'> & { process: string }): string {
  if (kind === 'consent') return tr('Клиент не согласился с документом на шаге «{step}», а заявка процесса «{process}» всё равно может закрыться успешно. Правило заплатит и за неё', { step, process });
  if (kind === 'answer') return tr('На шаге «{step}» ответили «Нет», а заявка процесса «{process}» всё равно может закрыться успешно. Правило заплатит и за неё', { step, process });
  return tr('На шаге «{step}» отказали, а заявка процесса «{process}» всё равно может закрыться успешно. Правило заплатит и за неё', { step, process });
}

/** Процесс сам начисляет деньги людям шагом «Начислить сотруднику». */
export const accrues = (def: Pick<ProcessDef, 'steps'>): boolean => allSteps(def.steps).some((s) => s.kind === 'money' && s.op === 'accrual');
/** Что о процессе нужно знать, чтобы заметить двойное начисление. */
export interface PayTrace {
  id: string;
  name: string;
  kindId: string | null;
  /** Базы, чьи строки процесс начинают или меняются в нём. */
  rows: string[];
  /** База, по строкам которой процесс начинается сам. */
  from: string | null;
  accrues: boolean;
}
export const payTrace = ({ id, name, kindId, def }: { id: string; name: string; kindId: string | null; def: ProcessDef }): PayTrace => ({
  id, name, kindId, accrues: accrues(def), from: def.start.kind === 'row' || def.start.kind === 'date' ? def.start.baseId : null,
  rows: [...new Set([startBaseId(def), ...allSteps(def.steps).map((s) => (s.kind === 'record' && s.op !== 'find' ? s.baseId : null))].filter((x) => x !== null))],
});
/**
 * Кто уже начисляет за то же, за что заплатит правило: сам этот процесс или другой, который начинается с тех же строк.
 * «Визит закончен» отмечает запись, а «Процент с визита» по этой отметке начисляет: правило на первый процесс заплатило бы второй раз.
 */
export const alreadyPaid = (p: PayTrace, all: PayTrace[]): PayTrace[] => all.filter((x) => x.accrues && (x.id === p.id || (x.from !== null && p.rows.includes(x.from))));
/** Правило и процесс, которые платят за одно и то же. */
export const twiceText = (process: string): string => tr('Процесс «{process}» уже сам начисляет деньги за это же. Вместе с правилом человек получит их дважды: оставьте что-то одно', { process });

/** Включённые правила комиссий и остальные процессы, с которыми они пересекаются. */
export interface PayWorld {
  /** Вид процесса, который проверяют. */
  kindId: string | null;
  rules: (Pick<CommissionDef, 'processes' | 'kinds'> & { name: string })[];
  others: PayTrace[];
}
export const pays = (rule: Pick<CommissionDef, 'processes' | 'kinds'>, p: Pick<PayTrace, 'id' | 'kindId'>): boolean => rule.processes.includes(p.id) || (p.kindId !== null && rule.kinds.includes(p.kindId));
/** Правила, вместе с которыми за работу в этом процессе заплатят дважды. */
export function paidTwice(def: ProcessDef, self: { id: string; name: string }, w: PayWorld): string[] {
  const own = payTrace({ ...self, kindId: w.kindId, def });
  const all = [...w.others.filter((x) => x.id !== own.id), own];
  return [...new Set(w.rules.flatMap((r) => all.filter((p) => pays(r, p)).flatMap((p) => alreadyPaid(p, all).filter((x) => p === own || x === own).map((x) =>
    (x === own ? tr('Правило комиссий «{rule}» уже платит за это же. Вместе с начислением из этого процесса человек получит деньги дважды: оставьте что-то одно', { rule: r.name })
      : tr('Правило комиссий «{rule}» платит за этот процесс, а за это же сам начисляет процесс «{process}». Человек получит деньги дважды: оставьте что-то одно', { rule: r.name, process: x.name }))))))];
}

// ——— Условия повышения ———

export type Metric = 'closed' | 'sum' | 'days' | 'late' | 'returned';
export const METRICS: Record<Metric, { name: string; about: string }> = {
  closed: { name: mark('Закрыто процессов'), about: mark('Сколько заявок закрыто успешно') },
  sum: { name: mark('Сумма закрытых заявок'), about: mark('На какую сумму закрыты заявки, в основной валюте') },
  days: { name: mark('Дней на уровне'), about: mark('Сколько дней человек на нынешнем уровне') },
  late: { name: mark('Доля просроченных'), about: mark('Сколько процентов задач сделано после срока или уже просрочено') },
  returned: { name: mark('Доля возвращённых'), about: mark('Сколько процентов задач вернули на доработку') },
};
/** У этих показателей чем меньше, тем лучше. */
export const isShare = (m: Metric): boolean => m === 'late' || m === 'returned';
export type GrowthPeriod = 'month' | 'days30' | 'days90' | 'grade';
export const GROWTH_PERIODS: Record<GrowthPeriod, string> = { month: mark('За текущий месяц'), days30: mark('За последние 30 дней'), days90: mark('За последние 90 дней'), grade: mark('С начала уровня') };

export interface PromotionItem {
  metric: Metric;
  /** Количество, сумма в основных единицах основной валюты, дни или проценты. */
  value: number;
  /** Чьей считать заявку для closed и sum: кто выполнял в ней задачи или кто её запустил. */
  as: 'doer' | 'starter';
  /** Пусто и там и там: любые процессы. */
  processes: string[];
  kinds: string[];
  /** Для sum: денежные поля. Пусто: первое денежное поле заявки. */
  of: string[];
}
export interface Progress extends PromotionItem {
  /** null: считать пока не из чего. */
  now: number | null;
  done: boolean;
}
export const metricDone = (metric: Metric, now: number | null, value: number): boolean => now !== null && (isShare(metric) ? now <= value : now >= value);

/** «37 из 50 процессов». */
export function progressText(p: Pick<Progress, 'metric' | 'now' | 'value'>, main: string | null): string {
  const now = p.now ?? 0;
  if (p.metric === 'closed') return tr('{now} из {value} {value|процесса|процессов|процессов}', { now, value: p.value });
  if (p.metric === 'days') return tr('{now} из {value} {value|дня|дней|дней}', { now, value: p.value });
  if (p.metric === 'sum') return tr('{now} из {value}', { now: majorText(Math.floor(now), main), value: majorText(p.value, main) });
  if (p.now === null) return tr('задач ещё не было, нужно не больше {value}%', { value: p.value });
  return tr('{now}% при норме не больше {value}%', { now, value: p.value });
}
/** Доля выполненного от 0 до 1. */
export const progressShare = (p: Pick<Progress, 'metric' | 'now' | 'value' | 'done'>): number => (p.done ? 1 : isShare(p.metric) ? 0 : p.value > 0 ? Math.max(0, Math.min(1, (p.now ?? 0) / p.value)) : 1);
/** Насколько близко повышение: при «все» тянет самое слабое условие, при «любое» хватает самого близкого. */
export const readiness = (match: 'all' | 'any', items: Progress[]): number => (!items.length ? 0 : match === 'all' ? items.reduce((s, p) => s + progressShare(p), 0) / items.length : Math.max(...items.map(progressShare)));
export const isReady = (match: 'all' | 'any', items: Pick<Progress, 'done'>[]): boolean => items.length > 0 && (match === 'all' ? items.every((p) => p.done) : items.some((p) => p.done));

export function conditionText(p: PromotionItem, n: Pick<MotivationNames, 'process' | 'kind' | 'field'>, main: string | null): string {
  const what = names([...p.processes.map(n.process), ...p.kinds.map(n.kind)]);
  const value = p.value;
  if (p.metric === 'closed') return p.as === 'starter' ? (what ? tr('запущено и закрыто {value} {value|заявка|заявки|заявок} {what}', { value, what }) : tr('запущено и закрыто {value} {value|заявка|заявки|заявок}', { value })) : what ? tr('закрыто {value} {value|заявка|заявки|заявок} {what}', { value, what }) : tr('закрыто {value} {value|заявка|заявки|заявок}', { value });
  if (p.metric === 'sum') return what ? tr('заявки {what} закрыты на {sum}', { what, sum: majorText(value, main) }) : tr('заявки закрыты на {sum}', { sum: majorText(value, main) });
  if (p.metric === 'days') return tr('на уровне не меньше {value} {value|дня|дней|дней}', { value });
  if (p.metric === 'late') return what ? tr('просрочено не больше {value}% задач {what}', { value, what }) : tr('просрочено не больше {value}% задач', { value });
  return what ? tr('возвращено на доработку не больше {value}% задач {what}', { value, what }) : tr('возвращено на доработку не больше {value}% задач', { value });
}

// ——— Калькулятор сотрудника ———

/** Ставка правила для расчёта «сколько получу». Суммы в основных единицах основной валюты. */
export interface RateInfo {
  ruleId: string;
  name: string;
  /** Правило словами. */
  text: string;
  who: Who;
  how: How;
  currency: string | null;
  rate: number;
  /** Ставка следующего уровня. null: следующего уровня нет или ставка от него не зависит. */
  next: number | null;
  /**
   * Сколько правило даёт человеку: с единицы суммы заявок для процента, за каждую заявку для остальных. Учтено, какая часть его заявок
   * подходит под правило и с кем он делит комиссию. null: заранее не посчитать.
   */
  gives: number | null;
  nextGives: number | null;
  /** По скольким последним заявкам это посчитано. 0: заявок ещё не было, взята сама ставка. */
  sample: number;
  /** Месячный предел в основных единицах основной валюты. */
  limit: number | null;
}
/** Сколько выйдет за месяц на нынешнем или на следующем уровне. null: заранее не посчитать. */
export function earn(r: Pick<RateInfo, 'how' | 'gives' | 'nextGives' | 'limit'>, next: boolean, count: number, sum: number): number | null {
  const each = next ? r.nextGives : r.gives;
  if (each === null) return null;
  const raw = each * (r.how === 'percent' ? sum : count);
  return r.limit === null ? raw : Math.min(raw, r.limit);
}

/** Сколько человек делает за 30 дней. */
export interface Pace {
  count: number;
  sum: number;
}
const WINDOW: Record<'days30' | 'days90', number> = { days30: 30, days90: 90 };
/** Через сколько дней условие выполнится при таком темпе. null: при таком темпе никогда. */
export function reachIn(p: Progress, period: GrowthPeriod, pace: Pace, today: string): number | null {
  if (p.done) return 0;
  if (isShare(p.metric)) return null;
  const now = p.now ?? 0;
  const need = p.value - now;
  if (p.metric === 'days') return Math.ceil(need);
  const speed = (p.metric === 'closed' ? pace.count : pace.sum) / 30;
  if (speed <= 0) return null;
  // Доли дня от деления не должны добавлять лишний день.
  const days = (n: number) => Math.ceil(Number(n.toPrecision(12)));
  if (period === 'grade') return days(need / speed);
  if (period === 'month') {
    const [y, m, d] = today.split('-').map(Number);
    const left = new Date(Date.UTC(y, m, 0)).getUTCDate() - d + 1;
    if (days(need / speed) <= left) return days(need / speed);
    // В этом месяце не успеть, со следующего счёт начнётся с нуля.
    return days(p.value / speed) <= 30 ? left + days(p.value / speed) : null;
  }
  // Старые заявки постепенно выходят из окна, новые входят.
  const size = WINDOW[period];
  return speed * size < p.value ? null : days(need / (speed - now / size));
}
export interface Forecast {
  /** Через сколько дней выполнятся условия. null: при таком темпе не выполнятся. */
  days: number | null;
  /** Условия, которые при таком темпе не выполнить. */
  blocked: Progress[];
}
export function forecast(match: 'all' | 'any', period: GrowthPeriod, items: Progress[], pace: Pace, today: string): Forecast {
  const list = items.map((p) => ({ p, days: reachIn(p, period, pace, today) }));
  const reached = list.flatMap((x) => (x.days === null ? [] : [x.days]));
  const blocked = list.filter((x) => x.days === null).map((x) => x.p);
  if (match === 'all') return { days: list.length && !blocked.length ? Math.max(...reached) : null, blocked };
  return { days: reached.length ? Math.min(...reached) : null, blocked: reached.length ? [] : blocked };
}

// ——— Ответы сервера ———

export interface GradeInfo {
  id: string;
  name: string;
  color: string;
  about: string;
}
export interface GradeRow extends GradeInfo {
  people: number;
  archived: boolean;
  /** Ставка часа сейчас, в минимальных единицах. */
  hourRate: number | null;
  hourCurrency: string | null;
}
export interface LineRow {
  id: string;
  name: string;
  about: string;
  roleId: string | null;
  archived: boolean;
  grades: GradeRow[];
  /** Работают с привязанной ролью, но уровня в этой линейке ещё нет. */
  waiting: number;
}
/** GET /api/motivation/lines */
export interface LinesReply {
  lines: LineRow[];
  /** Учёт времени подключён, и ставка часа на что-то влияет. */
  hours: boolean;
}
export interface GradeStep {
  id: string;
  line: string;
  /** null: из линейки убрали. */
  grade: GradeInfo | null;
  since: string;
  how: 'role' | 'hand' | 'process';
  reason: string;
  by: string | null;
}
export interface CommissionRow {
  id: string;
  requestId: string;
  no: number;
  /** null: сама заявка этому читателю не открыта. */
  title: string | null;
  process: string;
  rule: string;
  ruleId: string;
  user: { id: string; name: string };
  at: string;
  day: string;
  grade: string | null;
  /** Как посчитано, словами. null: этому читателю чужие ставки не показываются. */
  how: string | null;
  amount: number;
  currency: string | null;
  /** Сколько вышло бы без месячного предела. */
  full: number | null;
  main: number | null;
  problem: string | null;
  reversed: { reason: string; at: string; by: string | null } | null;
}
export interface GrowthLine {
  id: string;
  name: string;
  about: string;
  grade: GradeInfo;
  since: string;
  levels: GradeInfo[];
  next: { grade: GradeInfo; match: 'all' | 'any'; period: GrowthPeriod; items: (Progress & { text: string })[]; ready: boolean } | null;
  /** Повышение уже предложено и ждёт решения. */
  proposal: { to: string; at: string } | null;
  /** Последний отказ, пока он ещё действует. */
  refusal: { to: string; reason: string; at: string; again: string } | null;
}
/** GET /api/motivation/me и /motivation/people/:id */
export interface Growth {
  user: { id: string; name: string };
  main: string | null;
  month: string;
  today: string;
  lines: GrowthLine[];
  /** null: чужие ставки не показываются. */
  rates: RateInfo[] | null;
  /** Сколько выходит за 30 дней при нынешнем темпе. */
  pace: Pace;
  commissions: CommissionRow[];
  totals: { currency: string; amount: number }[];
  total: number | null;
  /** Суммы комиссий смотрящему не открыты: строк и итога нет не потому, что их не было. */
  moneyHidden?: boolean;
  /** null: учёт времени не подключён или человеку платят не за часы. */
  hours: { hours: number; waiting: number; items: { from: string; to: string; hours: number; price: number; currency: string; amount: number }[]; main: number | null } | null;
  history: GradeStep[];
}
export interface PersonRow {
  id: string;
  name: string;
  teamId: string | null;
  lines: { id: string; name: string; grade: GradeInfo; since: string; next: string | null; items: Progress[]; match: 'all' | 'any'; ready: boolean; readiness: number; request: string | null; refusedUntil: string | null }[];
  closed: number;
  /** Проценты. null: задач за месяц не было. */
  late: number | null;
  returned: number | null;
  /** Комиссии за месяц в основной валюте. null: суммы руководителю не открыты. */
  commission: number | null;
  /** У части комиссий нет курса к основной валюте, в сумму они не вошли. */
  unrated: number;
}
/** GET /api/motivation/people */
export interface PeopleReply {
  month: string;
  main: string | null;
  people: PersonRow[];
}
export interface RuleRow {
  id: string;
  name: string;
  active: boolean;
  archived: boolean;
  version: number;
  def: CommissionDef;
  text: string;
  /** Чего в правиле больше нет: процесс убрали, поле удалили. */
  broken: string | null;
  /** Правило работает, но заплатит дважды за одно и то же или там, где клиенту или сотруднику отказали. */
  warn: string | null;
  /** Ставку ещё не вписали: включить такое правило нельзя. */
  rateless: boolean;
  /** За текущий месяц: сколько начислено в основной валюте и сколько заявок не посчитано. */
  accrued: number;
  problems: number;
}
export interface PromotionRow {
  id: string;
  name: string;
  lineId: string;
  fromId: string;
  toId: string;
  active: boolean;
  archived: boolean;
  match: 'all' | 'any';
  period: GrowthPeriod;
  items: PromotionItem[];
  processId: string | null;
  waitDays: number;
  text: string;
  broken: string | null;
}
/** GET /api/motivation/commissions */
export interface CommissionsReply {
  rows: CommissionRow[];
  /** Есть ли ещё, на следующей странице. */
  more: boolean;
}
/** GET /api/motivation/users/:id/level: блок на карточке сотрудника. */
export interface LevelReply {
  lines: { id: string; name: string; grade: GradeInfo; since: string }[];
  history: GradeStep[];
  /** Может назначить другой уровень. */
  manage: boolean;
}
/** Из чего собирают правила. GET /api/motivation/options */
export interface RuleOptions {
  /** Можно завести готовый процесс «Повышение»: в системе его нет, а права на процессы есть. */
  canAddProcess: boolean;
  kinds: { id: string; name: string }[];
  processes: { id: string; name: string; kindId: string; fields: FieldDef[]; steps: { id: string; name: string }[]; /** Подошёл бы для повышения, но ещё не опубликован. */ promotesLater?: true; /** Подходит для повышения: опубликован, в форме есть сотрудник и уровень, а среди шагов «Назначить уровень». */ promotes: boolean; key: string | null; refusals?: RuleRefusal[]; /** Процессы, которые уже начисляют деньги за то же самое. */ paid?: string[] }[];
}
/** POST /api/motivation/check */
export interface CheckReply {
  month: string;
  main: string | null;
  /** Сколько закрытых заявок просмотрено и сколько подошло. */
  requests: number;
  matched: number;
  people: { user: { id: string; name: string }; grade: string | null; requests: number; amounts: { currency: string; amount: number }[]; main: number | null; cut: boolean }[];
  totals: { currency: string; amount: number }[];
  total: number | null;
  /** Что помешало посчитать часть заявок. */
  problems: { text: string; count: number }[];
}
