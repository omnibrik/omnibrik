// Ставка из карточки по дням. Карточка хранит только нынешнюю, а каждый день оплачивают по той, что тогда действовала: прежние берутся из истории строки.
import { choiceOf } from '../../core/choices.ts';
import type { Db } from '../../db.ts';
import { zoned } from '../engine/time.ts';
import { addMonths, firstDay } from './common.ts';

/** Действует с дня from до следующей записи. Пустой from: с самого начала. */
export interface CardRate {
  from: string;
  rate: number;
  currency: string | null;
}
type Value = Omit<CardRate, 'from'>;
type Pair = [string | number | null, string | number | null] | null;

/** cards: что стоит в карточках сейчас. Записи идут по дням. */
export async function cardRates(db: Db, cards: ({ id: string } & Value)[], timezone: string): Promise<Map<string, CardRate[]>> {
  const since = await choiceOf(db, 'rateSince');
  const list = await db<{ row_id: string; at: Date; event: string; rate: Pair; currency: Pair; since: Pair }[]>`
    select row_id, at, event, changes->'st_rate' as rate, changes->'st_currency' as currency, changes->'st_rate_from' as since from row_history
    where row_id = any(${cards.map((c) => c.id)}::uuid[]) and from_row is null and event in ('create', 'import', 'change') and changes ?| array['st_rate', 'st_currency', 'st_rate_from'] order by id desc`;
  const history = Map.groupBy([...list], (h) => h.row_id);
  const usual = (at: Date): string => {
    const day = zoned(at, timezone).date;
    return since === 'day' ? day : firstDay(since === 'month' ? day.slice(0, 7) : addMonths(day.slice(0, 7), 1));
  };
  return new Map(cards.map(({ id, rate, currency }) => {
    const current: Value = { rate, currency };
    // Идём от нынешнего назад. Запись, которая с ним не сходится, значит, что историю уже почистили: дальше ничего не известно.
    const changes: { at: Date; named: string | null; value: Value }[] = [];
    let now = current;
    let named: string | null | undefined;
    for (const h of history.get(id) ?? []) {
      // День вписывают вместе со ставкой или вслед за ней.
      if (h.since && named === undefined) named = h.since[1] === null ? null : String(h.since[1]).slice(0, 10);
      if (!h.rate && !h.currency) continue;
      if ((h.rate && Number(h.rate[1] ?? 0) !== now.rate) || (h.currency && h.currency[1] !== now.currency)) break;
      changes.push({ at: h.at, named: named ?? null, value: now });
      now = { rate: h.rate ? Number(h.rate[0] ?? 0) : now.rate, currency: h.currency ? (h.currency[0] as string | null) : now.currency };
      named = undefined;
    }
    const out: CardRate[] = now.rate ? [{ from: '', ...now }] : [];
    for (const c of changes.reverse()) {
      if (!out.length && !c.value.rate) continue;
      // Первую ставку могли вписать позже, чем человек начал работать: она действует с самого начала.
      const from = c.named ?? (out.length ? usual(c.at) : '');
      while (out.length && out.at(-1)!.from >= from) out.pop();
      out.push({ from, ...c.value });
    }
    return [id, out.length ? out : [{ from: '', ...current }]];
  }));
}
