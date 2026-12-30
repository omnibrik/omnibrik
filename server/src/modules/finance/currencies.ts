// Валюты, основная валюта, наборы курсов и ручной ввод. История и пары в pairs.ts.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { read } from '../../core/read.ts';
import { catalogItem, catalogName } from '@crm/shared/currencies';
import { parseNumber } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { isCurrency, mainCurrency, SHORT_LIST } from '@crm/shared/money';
import { can, companiesOf, isAdmin } from '@crm/shared/rights';
import { need, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { fillMain } from '../../core/ledger.ts';
import { rateAtNow, rateBook, rateOn, rateRules, ratesChanged, refreshMoney } from '../../core/rates.ts';
import type { Db, Sql } from '../../db.ts';
import { changed, code, day, idParam, LOOK, needMain, title } from './common.ts';
import { chooseMain, countPast } from './main-currency.ts';
import { askPast, keepPast, unrated } from './past.ts';
import { currentRate, isJump, providers, updateSet, writeRate } from './providers.ts';
import { loadSources } from './sources.ts';
import { markUsed, usedWhere } from './used.ts';

const digits = z.number().int().min(0, 'От 0 до 8').max(8, 'От 0 до 8');
const codeParam = z.object({ code: z.string().trim().toUpperCase().max(10) });
const newCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/, 'От 2 до 10 латинских букв и цифр, например USDC');
const symbol = z.string().trim().max(6, 'Не длиннее 6 символов');
const rateText = z.union([z.string().max(40), z.number()]).transform((v, ctx) => {
  const n = typeof v === 'number' ? v : parseNumber(v);
  if (n !== null && Number.isFinite(n) && n > 0 && n < 1e15) return n;
  ctx.addIssue({ code: 'custom', message: 'Курс это число больше нуля' });
  return z.NEVER;
});
const pegBody = z.object({ base: code, rate: rateText });
/** Валюта, которая есть в системе или в каталоге. */
const known = z.string().trim().toUpperCase().refine((c) => isCurrency(c) || !!catalogItem(c), 'Такой валюты нет ни в списке, ни в каталоге');

/** Источники могут уже знать новую валюту: пусть курс появится сразу, а не через час. */
const askNow = (tx: Db) => tx`update rate_sets set next_at = now() where sources <> '{}' and archived_at is null`;
/** Включает валюты из каталога: новые добавляет, архивные возвращает. Отдаёт коды, которых раньше не было. */
async function enable(tx: Db, codes: string[]): Promise<string[]> {
  const list = [...new Set(codes)].map((c) => catalogItem(c)).filter((c) => !!c);
  const made = await tx<{ code: string }[]>`insert into currencies (code, name, symbol, digits, position)
    select x.code, null, x.symbol, x.digits, coalesce((select max(position) from currencies), 0) + x.i from unnest(${list.map((c) => c.code)}::text[], ${list.map((c) => c.symbol)}::text[], ${list.map((c) => c.digits)}::int[]) with ordinality x(code, symbol, digits, i)
    on conflict (code) do update set archived_at = null where currencies.archived_at is not null returning code`;
  if (made.length) await askNow(tx);
  return made.map((c) => c.code);
}
/** Доля от другой валюты. По кругу считать нельзя: курса не получилось бы ни у одной. */
async function setPeg(tx: Db, c: string, peg: { base: string; rate: number } | null, userId: string): Promise<void> {
  await tx`select pg_advisory_xact_lock(715053)`;
  const pegs = await tx<{ code: string; base: string | null; rate: number | null }[]>`select distinct on (code) code, base, rate from currency_pegs order by code, at desc`;
  const now = pegs.find((p) => p.code === c);
  if ((now?.base ?? null) === (peg?.base ?? null) && (now?.rate ?? null) === (peg?.rate ?? null)) return;
  if (peg && c === mainCurrency()) throw bad('Курс основной валюты всегда 1');
  for (let at = peg?.base, n = 0; at && n < 50; at = pegs.find((p) => p.code === at)?.base ?? undefined, n++) if (at === c) throw bad('Валюты считаются друг от друга по кругу', { peg: 'Выберите другую валюту' });
  await tx`insert into currency_pegs (code, at, base, rate, created_by) values (${c}, clock_timestamp(), ${peg?.base ?? null}, ${peg?.rate ?? null}, ${userId})`;
}
const pegsNow = (db: Db) => db<{ code: string; base: string; rate: number }[]>`select * from (select distinct on (code) code, base, rate from currency_pegs order by code, at desc) p where base is not null`;

export default async function currencies(app: FastifyInstance) {
  const { sql } = app;
  /** Следующий запрос того же человека уже опирается на новый список и не должен ждать очереди событий. */
  const reload = () => refreshMoney(sql);

  // ——— Валюты ———

  app.get('/finance/currencies', async (req) => {
    need(req, 'finance_settings');
    await markUsed(sql);
    const list = await sql`select code, name, symbol, digits, used, archived_at from currencies order by archived_at nulls first, used desc, position, code`;
    const pegs = new Map((await pegsNow(sql)).map((p) => [p.code, { base: p.base, rate: p.rate }]));
    return list.map((c) => ({
      code: c.code, name: c.name ?? catalogName(c.code), own: c.name !== null, custom: !catalogItem(c.code), symbol: c.symbol, digits: c.digits, archived: !!c.archived_at, main: c.code === mainCurrency(), used: c.used, peg: pegs.get(c.code) ?? null,
    }));
  });
  /** Где валюта встречается: от этого зависит, можно ли сменить точность и убрать её. */
  app.get('/finance/currencies/:code', async (req) => {
    need(req, 'finance_settings');
    const { code: c } = read(codeParam, req.params);
    return { used: await usedWhere(sql, c), sums: !!(await usedWhere(sql, c, false)) };
  });
  /** codes: сразу несколько валют из каталога. Иначе одна, в том числе своя, например баллы. */
  app.post('/finance/currencies', async (req) => {
    const u = need(req, 'finance_settings');
    if (Array.isArray((req.body as { codes?: unknown } | null)?.codes)) {
      const { codes } = read(z.object({ codes: z.array(newCode.refine((c) => !!catalogItem(c), 'Этой валюты нет в каталоге. Добавьте её как свою')).min(1, 'Выберите хотя бы одну валюту').max(400) }), req.body);
      const added = (await sql.begin(async (tx) => {
        const made = await enable(tx, codes);
        if (!made.length) return made;
        await audit(tx, { userId: u.id, action: 'create', entity: 'currency', title: made.length > 10 ? `${made.slice(0, 10).join(', ')}…` : made.join(', '), data: { codes: made } });
        await ratesChanged(tx);
        await changed(tx, true);
        return made;
      })) as string[];
      await reload();
      return { ok: true, added };
    }
    const b = read(z.object({ code: newCode, name: title(60).nullish(), symbol: symbol.nullish(), digits: digits.nullish(), peg: pegBody.nullish() }), req.body);
    const from = catalogItem(b.code);
    if (!from && !b.name) throw bad('Напишите название', { name: 'Этой валюты нет в каталоге, поэтому нужно название' });
    await sql.begin(async (tx) => {
      const [old] = await tx`select archived_at from currencies where code = ${b.code} for update`;
      if (old) throw conflict(old.archived_at ? tr('Валюта {code} лежит в архиве. Верните её оттуда', { code: b.code }) : tr('Валюта {code} уже есть', { code: b.code }));
      await tx`insert into currencies (code, name, symbol, digits, position) select ${b.code}, ${b.name ?? null}, ${b.symbol ?? from?.symbol ?? ''}, ${b.digits ?? from?.digits ?? 2}, coalesce(max(position), 0) + 1 from currencies`;
      if (b.peg) await setPeg(tx, b.code, b.peg, u.id);
      await audit(tx, { userId: u.id, action: 'create', entity: 'currency', entityId: b.code, title: b.code, data: b });
      await askNow(tx);
      await ratesChanged(tx);
      await changed(tx, true);
    });
    await reload();
    return { ok: true };
  });
  app.patch('/finance/currencies/:code', async (req) => {
    const u = need(req, 'finance_settings');
    const { code: c } = read(codeParam, req.params);
    const b = read(z.object({ name: title(60).nullable().optional(), symbol: symbol.nullable().optional(), digits: digits.nullable().optional(), peg: pegBody.nullable().optional() }), req.body);
    if (b.name === null && !catalogItem(c)) throw bad('Напишите название', { name: 'Этой валюты нет в каталоге, поэтому нужно название' });
    await sql.begin(async (tx) => {
      const [old] = await tx`select name, symbol, digits from currencies where code = ${c} for update`;
      if (!old) throw missing('Такой валюты нет');
      const digits = b.digits === null ? (catalogItem(c)?.digits ?? 2) : (b.digits ?? old.digits);
      if (digits !== old.digits) {
        const where = await usedWhere(tx, c, false);
        if (where) throw conflict(tr('Точность не изменить: суммы в {n} уже есть {where}', { n: c, where }));
      }
      await tx`update currencies set ${tx({ name: b.name === undefined ? old.name : b.name, symbol: b.symbol ?? (b.symbol === null ? (catalogItem(c)?.symbol ?? '') : old.symbol), digits })} where code = ${c}`;
      if (b.peg !== undefined) await setPeg(tx, c, b.peg, u.id);
      await audit(tx, { userId: u.id, action: 'change', entity: 'currency', entityId: c, title: c, data: { before: old, after: b } });
      await ratesChanged(tx);
      await changed(tx, true);
    });
    await reload();
    return { ok: true };
  });
  for (const act of ['archive', 'restore'] as const) {
    app.post(`/finance/currencies/:code/${act}`, async (req) => {
      const u = need(req, 'finance_settings');
      const { code: c } = read(codeParam, req.params);
      await sql.begin(async (tx) => {
        const [old] = await tx`select archived_at from currencies where code = ${c} for update`;
        if (!old) throw missing('Такой валюты нет');
        if (act === 'archive') {
          if (c === mainCurrency()) throw conflict('Это основная валюта, в архив её не убрать');
          // Без валюты в списке её суммы нельзя правильно показать.
          const where = await usedWhere(tx, c);
          if (where) throw conflict(tr('Валюта нужна: она есть {where}', { where }));
          await tx`delete from rate_pairs where ${c} in (base, quote)`;
        }
        await tx`update currencies set archived_at = ${act === 'archive' ? tx`now()` : null} where code = ${c}`;
        if (act === 'restore') await askNow(tx);
        await audit(tx, { userId: u.id, action: act, entity: 'currency', entityId: c, title: c });
        await ratesChanged(tx);
        await changed(tx, true);
      });
      await reload();
      return { ok: true };
    });
  }

  /** Первый выбор возможен всегда, смена: пока нет операций и начислений (main-currency.ts). Выбрать можно любую из каталога, она включится сама. */
  app.put('/finance/main', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(z.object({ currency: known }), req.body);
    if (!isCurrency(b.currency)) {
      await sql.begin(async (tx) => {
        await enable(tx, [b.currency]);
        await ratesChanged(tx);
      });
      await reload();
    }
    // Деньги ходили и до выбора: курсы на те дни спрашиваем заранее, вне транзакции.
    const past = mainCurrency() ? [] : await askPast(sql as Sql, await unrated(sql, true), b.currency);
    await sql.begin(async (tx) => {
      const { before, same } = await chooseMain(tx, b.currency);
      if (same) return;
      await setPeg(tx, b.currency, null, u.id);
      if (!before) {
        await keepPast(tx, past);
        await countPast(tx, b.currency);
      }
      await askNow(tx);
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Основная валюта'), data: { before, after: b.currency } });
      await ratesChanged(tx);
      await changed(tx, true);
    });
    await reload();
    return { ok: true };
  });

  // ——— Старый курс ———

  app.get('/finance/rate-rules', async (req) => {
    need(req, ...LOOK);
    return rateRules();
  });
  app.put('/finance/rate-rules', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(z.object({ maxAgeHours: z.number().int('Целое число часов').min(1, 'Не меньше часа').max(8760, 'Не больше года').nullable(), block: z.boolean() }), req.body);
    await sql.begin(async (tx) => {
      await tx`insert into settings (key, value) values ('rates', ${tx.json(b)}) on conflict (key) do update set value = excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Старый курс'), data: { before: rateRules(), after: b } });
      await ratesChanged(tx);
      await changed(tx);
    });
    await reload();
    return { ok: true };
  });

  // ——— Наборы и курсы ———

  /** all: все включённые валюты. Без него, если их много, только те, что в ходу. */
  app.get('/finance/rates', async (req) => {
    const u = need(req, ...LOOK);
    const { all } = read(z.object({ all: z.string().optional() }), req.query);
    const book = rateBook();
    const every = await sql<{ code: string; used: boolean }[]>`select code, used from currencies where archived_at is null and code <> ${book.main ?? ''} order by used desc, position, code`;
    const list = (all || every.length <= SHORT_LIST ? every : every.filter((c) => c.used)).map((c) => c.code);
    const [sets, quotes, doubts, pegs] = await Promise.all([
      sql`select id, key, name, parent_id, markup, sources, every_minutes, updated_at, next_at, error, archived_at from rate_sets order by archived_at nulls first, position, name`,
      sql`select s.id as set_id, c.code, r.rate, r.at, r.source, r.as_of, r.checked_at, u.name as author from rate_sets s cross join unnest(${list}::text[]) c(code)
        cross join lateral (select * from rates where set_id = s.id and code = c.code order by at desc limit 1) r left join users u on u.id = r.created_by where s.archived_at is null`,
      sql`select set_id, code, rate, old_rate, source, as_of, at from rate_doubts order by at desc`,
      pegsNow(sql),
    ]);
    const live = sets.filter((s) => !s.archived_at);
    const mine = new Map((await sql`select id, name from rate_sources`).map((s) => [s.id as string, s.name as string]));
    const sourceName = (id: string): string => (providers[id] ? tr(providers[id].name) : (mine.get(id) ?? id));
    const own = new Map(quotes.filter((q) => q.rate !== null).map((q) => [`${q.set_id}:${q.code}`, q]));
    const cell = (setId: string, c: string) => {
      const rate = currentRate(setId, c);
      if (rate === null) return null;
      const age = rateAtNow(c, book.main!, setId);
      const peg = pegs.find((p) => p.code === c);
      // Курс по наценке берёт дату и источник у того набора, где он введён.
      let at = live.find((s) => s.id === setId);
      for (let i = 0; at && at.parent_id && !own.has(`${at.id}:${c}`) && i < 20; i++) at = live.find((s) => s.id === at!.parent_id);
      if (peg && !at?.parent_id) return { rate, own: at?.id === setId, at: null, checkedAt: null, asOf: null, source: null, author: null, hours: age.hours, stale: age.old, peg };
      const q = at && own.get(`${at.id}:${c}`);
      const asOfAge = q?.as_of && at?.sources.length ? (Date.now() - Date.parse(q.as_of)) / 86_400_000 : 0;
      return {
        rate, own: at?.id === setId, at: q?.at ?? null, checkedAt: q?.checked_at ?? q?.at ?? null, asOf: q?.as_of ?? null, source: q?.source ? sourceName(q.source) : null, author: q?.author ?? null, hours: age.hours, peg: null,
        // Выходные и праздники: центробанки молчат до пяти дней.
        stale: age.old || asOfAge > 6,
      };
    };
    return {
      main: book.main, currencies: list, hidden: every.length - list.length, rules: rateRules(),
      sets: sets.map((s) => ({ id: s.id, key: s.key, name: s.name, parentId: s.parent_id, markup: s.markup, sources: s.sources, everyMinutes: s.every_minutes, updatedAt: s.updated_at, nextAt: s.next_at, error: s.error, archived: !!s.archived_at })),
      cells: Object.fromEntries(live.map((s) => [s.id, Object.fromEntries(list.map((c) => [c, cell(s.id, c)]))])),
      doubts: doubts.map((d) => ({ setId: d.set_id, code: d.code, rate: d.rate, oldRate: d.old_rate, source: sourceName(d.source), asOf: d.as_of, at: d.at })),
      providers: [
        ...Object.entries(providers).map(([id, p]) => ({ id, name: tr(p.name), about: tr(p.about), site: p.site as string | null, own: false })),
        ...(await loadSources(sql)).map((s) => ({ id: s.id, name: s.name, about: tr('Свой источник: {base} к {quote}', s as never), site: null, own: true })),
      ],
      mayChange: can(u.access, 'finance_settings'), mayRate: await mayRate(u), jump: await choiceOf(sql, 'rateJump'),
    };
  });

  const setBody = z.object({
    name: title(60), parentId: z.guid().nullable(), markup: z.number().gt(-100, 'Наценка больше −100 %').max(1000, 'Не больше 1000 %'),
    sources: z.array(z.string().max(60)).max(6, 'Не больше 6 источников'), everyMinutes: z.number().int().min(10, 'Не чаще, чем раз в 10 минут').max(1440, 'Не реже раза в день'),
  });
  const checkSet = async (tx: Db, id: string | null, b: { parentId: string | null; sources: string[] }, was: string[] = []) => {
    if (b.parentId && b.sources.length) throw bad('Набор либо берёт курс из источника, либо считается от другого набора');
    // Наборы держим все сразу: иначе два человека одновременно замкнут их в круг.
    const all = await tx<{ id: string; parent_id: string | null; archived_at: Date | null }[]>`select id, parent_id, archived_at from rate_sets for update`;
    let at = b.parentId;
    if (at && !all.some((s) => s.id === at && !s.archived_at)) throw missing('Набора, от которого считать, нет');
    for (; at; at = all.find((s) => s.id === at)?.parent_id ?? null) if (at === id) throw bad('Наборы считаются друг от друга по кругу', { parentId: 'Выберите другой набор' });
    if (!b.sources.length || b.sources.join() === was.join()) return;
    const mine = await tx<{ id: string }[]>`select id from rate_sources where archived_at is null and id::text = any(${b.sources}) for share`;
    const wrong = b.sources.find((s) => !providers[s] && !mine.some((x) => x.id === s));
    if (wrong) throw bad(tr('Источника «{id}» нет. Готовые: {list}. Свои источники добавляют в «Финансы», «Курсы»', { id: wrong, list: Object.keys(providers).join(', ') }), { sources: 'Выберите из списка' });
    // Из базы, а не из памяти: валюту могли выбрать мгновение назад в другом процессе сервера.
    const [main] = await tx<{ value: string | null }[]>`select value from settings where key = 'currency'`;
    if (!main?.value) throw bad('Сначала выберите основную валюту: «Финансы», «Настройки»');
  };
  app.post('/finance/rate-sets', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(setBody.partial({ parentId: true, markup: true, sources: true, everyMinutes: true }), req.body);
    const s = { parentId: b.parentId ?? null, sources: b.sources ?? [], markup: b.parentId ? (b.markup ?? 0) : 0, every: b.everyMinutes ?? 60 };
    return sql.begin(async (tx) => {
      await checkSet(tx, null, s);
      const [same] = await tx`select 1 from rate_sets where archived_at is null and lower(name) = lower(${b.name})`;
      if (same) throw conflict('Набор с таким названием уже есть');
      const [r] = await tx<{ id: string }[]>`insert into rate_sets (name, parent_id, markup, sources, every_minutes, next_at, position)
        select ${b.name}, ${s.parentId}, ${s.markup}, ${s.sources}, ${s.every}, ${s.sources.length ? tx`now()` : null}, coalesce(max(position), 0) + 1 from rate_sets returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'rate_set', entityId: r.id, title: b.name, data: b });
      await ratesChanged(tx);
      await changed(tx, true);
      return { id: r.id };
    });
  });
  app.patch('/finance/rate-sets/:id', async (req) => {
    const u = need(req, 'finance_settings');
    const { id } = read(idParam, req.params);
    const b = read(setBody.partial(), req.body);
    await sql.begin(async (tx) => {
      const [old] = await tx`select name, parent_id, markup, sources, every_minutes from rate_sets where id = ${id} and archived_at is null for update`;
      if (!old) throw missing('Такого набора курсов нет');
      const next = { parentId: b.parentId === undefined ? old.parent_id : b.parentId, sources: b.sources ?? old.sources, markup: b.markup ?? old.markup, every: b.everyMinutes ?? old.every_minutes };
      if (next.parentId && b.sources === undefined) next.sources = [];
      await checkSet(tx, id, next, old.sources);
      const [same] = b.name ? await tx`select 1 from rate_sets where archived_at is null and id <> ${id} and lower(name) = lower(${b.name})` : [];
      if (same) throw conflict('Набор с таким названием уже есть');
      const again = next.sources.length && (next.sources.join() !== old.sources.join() || next.every !== old.every_minutes);
      await tx`update rate_sets set name = ${b.name ?? old.name}, parent_id = ${next.parentId}, markup = ${next.parentId ? next.markup : 0}, sources = ${next.sources}, every_minutes = ${next.every},
        error = ${next.sources.length ? tx`error` : null}, next_at = ${!next.sources.length ? null : again ? tx`now()` : tx`next_at`} where id = ${id}`;
      if (!next.sources.length) await tx`delete from rate_doubts where set_id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'rate_set', entityId: id, title: b.name ?? old.name, data: { before: old, after: b } });
      await ratesChanged(tx);
      await changed(tx, true);
    });
    return { ok: true };
  });
  for (const act of ['archive', 'restore'] as const) {
    app.post(`/finance/rate-sets/:id/${act}`, async (req) => {
      const u = need(req, 'finance_settings');
      const { id } = read(idParam, req.params);
      await sql.begin(async (tx) => {
        const all = await tx`select id, key, name, parent_id, archived_at from rate_sets for update`;
        const s = all.find((x) => x.id === id);
        if (!s) throw missing('Такого набора курсов нет');
        if (act === 'archive') {
          if (s.key === 'main') throw conflict('Основной набор нужен системе: по нему считаются все итоги');
          const child = all.find((x) => x.parent_id === id && !x.archived_at);
          if (child) throw conflict(tr('От этого набора считается «{name}». Сначала измените его', { name: child.name }));
          const [p] = await tx`select p.name from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and (p.draft::text like ${`%${id}%`} or v.def::text like ${`%${id}%`}) limit 1`;
          if (p) throw conflict(tr('Набор используется в процессе «{name}»', { name: p.name }));
        } else if (s.parent_id && all.find((x) => x.id === s.parent_id)?.archived_at) throw conflict('Сначала верните из архива набор, от которого считается этот');
        await tx`update rate_sets set archived_at = ${act === 'archive' ? tx`now()` : null}, next_at = case when ${act === 'restore'} and sources <> '{}' then now() end where id = ${id}`;
        await audit(tx, { userId: u.id, action: act, entity: 'rate_set', entityId: id, title: s.name });
        await ratesChanged(tx);
        await changed(tx, true);
      });
      return { ok: true };
    });
  }
  app.post('/finance/rate-sets/:id/update', async (req) => {
    need(req, 'finance_settings', 'finance_operate');
    const { id } = read(idParam, req.params);
    // Кнопку легко нажать много раз подряд, а у поставщиков есть ограничения.
    const [recent] = await sql`select 1 from rate_sets where id = ${id} and updated_at > now() - interval '10 seconds' and error is null`;
    if (recent) return { changed: [], doubts: [], unknown: [], error: null };
    return updateSet(sql as Sql, id);
  });

  const rateKey = z.object({ setId: z.guid(), code });
  const lockSet = async (tx: Db, setId: string) => {
    const [s] = await tx`select name, parent_id from rate_sets where id = ${setId} and archived_at is null for update`;
    if (!s) throw missing('Такого набора курсов нет');
    return s;
  };
  /** Кто вводит курс руками, решает компания: «Кто может ввести курс руками?». */
  const mayRate = async (u: SessionUser): Promise<boolean> => {
    const who = await choiceOf(sql, 'rateHand');
    return who === 'admin' ? isAdmin(u.access) : can(u.access, 'finance_settings') || (who === 'operate' && can(u.access, 'finance_operate'));
  };
  const needRate = async (req: FastifyRequest): Promise<SessionUser> => {
    const u = need(req, 'finance_settings', 'finance_operate');
    if (!(await mayRate(u))) throw ruleSays(u.access, 'rateHand', (await choiceOf(sql, 'rateHand')) === 'admin' ? 'Курс руками вводит только администратор' : 'Курс руками вводит тот, кто настраивает финансы');
    return u;
  };
  /** rate: сколько основной валюты стоит единица. sure подтверждает резкий скачок. */
  app.put('/finance/rates', async (req) => {
    const u = await needRate(req);
    const b = read(rateKey.extend({ rate: rateText, date: day.optional(), sure: z.boolean().default(false) }), req.body);
    if (b.code === needMain()) throw bad('Курс основной валюты всегда 1');
    await sql.begin(async (tx) => {
      const s = await lockSet(tx, b.setId);
      const peg = s.parent_id ? undefined : (await pegsNow(tx)).find((p) => p.code === b.code);
      if (peg) throw conflict(tr('{code} считается как доля от {base}. Измените долю в настройках валюты или уберите её', { code: b.code, base: peg.base }));
      const before = b.date ? await rateOn(tx, b.code, needMain(), b.date, b.setId) : currentRate(b.setId, b.code);
      const times = await choiceOf(tx, 'rateJump');
      if (isJump(before, b.rate, times) && !b.sure) throw new AppError(409, 'jump', tr('Курс {code} отличается от прежнего больше чем в {times} {times|раз|раза|раз}. Проверьте, нет ли опечатки', { code: b.code, times: times! }), { rate: 'Подтвердите, что курс верный' });
      await writeRate(tx, { ...b, userId: u.id });
      if (!b.date) await tx`delete from rate_doubts where set_id = ${b.setId} and code = ${b.code}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'rate', entityId: b.setId, title: `${b.code}, ${s.name}`, data: { before, after: b.rate, date: b.date } });
      await ratesChanged(tx);
      await changed(tx);
    });
    return { ok: true };
  });
  /** Снимает свой курс: снова действует наценка к другому набору. */
  app.post('/finance/rates/reset', async (req) => {
    const u = await needRate(req);
    const b = read(rateKey, req.body);
    await sql.begin(async (tx) => {
      const s = await lockSet(tx, b.setId);
      if (!s.parent_id) throw bad('Этот набор ни от чего не считается, поэтому вернуться не к чему');
      await writeRate(tx, { ...b, rate: null, userId: u.id });
      await audit(tx, { userId: u.id, action: 'change', entity: 'rate', entityId: b.setId, title: `${b.code}, ${s.name}`, data: { after: null } });
      await ratesChanged(tx);
      await changed(tx);
    });
    return { ok: true };
  });
  /** Решение по подозрительному курсу от поставщика. */
  app.post('/finance/rates/doubt', async (req) => {
    const u = await needRate(req);
    const b = read(rateKey.extend({ accept: z.boolean(), rate: z.number() }), req.body);
    await sql.begin(async (tx) => {
      const s = await lockSet(tx, b.setId);
      const [d] = await tx`delete from rate_doubts where set_id = ${b.setId} and code = ${b.code} returning rate, old_rate, source, as_of`;
      if (!d) throw conflict('Этот курс уже проверил кто-то другой');
      if (d.rate !== b.rate) throw conflict('Поставщик успел прислать другой курс. Посмотрите на него ещё раз');
      if (b.accept) await tx`insert into rates (set_id, code, rate, at, created_by, source, as_of, checked_at) values (${b.setId}, ${b.code}, ${d.rate}, clock_timestamp(), ${u.id}, ${d.source}, ${d.as_of}, now())`;
      await audit(tx, { userId: u.id, action: b.accept ? 'approve' : 'reject', entity: 'rate', entityId: b.setId, title: `${b.code}, ${s.name}`, data: { before: d.old_rate, after: d.rate } });
      if (b.accept) await ratesChanged(tx);
      await changed(tx);
    });
    return { ok: true };
  });

  /** Посчитать в основной валюте операции, которые записали до появления курса. */
  app.post('/finance/operations/fill', async (req) => {
    const u = need(req, 'finance_operate', 'finance_settings');
    needMain();
    return sql.begin(async (tx) => {
      const filled = await fillMain(tx, companiesOf(u.access, ['finance_operate', 'finance_settings']));
      if (filled) {
        await audit(tx, { userId: u.id, action: 'change', entity: 'operation', title: tr('Пересчёт операций без курса'), data: { filled } });
        await changed(tx);
      }
      return { filled };
    });
  });
}
