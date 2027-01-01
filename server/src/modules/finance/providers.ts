// Поставщики курсов и обновление по расписанию. Наружу уходит только запрос курса: ни компании, ни сумм в нём нет.
import { live, phrase, tr } from '@crm/shared/i18n';
import { findRate, mainCurrency } from '@crm/shared/money';
import { config } from '../../config.ts';
import { choiceOf } from '../../core/choices.ts';
import { dayOf } from '../../core/day.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { notify } from '../../core/events.ts';
import { companyToday } from '../../core/lang.ts';
import { rateAtNow, rateBook, ratesChanged } from '../../core/rates.ts';
import type { Db, Sql } from '../../db.ts';
import { sendHttp } from '../engine/http.ts';
import { atomic } from '../engine/run.ts';
import { changed, holders } from './common.ts';
import { askSource, loadSources, type Source } from './sources.ts';
import { catchUp } from './past.ts';
import { markUsed } from './used.ts';

/** Сколько валюты in стоит единица каждой валюты. */
export interface Prices {
  in: string;
  prices: Record<string, { rate: number; asOf: string | null }>;
}
export interface Provider {
  name: string;
  about: string;
  /** Страница с описанием, её же показываем человеку как источник. */
  site: string;
  /** exact: валюты, которые компания использует, к ним цена нужна поточнее. */
  load: (codes: string[], main: string, exact: string[]) => Promise<Prices>;
  /** Курсы за прошлые дни: сколько основной валюты стоила единица. Не умеет: операции задним числом ждут курса от человека. */
  past?: (codes: string[], main: string, from: string, to: string) => Promise<{ date: string; code: string; rate: number }[]>;
}

async function fetchText(url: string): Promise<string> {
  const r = await sendHttp({ method: 'GET', url, headers: {} });
  if (r.status === 429) throw bad('Поставщик просит обращаться реже');
  if (r.status !== 200) throw bad(tr('Поставщик ответил ошибкой {status}', { status: r.status }));
  return r.text;
}
function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    throw bad('Ответ поставщика не удалось прочитать');
  }
}


/**
 * Документация: https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html
 * Сколько валюты дают за евро, раз в рабочий день около 16:00 CET. Валют около тридцати, остальные берутся из следующего источника набора.
 */
export function parseEcb(xml: string): Prices {
  const asOf = /time=['"](\d{4}-\d\d-\d\d)['"]/.exec(xml)?.[1] ?? null;
  const prices: Prices['prices'] = {};
  for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) prices[m[1]] = { rate: 1 / Number(m[2]), asOf };
  if (!Object.keys(prices).length) throw bad('В ответе Европейского центрального банка нет курсов');
  return { in: 'EUR', prices };
}

const askFrankfurter = (path: string) => sendHttp({ method: 'GET', url: `https://api.frankfurter.dev/v2/${path}`, headers: {} });
/** Сколько отдельных запросов делаем за раз, если валют в ходу очень много. */
const EXACT = 40;
/** Половина последнего знака, до которого Frankfurter округляет ответ: https://frankfurter.dev/methodology/, раздел Base Derivation and Rounding. */
const rounding = (rate: number): number => (rate <= 1 ? 0.5 * 10 ** (Math.floor(Math.log10(rate)) - 4) : rate <= 20 ? 5e-5 : rate <= 80 ? 5e-4 : rate <= 5000 ? 5e-3 : 0.5);
/**
 * Документация: https://frankfurter.dev и https://frankfurter.dev/llms.txt. Ключа и квот нет, коммерческое использование разрешено.
 * Один запрос отдаёт все валюты: сколько их стоит единица основной. Ответ округлён, и обратная цена отличается от точной меньше чем на 0,01 %.
 * Валюты в ходу спрашиваем ещё и по одной, но только те, у которых встречная цена округлена меньше: 1 BTC = 14382950 JPY точнее, чем 1 JPY = 0,000000069527 BTC.
 */
export async function loadFrankfurter(codes: string[], main: string, exact: string[], get: (path: string) => Promise<{ status: number; text: string }>): Promise<Prices> {
  const all = await get(`rates?base=${main}`);
  if (all.status === 422 || all.status === 404) throw bad(tr('источник не знает основную валюту {main}', { main }));
  if (all.status === 429) throw bad('Поставщик просит обращаться реже');
  if (all.status !== 200) throw bad(tr('Поставщик ответил ошибкой {status}', { status: all.status }));
  const wanted = new Set(codes);
  const day = (x: any) => (typeof x?.date === 'string' ? x.date.slice(0, 10) : null);
  const prices: Prices['prices'] = {};
  const list = parseJson(all.text);
  if (!Array.isArray(list)) throw bad('Ответ поставщика не удалось прочитать');
  for (const x of list) if (wanted.has(x?.quote) && x.quote !== main && Number(x.rate) > 0) prices[x.quote] = { rate: 1 / Number(x.rate), asOf: day(x) };
  const finer = exact.filter((c) => prices[c] && rounding(prices[c].rate) / prices[c].rate < rounding(1 / prices[c].rate) * prices[c].rate).slice(0, EXACT);
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let code = finer.pop(); code; code = finer.pop()) {
      // Уточнение не пришло: остаётся цена из общего ответа.
      const one = await get(`rates?base=${code}&quotes=${main}`).catch(() => null);
      const found = one?.status === 200 ? parseJson(one.text)?.[0] : null;
      if (found?.quote === main && Number(found.rate) > 0) prices[code] = { rate: Number(found.rate), asOf: day(found) };
    }
  }));
  return { in: main, prices };
}

/** Тот же поставщик за прошлые дни, у него есть каждый день, включая выходные: https://frankfurter.dev/llms.txt, пример с from и to. */
export async function pastFrankfurter(codes: string[], main: string, from: string, to: string, get: (path: string) => Promise<{ status: number; text: string }>): Promise<{ date: string; code: string; rate: number }[]> {
  const ask = async (base: string, quotes: string[]): Promise<{ date: string; code: string; rate: number }[]> => {
    const r = await get(`rates?base=${base}&quotes=${quotes.join(',')}&from=${from}&to=${to}`);
    // Одна незнакомая валюта отменяет весь ответ: называет её и ждёт запроса без неё.
    const strange = r.status === 422 ? quotes.find((c) => r.text.includes(`: ${c}"`)) : undefined;
    if (strange) return quotes.length > 1 ? ask(base, quotes.filter((c) => c !== strange)) : [];
    if (r.status === 429) throw bad('Поставщик просит обращаться реже');
    if (r.status !== 200) throw bad(tr('Поставщик ответил ошибкой {status}', { status: r.status }));
    const list = parseJson(r.text);
    if (!Array.isArray(list)) throw bad('Ответ поставщика не удалось прочитать');
    return list.flatMap((x) => (quotes.includes(x?.quote) && typeof x.date === 'string' && Number(x.rate) > 0 ? [{ date: x.date.slice(0, 10), code: x.quote, rate: Number(x.rate) }] : []));
  };
  const all = (await ask(main, codes)).map((x) => ({ ...x, rate: 1 / x.rate }));
  const finer = [...new Map(all.map((x) => [x.code, x.rate]))].filter(([, rate]) => rounding(rate) / rate < rounding(1 / rate) * rate).slice(0, EXACT).map(([code]) => code);
  for (const code of finer) {
    const exact = new Map((await ask(code, [main]).catch(() => [])).map((x) => [x.date, x.rate]));
    for (const x of all) if (x.code === code) x.rate = exact.get(x.date) ?? x.rate;
  }
  return all;
}

/** Отдельным объектом, чтобы тесты могли подменить поставщика. */
export const providers: Record<string, Provider> = live({
  frankfurter: {
    name: 'Центробанки мира, среднее', site: 'https://frankfurter.dev',
    about: 'Почти все валюты мира, 35 криптовалют и металлы, обновляется несколько раз в день',
    load: (codes, main, exact) => loadFrankfurter(codes, main, exact, askFrankfurter),
    past: (codes, main, from, to) => pastFrankfurter(codes, main, from, to, askFrankfurter),
  },

  ecb: {
    name: 'Европейский центральный банк', site: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html',
    about: 'Справочный курс к евро, около 30 валют, раз в рабочий день. Криптовалют нет',
    load: async () => parseEcb(await fetchText('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml')),
  },
});
/** Свой источник знает цену одной пары. */
const custom = (db: Db, s: Source): Pick<Provider, 'name' | 'load'> => ({
  name: s.name,
  load: async () => {
    const r = await askSource(db, s);
    if (r.value === null) throw bad(r.problem!);
    return { in: s.quote, prices: { [s.base]: { rate: r.value, asOf: companyToday() } } };
  },
});

/**
 * Последние ответы. В одном наборе рядом стоят источники с разным сроком: биржу спрашивают раз в минуту, а центробанк раз в час.
 * После ошибки тоже ждём, но не дольше 15 минут.
 */
const answers = new Map<string, { at: number; answer: Prices | null; error: unknown }>();
async function ask(key: string, minutes: number, force: boolean, load: () => Promise<Prices>): Promise<{ answer: Prices; at: number }> {
  const old = answers.get(key);
  // Полминуты запаса: очередь срабатывает не секунда в секунду.
  const wait = (old?.answer ? minutes : Math.min(15, minutes)) * 60_000 - 30_000;
  let now = old;
  if (!old || force || Date.now() - old.at >= wait) {
    now = await load().then((answer) => ({ at: Date.now(), answer, error: null }), (error) => ({ at: Date.now(), answer: null, error }));
    if (answers.size > 500) answers.clear();
    answers.set(key, now);
  }
  if (!now!.answer) throw now!.error;
  return { answer: now!.answer, at: now!.at };
}

/** Во сколько раз курс может измениться за одно обновление. Больше: нужно решение человека. */
/** times: ответ компании «Во сколько раз должен измениться курс, чтобы система переспросила?». null: не переспрашивать. */
export const isJump = (before: number | null | undefined, next: number, times: number | null): boolean => !!before && times !== null && (next / before > times || before / next > times);

export interface UpdateResult {
  changed: string[];
  /** Ждут подтверждения. */
  doubts: string[];
  /** Источники не знают эти валюты. */
  unknown: string[];
  error: string | null;
}

/** Обновляет один набор. Запросы идут вне транзакции: медленный поставщик никого не задерживает. force: спросить всех, не дожидаясь срока. */
export async function updateSet(sql: Sql, setId: string, force = true): Promise<UpdateResult> {
  const main = mainCurrency();
  if (!main) throw bad('Сначала выберите основную валюту');
  const [set] = await sql<{ sources: string[]; every_minutes: number }[]>`select sources, every_minutes from rate_sets where id = ${setId} and archived_at is null`;
  if (!set) throw missing('Такого набора курсов нет');
  if (!set.sources.length) throw bad('У этого набора нет источника: курсы в нём вводят вручную');
  const used = await markUsed(sql);
  // Доля от другой валюты считается сама, спрашивать её не у кого.
  const codes = (await sql<{ code: string }[]>`select code from currencies c where archived_at is null and code <> ${main}
    and (select base from currency_pegs p where p.code = c.code order by at desc limit 1) is null order by position, code`).map((c) => c.code);

  const problems: string[] = [];
  const found = new Map<string, { rate: number; asOf: string | null; source: string; at: Date }>();
  const seen = new Set<string>();
  const customs = new Map((await loadSources(sql, set.sources)).map((s) => [s.id, s]));
  let every = 1440;
  for (const id of set.sources) {
    const mine = customs.get(id);
    const p = mine ? custom(sql, mine) : providers[id];
    if (!p) continue;
    const minutes = mine?.everyMinutes ?? set.every_minutes;
    every = Math.min(every, minutes);
    // Следующий источник нужен, только если предыдущие не ответили или чего-то не знают.
    const left = codes.filter((c) => !found.has(c));
    if (mine ? !left.includes(mine.base) && !left.includes(mine.quote) : !left.length) continue;
    try {
      const { answer, at } = await ask(JSON.stringify([setId, id, main, mine ?? left]), minutes, force, () => p.load(left, main, left.filter((c) => used.has(c))));
      // Цены поставщика в его валюте. Сколько она стоит в основной: из этого же ответа, из прошлых источников или по действующему курсу.
      const own = answer.prices[main]?.rate;
      const unit = answer.in === main ? 1 : own ? 1 / own : (found.get(answer.in)?.rate ?? findRate(rateBook(), answer.in, main, setId));
      if (!unit || !Number.isFinite(unit)) throw bad(tr('нет курса {in} к {main}, поэтому цены не пересчитать', { in: answer.in, main }));
      for (const code of codes) {
        if (found.has(code)) continue;
        const price = code === answer.in ? { rate: 1, asOf: Object.values(answer.prices)[0]?.asOf ?? null } : answer.prices[code];
        if (!price) continue;
        seen.add(code);
        const rate = Number((price.rate * unit).toPrecision(12));
        if (Number.isFinite(rate) && rate > 0) found.set(code, { rate, asOf: price.asOf, source: id, at: new Date(at) });
        else problems.push(tr('{name}: у {code} пришёл невозможный курс', { name: p.name, code }));
      }
    } catch (e) {
      if (!(e instanceof AppError)) console.error(tr('Курсы {id}:', { id }), e);
      problems.push(`${p.name}: ${e instanceof AppError ? e.message : tr('не удалось получить курсы')}`);
    }
  }

  const error = problems.length ? problems.join('. ') : null;
  // Применение настройки и выбор основной валюты запирают те же таблицы. Помешали друг другу: ответ поставщика уже получен, записываем его ещё раз.
  return (await atomic(sql, async (tx) => {
    const [now] = await tx<{ sources: string[] }[]>`select sources from rate_sets where id = ${setId} and archived_at is null for update`;
    const [setting] = await tx<{ value: string }[]>`select value from settings where key = 'currency' for share`;
    // Пока ждали ответа, настройки могли измениться: такие курсы уже ни к чему.
    if (!now || setting?.value !== main || now.sources.join() !== set.sources.join()) throw conflict('Настройки набора изменились, обновите курсы ещё раз');
    const out: UpdateResult = { changed: [], doubts: [], unknown: codes.filter((c) => !seen.has(c)), error };
    const last = new Map((await tx<{ code: string; rate: number | null; source: string | null }[]>`select c.code, q.rate, q.source from currencies c
      cross join lateral (select rate, source from rates where set_id = ${setId} and code = c.code order by at desc limit 1) q`).map((r) => [r.code, r]));
    const times = await choiceOf(tx, 'rateJump');
    // Валют бывает двести, поэтому пишем пачками, а не по одной.
    const [doubts, same, fresh]: [string, NonNullable<ReturnType<typeof found.get>>][][] = [[], [], []];
    for (const [code, x] of found) (isJump(last.get(code)?.rate, x.rate, times) ? doubts : last.get(code)?.rate === x.rate && last.get(code)?.source === x.source ? same : fresh).push([code, x]);
    await tx`delete from rate_doubts where set_id = ${setId} and code = any(${[...same, ...fresh].map(([code]) => code)})`;
    for (const [code, x] of doubts) {
      await tx`insert into rate_doubts (set_id, code, rate, old_rate, source, as_of) values (${setId}, ${code}, ${x.rate}, ${last.get(code)!.rate}, ${x.source}, ${x.asOf})
        on conflict (set_id, code) do update set rate = excluded.rate, old_rate = excluded.old_rate, source = excluded.source, as_of = excluded.as_of, at = now()`;
    }
    if (same.length) {
      await tx`update rates r set checked_at = x.checked, as_of = x.day from (select * from unnest(${same.map(([c]) => c)}::text[], ${same.map(([, x]) => x.at.toISOString())}::timestamptz[], ${same.map(([, x]) => x.asOf)}::date[]) t(code, checked, day)) x
        where r.set_id = ${setId} and r.code = x.code and r.at = (select max(at) from rates where set_id = ${setId} and code = x.code)`;
    }
    if (fresh.length) {
      await tx`insert into rates (set_id, code, rate, at, source, as_of, checked_at) select ${setId}, code, rate, clock_timestamp(), source, day, checked
        from unnest(${fresh.map(([c]) => c)}::text[], ${fresh.map(([, x]) => String(x.rate))}::numeric[], ${fresh.map(([, x]) => x.source)}::text[], ${fresh.map(([, x]) => x.asOf)}::date[], ${fresh.map(([, x]) => x.at.toISOString())}::timestamptz[]) t(code, rate, source, day, checked)`;
    }
    out.doubts = doubts.map(([code]) => code);
    out.changed = fresh.map(([code]) => code);
    const pause = error ? Math.min(15, every) : every;
    await tx`update rate_sets set error = ${error}, updated_at = case when ${found.size > 0} then now() else updated_at end, next_at = now() + make_interval(mins => ${pause}) where id = ${setId}`;
    // Возраст курса живёт в памяти вместе с курсом, поэтому перечитываем и тогда, когда числа прежние.
    if (found.size) await ratesChanged(tx);
    await changed(tx);
    return out;
  })) as UpdateResult;
}

const busy = new Map<string, Promise<void>>();
/** Дождаться начатых обновлений: нужно тестам. */
export const ratesIdle = async (): Promise<void> => void (await Promise.all(busy.values()));
/** Запускает наборы, которым пора, и сразу отпускает очередь событий. */
export async function ratesTick(sql: Sql): Promise<void> {
  // Пробная копия живёт с теми курсами, с которыми её создали: спрашивать новые ей негде.
  if (config.sandbox || !mainCurrency()) return;
  await staleTick(sql);
  // Срок сдвигается сразу: второй сервер не возьмёт тот же набор, а упавший посередине попробует ещё раз через 5 минут.
  const due = await sql<{ id: string }[]>`update rate_sets set next_at = now() + interval '5 minutes' where id in
    (select id from rate_sets where archived_at is null and sources <> '{}' and next_at <= now() for update skip locked) returning id`;
  for (const { id } of due) {
    if (busy.has(id)) continue;
    busy.set(id, updateSet(sql, id, false).then(() => catchUp(sql)).catch((e) => { if (!(e instanceof AppError)) console.error(tr('Обновление курсов:'), e); }).finally(() => busy.delete(id)));
  }
}

let looked = 0;
/** Один раз говорит финансистам, что курс валюты, которая в ходу, стал старше разрешённого. Курс ожил: можно предупредить снова. */
export async function staleTick(sql: Sql, force = false): Promise<void> {
  if (!force && Date.now() - looked < 60_000) return;
  looked = Date.now();
  const main = mainCurrency();
  if (!main) return;
  const look = async (db: Db, lock = false) => {
    const [set] = await db<{ id: string; told: string[] }[]>`select id, stale_told as told from rate_sets where key = 'main' ${lock ? db`for update` : db``}`;
    const list = (await db<{ code: string }[]>`select code from currencies where used and archived_at is null and code <> ${main} order by position, code`).map((c) => c.code);
    const old = list.map((code) => ({ code, ...rateAtNow(code, main) })).filter((x) => x.old);
    return { set, old, fresh: old.filter((x) => !set.told.includes(x.code)), moved: old.length !== set.told.length || old.some((x) => !set.told.includes(x.code)) };
  };
  if (!(await look(sql)).moved) return;
  await sql.begin(async (tx) => {
    const { set, old, fresh } = await look(tx, true);
    await tx`update rate_sets set stale_told = ${old.map((x) => x.code)} where id = ${set.id}`;
    if (!fresh.length) return;
    const people = [...new Set([...(await holders(tx, 'finance_operate')), ...(await holders(tx, 'finance_settings'))])];
    await notify(tx, people, phrase('Курс {codes} не обновляли {n} {n|час|часа|часов}. Проверьте источники или введите курс вручную', { codes: fresh.map((x) => x.code).join(', '), n: Math.floor(Math.max(...fresh.map((x) => x.hours!))) }), '/finance/rates');
  });
}

/** Действующий курс набора: свой или по наценке. */
export const currentRate = (setId: string, code: string): number | null => rateBook().rates[setId]?.[code] ?? null;
export async function writeRate(tx: Db, o: { setId: string; code: string; rate: number | null; date?: string; userId: string | null }): Promise<void> {
  const d = o.date ? await dayOf(tx, o.date) : null;
  if (d && o.date! > d.today) throw bad('Курс на будущую дату не вводится', { date: 'Дата ещё не наступила' });
  // Курс за прошлый день ложится после уже записанных в тот день.
  const at = d && o.date! < d.today
    ? tx`(select least(${d.end}::timestamptz, greatest(${d.noon}::timestamptz, max(at) + interval '1 millisecond')) from rates where set_id = ${o.setId} and code = ${o.code} and at >= ${d.start} and at < ${d.end})`
    : tx`clock_timestamp()`;
  await tx`insert into rates (set_id, code, rate, at, created_by) values (${o.setId}, ${o.code}, ${o.rate}, ${at}, ${o.userId})`;
}
