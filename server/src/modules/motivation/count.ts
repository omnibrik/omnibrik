// Сколько комиссии даёт закрытая заявка. Здесь только расчёт: один и тот же для начисления и для проверки на прошлом месяце.
import { calc, ExprError } from '@crm/shared/expr';
import type { Json, RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { convertMinor, currencyOf, findRate, formatMoney, mainCurrency, toMajor, toMinor, type RateBook } from '@crm/shared/money';
import { plainNumber, RATE_REF, rateOf, rateText, type CommissionDef } from '@crm/shared/motivation';
import { companyOfRequest } from '../../core/companies.ts';
import { AppError, bad } from '../../core/errors.ts';
import { bookAt, exprEnv, rateNow } from '../../core/rates.ts';
import type { Db, Fragment } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { loadWorkdays, zoned, type Workdays } from '../engine/time.ts';
import { Values } from '../engine/values.ts';

/** Успешно закрытая заявка. */
export interface Closed {
  id: string;
  no: number;
  title: string;
  processId: string;
  kindId: string;
  version: number;
  starterId: string | null;
  teamId: string | null;
  rowId: string | null;
  createdAt: Date;
  finishedAt: Date;
  data: RowData;
  steps: Record<string, RowData>;
}
export async function loadClosed(db: Db, where: Fragment, limit = 1): Promise<Closed[]> {
  const list = await db`select r.id, r.no, r.title, r.process_id, p.kind_id, r.version, r.starter_id, r.team_id, r.row_id, r.created_at, r.finished_at, r.data, r.steps
    from requests r join processes p on p.id = r.process_id where r.status = 'done' and ${where} order by r.finished_at, r.id limit ${limit}`;
  return list.map((r): Closed => ({
    id: r.id, no: r.no, title: r.title, processId: r.process_id, kindId: r.kind_id, version: r.version, starterId: r.starter_id, teamId: r.team_id, rowId: r.row_id,
    createdAt: r.created_at, finishedAt: r.finished_at, data: r.data, steps: r.steps,
  }));
}

/** Комиссия одному человеку, ещё без месячного предела. */
export interface Share {
  userId: string;
  gradeId: string | null;
  rate: number;
  base: { amount: number; currency: string } | null;
  fx: number | null;
  /** Между сколькими разделили. */
  people: number;
  amount: number;
  currency: string | null;
  /** Почему не посчиталось. */
  problem: string | null;
}

interface Work {
  stepId: string;
  kind: 'task' | 'approval';
  userId: string;
}
const noRate = (from: string, to: string) => bad(tr('Нет курса {from} к {to}. Добавьте его в разделе «Финансы», «Курсы»', { from, to }));
/** Понятная причина. Неожиданный сбой не прячем: событие повторится. */
export function reasonOf(e: unknown): string {
  if (e instanceof ExprError) return tr('Ошибка в формуле: {text}', { text: e.message });
  if (e instanceof AppError) return e.message;
  throw e;
}

export class Counter {
  db: Db;
  workdays: Workdays;
  /** Курса на момент закрытия не было: взять нынешний. Так считают повторно, когда недостающий курс уже добавили. */
  late: boolean;
  /** Уровень назначили уже после закрытия: взять первый известный. Иначе проверка на прошлом месяце сразу после настройки показала бы всем общую ставку. */
  early = false;
  private company: string;
  private books = new Map<string, RateBook>();
  private changes: Date[] | null = null;
  private works = new Map<string, Work[]>();
  private steps = new Map<string, { gradeId: string | null; since: Date }[]>();
  private people = new Map<string, boolean>();

  private constructor(db: Db, workdays: Workdays, company: string, late: boolean) {
    this.db = db;
    this.workdays = workdays;
    this.company = company;
    this.late = late;
  }
  static async open(db: Db, late = false): Promise<Counter> {
    const [{ id }] = await db<{ id: string }[]>`select main_company() as id`;
    return new Counter(db, await loadWorkdays(db), id, late);
  }

  dayOf = (r: Closed): string => zoned(r.finishedAt, this.workdays.timezone).date;
  async companyOf(r: Closed): Promise<string> {
    return companyOfRequest(await loadDef(this.db, r.processId, r.version), r.data) ?? this.company;
  }
  async valuesOf(r: Closed): Promise<Values> {
    const def = await loadDef(this.db, r.processId, r.version);
    return new Values({
      db: this.db, def, no: r.no, starterId: r.starterId, teamId: r.teamId, createdAt: r.createdAt, rowId: r.rowId, data: r.data, steps: r.steps, me: { id: r.starterId, teamId: r.teamId }, workdays: this.workdays,
    });
  }

  /** Курсы на момент закрытия. Между двумя изменениями курсов они одни и те же, поэтому читаются один раз. */
  async bookOf(r: Closed): Promise<RateBook> {
    this.changes ??= (await this.db<{ at: Date }[]>`select distinct at from (select at from rates union all select at from currency_pegs) x order by at`).map((x) => x.at);
    const key = String(this.changes.findLast((at) => at <= r.finishedAt)?.getTime() ?? 0);
    let book = this.books.get(key);
    if (!book) this.books.set(key, (book = await bookAt(this.db, r.finishedAt)));
    return book;
  }
  async rate(r: Closed, from: string, to: string, set?: string | null): Promise<number | null> {
    return from === to ? 1 : this.rateIn(await this.bookOf(r), from, to, set);
  }
  private rateIn = (book: RateBook, from: string, to: string, set?: string | null): number | null => findRate(book, from, to, set) ?? (this.late ? rateNow(from, to, set) : null);

  /** Читает задачи сразу многих заявок одним запросом. */
  async prefetch(list: Closed[]): Promise<void> {
    this.works.clear();
    for (const r of list) this.works.set(r.id, []);
    const rows = await this.db`select t.request_id, t.step_id, t.kind, t.done_by from tasks t join users u on u.id = t.done_by and u.kind = 'person'
      where t.request_id = any(${list.map((r) => r.id)}::uuid[]) and t.status = 'done' order by t.done_at, t.id`;
    for (const t of rows) this.works.get(t.request_id)!.push({ stepId: t.step_id, kind: t.kind, userId: t.done_by });
  }
  private async person(id: string | null): Promise<string[]> {
    if (!id) return [];
    if (!this.people.has(id)) this.people.set(id, (await this.db`select 1 from users where id = ${id} and kind = 'person'`).length > 0);
    return this.people.get(id) ? [id] : [];
  }
  /** Кто работал в заявке: по ним заново проверяют условия повышения. */
  async crew(r: Closed): Promise<string[]> {
    if (!this.works.has(r.id)) await this.prefetch([r]);
    return [...new Set([...(await this.person(r.starterId)), ...this.works.get(r.id)!.map((w) => w.userId)])];
  }
  private async receivers(def: CommissionDef, r: Closed): Promise<string[]> {
    if (def.who === 'starter') return this.person(r.starterId);
    if (def.who === 'lead') {
      const [team] = r.teamId ? await this.db<{ lead_id: string | null }[]>`select lead_id from teams where id = ${r.teamId}` : [];
      return this.person(team?.lead_id ?? null);
    }
    if (!this.works.has(r.id)) await this.prefetch([r]);
    const works = this.works.get(r.id)!;
    if (def.who === 'step') return works.filter((w) => def.steps.includes(w.stepId)).slice(-1).map((w) => w.userId);
    return [...new Set(works.filter((w) => w.kind === 'task').map((w) => w.userId))].sort();
  }

  /** Уровень человека в линейке на указанный момент. */
  async gradeAt(userId: string, lineId: string, at: Date): Promise<string | null> {
    const key = `${userId}:${lineId}`;
    let steps = this.steps.get(key);
    if (!steps) {
      steps = (await this.db<{ grade_id: string | null; since: Date }[]>`select grade_id, since from user_grades where user_id = ${userId} and line_id = ${lineId} order by since, id`).map((x) => ({ gradeId: x.grade_id, since: x.since }));
      this.steps.set(key, steps);
    }
    return (steps.findLast((s) => s.since <= at) ?? (this.early ? steps[0] : undefined))?.gradeId ?? null;
  }

  /** null: заявка правилу не подходит. */
  async count(def: CommissionDef, r: Closed): Promise<Share[] | null> {
    if (!def.processes.includes(r.processId) && !def.kinds.includes(r.kindId)) return null;
    const day = this.dayOf(r);
    if ((def.from && day < def.from) || (def.to && day > def.to)) return null;
    const values = await this.valuesOf(r);
    let trouble: string | null = null;
    try {
      await values.prepare(def.filter, def.of, def.expr);
      if (def.filter.items.length) {
        const book = await this.bookOf(r);
        values.s.rate = (from, to) => this.rateIn(book, from, to);
      }
      if (!values.test(def.filter)) return null;
    } catch (e) {
      trouble = reasonOf(e);
    }
    const people = await this.receivers(def, r);
    const out: Share[] = [];
    for (const [i, userId] of people.entries()) {
      const gradeId = def.lineId ? await this.gradeAt(userId, def.lineId, r.finishedAt) : null;
      const share: Share = { userId, gradeId, rate: rateOf(def, gradeId), base: null, fx: null, people: people.length, amount: 0, currency: null, problem: trouble };
      if (!trouble) {
        try {
          const total = await this.total(def, r, values, share);
          // Копейки, которые не делятся поровну, достаются по одной: в сумме выходит ровно столько, сколько начислено.
          if (total > 0) share.amount = Math.floor((total * (i + 1)) / people.length) - Math.floor((total * i) / people.length);
        } catch (e) {
          share.problem = reasonOf(e);
        }
      }
      out.push(share);
    }
    return out;
  }
  private async total(def: CommissionDef, r: Closed, values: Values, share: Share): Promise<number> {
    const main = mainCurrency();
    if (def.how === 'percent') {
      const sum = def.of.map((ref) => values.look(ref)).find((t) => typeof t.value === 'number');
      const own = sum && currencyOf(sum.field, sum.data);
      if (!sum || !own) return 0;
      const to = def.currency ?? own;
      share.base = { amount: sum.value as number, currency: own };
      share.currency = to;
      if (own !== to) {
        share.fx = await this.rate(r, own, to);
        if (!share.fx) throw noRate(own, to);
      }
      return toMinor((toMajor(share.base.amount, own) * share.rate * (share.fx ?? 1)) / 100, to);
    }
    share.currency = def.currency ?? main;
    if (!share.currency) throw bad(tr('Не выбрана основная валюта: «Финансы», «Настройки»'));
    if (def.how === 'fixed') return toMinor(share.rate, share.currency);
    const book = await this.bookOf(r);
    const human = (ref: string): Json => (ref === RATE_REF ? share.rate : values.human(ref));
    const v = calc(def.expr, human, undefined, { rate: (from, to, set) => (from === to ? 1 : this.rateIn(book, from, to, set)), timezone: exprEnv.timezone });
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) throw bad(tr('Формула дала не число'));
    return toMinor(n, share.currency);
  }

  /** Та же сумма в другой валюте по курсу на момент закрытия. */
  async inCurrency(r: Closed, amount: number, from: string, to: string | null): Promise<number | null> {
    const rate = to && (await this.rate(r, from, to));
    return rate ? convertMinor(amount, from, to!, rate) : null;
  }
}

/** Сколько из суммы помещается в месячный предел. used и spent в минимальных единицах валюты предела. */
export function fit(def: Pick<CommissionDef, 'limit'>, currency: string, used: number, amount: number, inLimit: number): { amount: number; spent: number } {
  const left = Math.max(0, toMinor(def.limit!, currency) - used);
  return inLimit <= left ? { amount, spent: inLimit } : { amount: Math.floor((amount * left) / inLimit), spent: left };
}
export const limitCurrencyOf = (def: CommissionDef): string | null => (def.limit === null ? null : (def.limitCurrency ?? mainCurrency()));

/** Как посчитано: «1,5% от 1 000 USDT, уровень «Старший», курс 480». */
export function explain(o: { how: CommissionDef['how']; rate: number; base: { amount: number; currency: string } | null; currency: string | null; grade: string | null; fx: number | null; people: number; amount: number; full: number | null }): string {
  const parts = [
    o.how === 'percent' ? (o.base ? tr('{rate} от {sum}', { rate: rateText('percent', o.rate, null), sum: formatMoney(o.base.amount, o.base.currency) }) : tr('{rate}, но сумма в заявке не заполнена', { rate: rateText('percent', o.rate, null) }))
      : o.how === 'fixed' ? tr('{sum} за заявку', { sum: rateText('fixed', o.rate, o.currency) }) : tr('по формуле, ставка {rate}', { rate: plainNumber(o.rate) }),
    o.grade && tr('уровень «{name}»', { name: o.grade }),
    o.fx && tr('курс {rate}', { rate: o.fx.toLocaleString(locale(), { maximumSignificantDigits: 6 }) }),
    o.people > 1 && tr('поровну на {n} {n|человека|человек|человек}', { n: o.people }),
    o.full !== null && o.full > o.amount && tr('месячный предел: без него было бы {sum}', { sum: formatMoney(o.full, o.currency) }),
  ];
  return parts.filter(Boolean).join(', ');
}
