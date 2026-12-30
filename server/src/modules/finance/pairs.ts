// Любая пара валют: пересчёт на сегодня и на дату, как менялся курс, избранные пары сотрудника.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { read } from '../../core/read.ts';
import { tr } from '@crm/shared/i18n';
import { convertMinor, mainCurrency } from '@crm/shared/money';
import { me, need } from '../../core/access.ts';
import { bad, missing } from '../../core/errors.ts';
import { rateAt, rateAtNow, rateBook } from '../../core/rates.ts';
import type { Db } from '../../db.ts';
import { amountText, code, day, LOOK, minor } from './common.ts';
import { providers } from './providers.ts';

interface Point {
  t: number;
  rate: number;
  source: string | null;
  author: string | null;
  /** Введён в самом наборе, а не взят от старшего. */
  own?: boolean;
}
interface Peg {
  t: number;
  base: string | null;
  rate: number | null;
}
const DAY = 86_400_000;

/** Цены нескольких валют в основной за период. Действует самый близкий к набору введённый курс, остальные с наценкой. */
async function series(db: Db, codes: string[], setId: string, from: number, to: number): Promise<Map<string, Point[]>> {
  const main = mainCurrency();
  const sets = await db<{ id: string; parent_id: string | null; markup: number }[]>`select id, parent_id, markup from rate_sets`;
  const chain: { id: string; k: number }[] = [];
  let k = 1;
  for (let s = sets.find((x) => x.id === setId); s && chain.length < 20; s = sets.find((x) => x.id === s!.parent_id)) {
    chain.push({ id: s.id, k });
    k *= 1 + s.markup / 100;
  }
  if (!chain.length) throw missing('Такого набора курсов нет');
  // Доля тянет за собой валюту, от которой считается.
  const pegs = new Map<string, Peg[]>();
  const wanted = new Set(codes.filter((c) => c !== main));
  for (const c of wanted) {
    const list = await db<{ at: Date; base: string | null; rate: number | null }[]>`select at, base, rate from currency_pegs where code = ${c} order by at`;
    if (!list.length) continue;
    pegs.set(c, list.map((p) => ({ t: p.at.getTime(), base: p.base, rate: p.rate })));
    for (const p of list) if (p.base && p.base !== main) wanted.add(p.base);
  }
  const [start, end] = [new Date(from), new Date(to)];
  const quotes = await db<{ set_id: string; code: string; rate: number | null; at: Date; source: string | null; author: string | null }[]>`
    select r.set_id, r.code, r.rate, r.at, r.source, u.name as author from unnest(${chain.map((c) => c.id)}::uuid[]) s(id) cross join unnest(${[...wanted]}::text[]) c(code)
      cross join lateral (select * from rates r where r.set_id = s.id and r.code = c.code and r.at <= ${end} and r.at >= coalesce((select max(x.at) from rates x where x.set_id = s.id and x.code = c.code and x.at <= ${start}), '-infinity')) r
      left join users u on u.id = r.created_by order by r.at, r.set_id`;
  const plain = new Map<string, Point[]>();
  const root = new Map<string, Point[]>();
  for (const c of wanted) {
    const last = new Map<string, number | null>();
    const [out, base]: [Point[], Point[]] = [[], []];
    for (const x of quotes) {
      if (x.code !== c) continue;
      last.set(x.set_id, x.rate);
      const found = chain.find((s) => last.get(s.id) != null);
      const rate = found && last.get(found.id)! * found.k;
      const point = { t: x.at.getTime(), source: x.source ? (providers[x.source]?.name ?? null) : null, author: x.author, own: found?.id !== chain.at(-1)!.id };
      if (rate && rate !== out.at(-1)?.rate) out.push({ ...point, rate });
      if (x.set_id === chain.at(-1)!.id && x.rate) base.push({ ...point, rate: x.rate });
    }
    plain.set(c, out);
    root.set(c, base);
  }
  const at = (points: Point[], t: number) => points.findLast((p) => p.t <= t);
  /** Цена валюты с учётом доли. Курс, введённый в самом дочернем наборе, важнее доли, как и при обычном расчёте. */
  const priced = (c: string, list: Map<string, Point[]>, scale: number, path: string[]): Point[] => {
    const own = list.get(c) ?? [];
    const history = pegs.get(c);
    if (!history || path.includes(c)) return own;
    const bases = new Map([...new Set(history.map((p) => p.base))].filter((b): b is string => !!b && b !== main).map((b) => [b, priced(b, root, 1, [...path, c])]));
    const times = [...new Set([...own.map((p) => p.t), ...history.map((p) => p.t), ...[...bases.values()].flat().map((p) => p.t)])].sort((a, b) => a - b);
    const out: Point[] = [];
    for (const t of times) {
      const mine = at(own, t);
      const peg = mine?.own ? undefined : history.findLast((p) => p.t <= t);
      const base = !peg?.base ? null : peg.base === main ? { rate: 1 } : at(bases.get(peg.base)!, t);
      const rate = peg?.base ? base && base.rate * peg.rate! * scale : mine?.rate;
      if (rate && rate !== out.at(-1)?.rate) out.push({ t, rate, source: peg?.base ? tr('Доля от {base}', { base: peg.base }) : (mine?.source ?? null), author: peg?.base ? null : (mine?.author ?? null) });
    }
    return out;
  };
  return new Map(codes.map((c) => [c, c === main ? [{ t: 0, rate: 1, source: null, author: null }] : priced(c, plain, chain.at(-1)!.k, [])]));
}
/** Сколько quote стоил base: точка на каждое изменение любой из двух цен. */
function cross(a: Point[], b: Point[], from: number): Point[] {
  const out: Point[] = [];
  for (const t of [...new Set([...a, ...b].map((p) => p.t))].sort((x, y) => x - y)) {
    const [x, y] = [a.findLast((p) => p.t <= t), b.findLast((p) => p.t <= t)];
    if (!x || !y) continue;
    const rate = Number((x.rate / y.rate).toPrecision(12));
    const by = x.t >= y.t ? x : y;
    if (rate !== out.at(-1)?.rate) out.push({ t: Math.max(t, 1), rate, source: by.source, author: by.author });
  }
  // Курс, который действовал до начала периода, становится первой точкой.
  const first = out.findLastIndex((p) => p.t <= from);
  return first > 0 ? out.slice(first) : out;
}
/** Для графика хватает последнего курса за день. */
const daily = (points: Point[], limit: number): Point[] => (points.length > limit ? points.filter((p, i) => Math.floor(p.t / DAY) !== Math.floor((points[i + 1]?.t ?? Infinity) / DAY)) : points);
const toView = (p: Point) => ({ at: new Date(p.t).toISOString(), rate: p.rate, source: p.source && tr(p.source), author: p.author });

const mainSet = async (db: Db): Promise<string> => (await db<{ id: string }[]>`select id from rate_sets where key = 'main'`)[0].id;
const pair = z.object({ from: code, to: code }).refine((p) => p.from !== p.to, 'Выберите две разные валюты');
const pairList = z.string().max(2000).transform((v, ctx) => {
  const out = v.split(',').filter(Boolean).map((x) => pair.safeParse({ from: x.split('-')[0], to: x.split('-')[1] }));
  if (out.length > 50 || out.some((x) => !x.success)) {
    ctx.addIssue({ code: 'custom', message: 'Пары пишутся так: EUR-USD,USD-JPY, не больше 50' });
    return z.NEVER;
  }
  return out.map((x) => x.data!);
});

export default async function pairs(app: FastifyInstance) {
  const { sql } = app;

  /** Как менялся курс: одной валюты к основной (code) или любой пары (from, to). */
  app.get('/finance/rates/history', async (req) => {
    need(req, ...LOOK);
    const q = read(z.object({ setId: z.guid().optional(), code: code.optional(), base: code.optional(), quote: code.optional(), from: day, to: day }), req.query);
    const main = mainCurrency();
    const [a, b] = [q.base ?? q.code, q.quote ?? main];
    if (!a || !b) throw bad('Выберите валюты');
    const [from, to] = [Date.parse(q.from), Math.min(Date.now(), Date.parse(q.to) + DAY)];
    if (from > to) throw bad('Начало периода позже конца');
    const setId = q.setId ?? (await mainSet(sql));
    const found = await series(sql, [a, b], setId, from, to);
    // Как в findRate: в паре без основной валюты наценка считается один раз, вторая валюта идёт по курсу старшего набора.
    const parent = a !== main && b !== main ? rateBook().sets.find((s) => s.id === setId)?.parent : null;
    const second = parent ? await series(sql, [b], parent, from, to) : found;
    return { points: daily(cross(found.get(a)!, second.get(b)!, from), 400).map(toView) };
  });

  /** Калькулятор и подсказки. Сумма в основных единицах, ответ в минимальных. */
  app.post('/finance/convert', async (req) => {
    me(req);
    const b = read(z.object({ amount: amountText, from: code, to: code, set: z.string().max(60).nullish(), date: day.nullish() }), req.body);
    const amount = minor(b.amount, b.from, 'amount', { zero: true });
    const r = b.date ? await rateAt(sql, b.from, b.to, b.date, b.set) : rateAtNow(b.from, b.to, b.set);
    if (!r.rate) throw bad(b.date ? tr('Нет курса {from} к {to} на эту дату', { from: b.from, to: b.to }) : tr('Нет курса {from} к {to}', { from: b.from, to: b.to }));
    return { amount: convertMinor(amount, b.from, b.to, r.rate), rate: r.rate, hours: r.hours, old: r.old };
  });

  /** Избранные пары того, кто спрашивает, или перечисленные в list: так их показывает блок в разделе. Курсы видит каждый сотрудник, как и в /rates. */
  app.get('/finance/pairs', async (req) => {
    const u = me(req);
    const { list } = read(z.object({ list: pairList.optional() }), req.query);
    const mine = list ?? (await sql<{ from: string; to: string }[]>`select base as from, quote as to from rate_pairs where user_id = ${u.id} order by position`);
    const known = mine.filter((p) => code.safeParse(p.from).success && code.safeParse(p.to).success);
    if (!known.length || !rateBook().main) return { pairs: [] };
    const now = Date.now();
    const since = now - 30 * DAY;
    const prices = await series(sql, [...new Set(known.flatMap((p) => [p.from, p.to]))], await mainSet(sql), since, now);
    return {
      pairs: known.map(({ from, to }) => {
        const r = rateAtNow(from, to);
        const points = cross(prices.get(from)!, prices.get(to)!, since);
        const before = points.findLast((p) => p.t <= now - DAY)?.rate ?? null;
        return { from, to, rate: r.rate, hours: r.hours, old: r.old, day: r.rate && before ? r.rate / before - 1 : null, points: daily(points, 40).map((p) => ({ at: new Date(Math.max(p.t, since)).toISOString(), rate: p.rate })) };
      }),
    };
  });
  app.put('/finance/pairs', async (req) => {
    const u = me(req);
    const { pairs: list } = read(z.object({ pairs: z.array(pair).max(20, 'Не больше 20 пар') }), req.body);
    await sql.begin(async (tx) => {
      await tx`select 1 from users where id = ${u.id} for no key update`;
      await tx`delete from rate_pairs where user_id = ${u.id}`;
      const rows = [...new Map(list.map((p) => [`${p.from}-${p.to}`, p])).values()].map((p, position) => ({ user_id: u.id, base: p.from, quote: p.to, position }));
      if (rows.length) await tx`insert into rate_pairs ${tx(rows)}`;
    });
    return { ok: true };
  });
}
