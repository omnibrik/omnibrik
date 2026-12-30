// Курсы за прошлые дни. Операцию вносят задним числом или раньше, чем выбрали валюту: без курса того дня она не вошла бы в итоги.
import { catalogItem } from '@crm/shared/currencies';
import { tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { config } from '../../config.ts';
import { dayOf } from '../../core/day.ts';
import { AppError } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import { fillMain } from '../../core/ledger.ts';
import { rateNow, ratesChanged, refreshMoney } from '../../core/rates.ts';
import type { Db, Sql } from '../../db.ts';
import { instant, loadWorkdays, nextDate, zoned } from '../engine/time.ts';
import { changed } from './common.ts';
import { providers } from './providers.ts';

export interface Need {
  code: string;
  /** 'ГГГГ-ММ-ДД' */
  date: string;
}
interface Found extends Need {
  rate: number;
  source: string;
}
/** Выходные и праздники: курс последнего рабочего дня ещё действует. */
const NEAR = 4;
/** Раньше курсов нет ни у одного источника: год 0026 вместо 2026 спрашивать незачем. */
const OLDEST = '1900-01-01';
/** За раз спрашиваем не больше стольких лет. */
const YEARS = 10;
const WAIT = 15_000;

/** Каких курсов не хватает: нет ни одного за сам день и за несколько дней до него. main: валюта, к которой нужен курс. */
async function lacking(db: Db, setId: string, need: Need[], main: string): Promise<Need[]> {
  const pegs = new Map((await db<{ code: string; base: string }[]>`select * from (select distinct on (code) code, base from currency_pegs order by code, at desc) p where base is not null`).map((p) => [p.code, p.base]));
  const { timezone } = await loadWorkdays(db);
  const today = zoned(new Date(), timezone).date;
  const at = (date: string) => instant(date, '00:00', timezone).toISOString();
  const out = new Map<string, Need>();
  for (const n of need) {
    // Доля от другой валюты считается по курсу той валюты.
    let code = n.code;
    for (let i = 0; pegs.has(code) && i < 20; i++) code = pegs.get(code)!;
    // Своей валюты, например баллов, у источников нет.
    if (code !== main && n.date < today && n.date > OLDEST && catalogItem(code)) out.set(`${code}:${n.date}`, { code, date: n.date });
  }
  const list = [...out.values()];
  return db<Need[]>`select n.code, n.date from unnest(${list.map((n) => n.code)}::text[], ${list.map((n) => n.date)}::text[], ${list.map((n) => at(nextDate(n.date, -NEAR)))}::timestamptz[], ${list.map((n) => at(nextDate(n.date)))}::timestamptz[]) n(code, date, since, until)
    where not exists (select 1 from rates r where r.set_id = ${setId} and r.code = n.code and r.at < n.until and coalesce(r.checked_at, r.at) >= n.since)`;
}

/** Спрашивает у источников недостающие курсы. Запрос идёт вне транзакции. Источник не ответил: работаем без него, операция всё равно пройдёт. */
export async function askPast(sql: Sql, need: Need[], main = mainCurrency()): Promise<Found[]> {
  if (config.sandbox || !main || !need.length) return [];
  const [set] = await sql<{ id: string; sources: string[] }[]>`select id, sources from rate_sets where key = 'main'`;
  const found: Found[] = [];
  let left = await lacking(sql, set.id, need, main);
  for (const id of set.sources) {
    const past = providers[id]?.past;
    if (!past || !left.length) continue;
    const dates = left.map((n) => n.date).sort();
    try {
      const got = new Map<string, number>();
      for (let [from, n] = [dates[0], 0]; from <= dates.at(-1)! && n < YEARS; from = nextDate(from, 366), n++) {
        const to = [nextDate(from, 365), dates.at(-1)!].sort()[0];
        const here = left.filter((x) => x.date >= from && x.date <= to);
        if (!here.length) continue;
        const list = await Promise.race([past([...new Set(here.map((x) => x.code))], main, from, to), new Promise<never>((_, no) => setTimeout(() => no(new Error('time')), WAIT).unref())]);
        for (const x of list) if (Number.isFinite(x.rate) && x.rate > 0) got.set(`${x.code}:${x.date}`, Number(x.rate.toPrecision(12)));
      }
      for (const n of left) if (got.has(`${n.code}:${n.date}`)) found.push({ ...n, rate: got.get(`${n.code}:${n.date}`)!, source: id });
      left = left.filter((n) => !got.has(`${n.code}:${n.date}`));
    } catch (e) {
      if (!(e instanceof AppError) && (e as Error).message !== 'time') console.error(tr('Курсы за прошлые дни:'), e);
    }
  }
  return found;
}
/** Записывает найденное на полдень того дня по часам компании. */
export async function keepPast(tx: Db, found: Found[]): Promise<void> {
  if (!found.length) return;
  const [set] = await tx<{ id: string }[]>`select id from rate_sets where key = 'main'`;
  for (const x of found) {
    const { noon } = await dayOf(tx, x.date);
    await tx`insert into rates (set_id, code, rate, at, source, as_of, checked_at) values (${set.id}, ${x.code}, ${x.rate}, ${noon}, ${x.source}, ${x.date}, ${noon}) on conflict do nothing`;
  }
}
/** Курсы на день операции, которую вносят задним числом. */
export async function ensurePast(sql: Sql, codes: string[], date: string): Promise<void> {
  const main = mainCurrency();
  const found = await askPast(sql, [...new Set(codes)].map((code) => ({ code, date })), main);
  if (!found.length) return;
  await sql.begin(async (tx) => {
    // Пока ждали ответа, основную валюту могли сменить: такие курсы уже ни к чему.
    const [now] = await tx`select value from settings where key = 'currency' for share`;
    if (now?.value !== main) return;
    await keepPast(tx, found);
    await ratesChanged(tx);
  });
  await refreshMoney(sql);
}

/** Операции без суммы в основной валюте. closed: и за закрытые месяцы. */
export const unrated = (db: Db, closed = false): Promise<Need[]> => db<Need[]>`select distinct a.currency as code, o.date from operations o join accounts a on a.id = o.account_id
  where o.main_amount is null and ${closed ? db`true` : db`not exists (select 1 from closed_months m where m.month = date_trunc('month', o.date)::date)`} order by o.date limit 5000`;
/** Появились курсы: операции, которые их ждали, входят в итоги сами. */
export async function catchUp(sql: Sql): Promise<void> {
  const main = mainCurrency();
  const need = await unrated(sql);
  const [opening] = await sql`select 1 from accounts where opening_main is null limit 1`;
  // Суммы закрытых заявок и комиссии ждут курса так же, как операции.
  const sums = main ? (await sql<{ code: string }[]>`select currency as code from request_sums where main_amount is null union select currency from commissions where main_amount is null and amount > 0 and currency is not null`).some((x) => rateNow(x.code, main) !== null) : false;
  if (!main || (!need.length && !opening && !sums)) return;
  const found = await askPast(sql, need, main);
  await sql.begin(async (tx) => {
    const [now] = await tx`select value from settings where key = 'currency' for share`;
    if (now?.value !== main) return;
    await keepPast(tx, found);
    if (found.length) await ratesChanged(tx);
    if (await fillMain(tx)) await changed(tx);
    if (sums) await emit(tx, 'main_chosen', {});
  });
}
