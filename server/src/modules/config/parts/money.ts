// Валюты, наборы курсов, счета, статьи и проекты. Сами курсы, остатки и операции это данные, в документ они не входят.
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { catalogItem, catalogName } from '@crm/shared/currencies';
import { mark, tr } from '@crm/shared/i18n';
import { companiesOf } from '@crm/shared/rights';
import { bad } from '../../../core/errors.ts';
import { refreshMoney } from '../../../core/rates.ts';
import { collection, describeProps, diffItems } from '../describe.ts';
import { registerConfigPart, type ApplyContext } from '../registry.ts';

const cap = 'finance_settings';
/** Проверки валют смотрят в память сервера. Внутри применения она должна знать новое, а после отмены забыть. */
async function reload(ctx: ApplyContext): Promise<void> {
  await refreshMoney(ctx.tx);
  ctx.onEnd(refreshMoney);
}

const currency = z.object({
  name: z.string().trim().min(1).max(60).nullable().optional().describe('Название. Не указано или null: из каталога, на языке читателя. Для своей валюты, например баллов, обязательно'),
  symbol: z.string().trim().max(6).nullable().optional().describe('Знак. Например $. Не указан или null: из каталога'),
  digits: z.number().int().min(0).max(8).nullable().optional().describe('Знаков после запятой. Не указано или null: из каталога (2 у доллара, 0 у иены, 3 у кувейтского динара); после первых сумм не меняется'),
  peg: z.object({
    base: z.string().describe('От какой валюты. Код'),
    rate: z.number().positive().describe('Сколько её стоит единица. 0.01 значит, что сто баллов это единица той валюты'),
  }).nullable().optional().describe('Доля от другой валюты. Курс считается сам; null: курс берут из источника или вводят вручную'),
});
type Currency = z.infer<typeof currency>;
/** Название, знак и точность из каталога в документ не пишутся. Документ, где они указаны прямо, значит то же самое. */
const full = (code: string, c: Currency | undefined) => {
  const own = catalogItem(code);
  return c && { name: c.name ?? catalogName(code, 'ru'), symbol: c.symbol ?? own?.symbol ?? '', digits: c.digits ?? own?.digits ?? 2, peg: c.peg ?? null };
};
type Full = NonNullable<ReturnType<typeof full>>;
const allFull = (list: Record<string, Currency>): Record<string, Full> => Object.fromEntries(Object.entries(list).map(([code, c]) => [code, full(code, c)!]));
registerConfigPart<Record<string, Currency>>({
  tables: ['currencies'], key: 'currencies', title: mark('Валюты'), cap, watch: ['/finance/currencies'], removable: ['*'],
  about: mark('Список включённых валют. Ключ это код валюты заглавными буквами: USD, USDT. Почти все валюты мира и 35 криптовалют система знает сама, для них достаточно пустого описания: "JPY": {}. В остальных разделах валюта пишется просто кодом.'),
  schema: z.record(z.string().regex(/^[A-Z0-9]{2,10}$/, 'Код валюты: заглавные латинские буквы и цифры'), currency),
  read: async ({ db }) => Object.fromEntries((await db`select c.code, c.name, c.symbol, c.digits, p.base, p.rate from currencies c left join lateral (select base, rate from currency_pegs where code = c.code order by at desc limit 1) p on true where archived_at is null order by position, code`).map((c) => {
    const own = catalogItem(c.code);
    return [c.code, { ...(c.name === null ? {} : { name: c.name }), ...(own?.symbol === c.symbol ? {} : { symbol: c.symbol }), ...(own?.digits === c.digits ? {} : { digits: c.digits }), ...(c.base ? { peg: { base: c.base, rate: c.rate } } : {}) }];
  })),
  diff: ({ before, after, name }) => diffItems('currencies', allFull(before), allFull(after), (c, code) => tr('Валюта {code} «{name}»', { code, name: c.name }), () => [], (a, b) => describeProps(currency.shape, a, b, name)),
  async apply(ctx) {
    const have = new Map((await ctx.tx<{ code: string; archived_at: Date | null }[]>`select code, archived_at from currencies`).map((c) => [c.code, !!c.archived_at]));
    const list = ctx.changed.filter((code) => ctx.after[code]);
    // Валют из каталога может быть двести, поэтому новые включаются одним запросом.
    const plain = list.filter((code) => !have.has(code) && catalogItem(code) && same(full(code, ctx.after[code]), full(code, {})));
    if (plain.length) await ctx.call('POST', '/finance/currencies', { codes: plain });
    const rest = list.filter((code) => !plain.includes(code));
    for (const code of rest) {
      const { peg: _, ...next } = ctx.after[code];
      if (have.get(code)) await ctx.call('POST', `/finance/currencies/${code}/restore`);
      if (have.has(code)) await ctx.call('PATCH', `/finance/currencies/${code}`, { name: next.name ?? null, symbol: next.symbol ?? null, digits: next.digits ?? null });
      else await ctx.call('POST', '/finance/currencies', { code, ...next });
    }
    // Доли в конце: валюта, от которой считают, могла появиться в этом же документе.
    for (const code of rest) if (!same(full(code, ctx.before[code])?.peg ?? null, ctx.after[code].peg ?? null)) await ctx.call('PATCH', `/finance/currencies/${code}`, { peg: ctx.after[code].peg ?? null });
    await reload(ctx);
  },
  async remove(ctx, [code]) {
    await ctx.call('POST', `/finance/currencies/${code}/archive`);
    await reload(ctx);
  },
});

const money = z.object({ currency: z.string().nullable().default(null).describe('Основная валюта. Код; в ней считаются итоги. Меняется, пока нет операций и начислений') });
registerConfigPart<z.infer<typeof money>>({
  tables: ['settings'], key: 'money', title: mark('Основная валюта'), single: true, cap, needs: ['currencies'], watch: ['/finance/main'],
  about: mark('Валюта, в которой компания считает итоги. null в документе означает, что выбор оставлен человеку.'),
  schema: money,
  irreversible: (a, b) => (!a.currency && b.currency ? tr('Снова оставить систему без основной валюты нельзя. Её можно сменить в «Финансах», пока нет операций и начислений') : null),
  read: async ({ db }) => ({ currency: ((await db`select value from settings where key = 'currency'`)[0]?.value as string | null) ?? null }),
  diff: ({ before, after }) => (before.currency === after.currency || !after.currency ? [] : [{ part: 'money', path: 'money', kind: 'change', title: tr('Основная валюта'), lines: [`${before.currency ?? tr('не выбрана')} → ${after.currency}`] }]),
  async apply(ctx) {
    await ctx.call('PUT', '/finance/main', ctx.after);
    await reload(ctx);
  },
});

const rateSet = z.object({
  name: z.string().trim().min(1).max(60).describe('Название'),
  parent: z.string().nullable().default(null).describe('Считается от набора. Адрес другого набора, например rateSets.main; null: курс вводят или берут из источника'),
  markup: z.number().default(0).describe('Наценка к нему. В процентах, может быть отрицательной'),
  sources: z.array(z.string()).default([]).describe('Источники курсов. Берётся первый, кто знает валюту: frankfurter (среднее по центробанкам мира: почти все валюты, крипто, металлы), ecb (Европейский центральный банк, около 30 валют) или адрес своего источника, например rateSources.exchange. Пустой список: курсы вводят вручную'),
  everyMinutes: z.number().int().min(10).max(1440).default(60).describe('Как часто обновлять. В минутах; у своих источников срок свой'),
});
const sourceIds = (ctx: ApplyContext, list: string[]) => list.map((s) => (s.startsWith('rateSources.') ? ctx.id(s) : s));
registerConfigPart(
  collection<z.infer<typeof rateSet>>({
    tables: ['rate_sets'], key: 'rateSets', title: mark('Наборы курсов'), one: mark('Набор курсов'), cap, needs: ['money', 'rateSources'], watch: ['/finance/rate-sets'], keyTable: 'rate_sets',
    about: mark('Какие курсы ведёт компания: основной, покупка, продажа, свой для отдельного вида сделок. Сами курсы не выгружаются.'),
    item: rateSet,
    objects: async (db) => (await db`select id, key, name, archived_at from rate_sets order by position, name`).map((s) => ({ id: s.id, key: s.key, name: s.name, archived: !!s.archived_at })),
    read: async ({ db, ref }) => new Map((await db`select id, name, parent_id, markup, sources, every_minutes from rate_sets where archived_at is null`).map((s) => [s.id, {
      name: s.name, parent: ref('rateSets', s.parent_id), markup: s.markup, sources: s.sources.map((x: string) => ref('rateSources', x) ?? x), everyMinutes: s.every_minutes,
    }])),
    create: async (ctx, s) => {
      ctx.onEnd(refreshMoney);
      return (await ctx.call('POST', '/finance/rate-sets', { name: s.name, parentId: ctx.id(s.parent), markup: s.markup, sources: sourceIds(ctx, s.sources), everyMinutes: s.everyMinutes })).id;
    },
    update: async (ctx, id, s) => {
      ctx.onEnd(refreshMoney);
      await ctx.call('PATCH', `/finance/rate-sets/${id}`, { name: s.name, parentId: ctx.id(s.parent), markup: s.markup, sources: sourceIds(ctx, s.sources), everyMinutes: s.everyMinutes });
    },
    archive: (ctx, id) => ctx.call('POST', `/finance/rate-sets/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/finance/rate-sets/${id}/restore`);
    },
  }),
);

const account = z.object({
  name: z.string().trim().min(1).max(100).describe('Название'),
  kind: z.enum(['bank', 'cash', 'wallet']).default('bank').describe('Вид. bank: счёт в банке, cash: наличные, wallet: кошелёк'),
  currency: z.string().nullable().default(null).describe('Валюта. Код; null: основная'),
  company: z.string().nullable().default(null).describe('Чей это счёт. Адрес своей компании, например companies.main; null: основная. После первых операций не меняется'),
});
registerConfigPart(
  collection<z.infer<typeof account>>({
    tables: ['accounts'], key: 'accounts', title: mark('Счета'), one: mark('Счёт'), cap, needs: ['money', 'companies'], watch: ['/finance/accounts'],
    about: mark('Счета, на которые процессы записывают операции. Остатки не выгружаются.'),
    item: account,
    objects: async (db) => (await db`select id, name, archived_at from accounts order by id`).map((a) => ({ id: a.id, name: a.name, archived: !!a.archived_at })),
    visible: async ({ db, names }, user) => {
      const only = companiesOf(user.access, [cap]);
      if (!only) return names.live('accounts').map((a) => a.key);
      return (await db`select id from accounts where company_id = any(${only}::uuid[])`).map((a) => names.key('accounts', a.id)!);
    },
    read: async ({ db, ref }) => new Map((await db`select id, name, kind, currency, company_id, company_id = main_company() as own, coalesce((select value #>> '{}' from settings where key = 'currency'), 'USD') as main from accounts where archived_at is null`).map((a) => [a.id, {
      name: a.name, kind: a.kind, currency: a.currency === a.main ? null : a.currency, company: a.own ? null : ref('companies', a.company_id),
    }])),
    create: async (ctx, a) => (await ctx.call('POST', '/finance/accounts', { name: a.name, kind: a.kind, currency: a.currency, companyId: await ownerOf(ctx, a.company) })).id,
    update: async (ctx, id, a, key) => {
      await ctx.call('PATCH', `/finance/accounts/${id}`, { name: a.name, kind: a.kind, ...(a.currency === (ctx.before[key]?.currency ?? null) ? {} : { currency: a.currency ?? (await mainOr(ctx)) }), companyId: await ownerOf(ctx, a.company) });
    },
    archive: (ctx, id) => ctx.call('POST', `/finance/accounts/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/finance/accounts/${id}/restore`);
    },
  }),
);
async function ownerOf(ctx: ApplyContext, company: string | null): Promise<string> {
  return ctx.id(company) ?? (await ctx.tx<{ id: string }[]>`select main_company() as id`)[0].id;
}
/** Основную валюту могли ещё не выбрать. Тогда счёт получает доллары, а при выборе валюты пустой счёт перейдёт на неё сам. */
async function mainOr(ctx: ApplyContext): Promise<string> {
  const [s] = await ctx.tx`select value from settings where key = 'currency'`;
  return (s?.value as string | null) ?? 'USD';
}

const category = z.object({
  name: z.string().trim().min(1).max(100).describe('Название'),
  kind: z.enum(['income', 'expense']).describe('Доход или расход. income: доход, expense: расход; потом не меняется'),
  parent: z.string().nullable().default(null).describe('Внутри статьи. Адрес статьи верхнего уровня'),
});
registerConfigPart(
  collection<z.infer<typeof category>>({
    tables: ['categories'], key: 'categories', title: mark('Статьи'), one: mark('Статья'), cap, watch: ['/finance/categories'], keyTable: 'categories',
    about: mark('Статьи доходов и расходов. По статье с ключом salary проводится зарплата.'),
    item: category,
    objects: async (db) => (await db`select id, key, name, archived_at from categories order by id`).map((c) => ({ id: c.id, key: c.key, name: c.name, archived: !!c.archived_at })),
    read: async ({ db, ref }) => new Map((await db`select id, name, kind, parent_id from categories where archived_at is null`).map((c) => [c.id, { name: c.name, kind: c.kind, parent: ref('categories', c.parent_id) }])),
    create: async (ctx, c) => (await ctx.call('POST', '/finance/categories', { name: c.name, kind: c.kind, parentId: ctx.id(c.parent) })).id,
    update: async (ctx, id, c, key) => {
      if (ctx.before[key] && ctx.before[key].kind !== c.kind) throw bad(tr('Статья «{name}»: доход и расход после создания не меняются, создайте другую статью', { name: c.name }));
      await ctx.call('PATCH', `/finance/categories/${id}`, { name: c.name, parentId: ctx.id(c.parent) });
    },
    archive: (ctx, id) => ctx.call('POST', `/finance/categories/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/finance/categories/${id}/restore`);
    },
    added: (c) => [c.kind === 'income' ? tr('Доход') : tr('Расход')],
  }),
);

const project = z.object({ name: z.string().trim().min(1).max(100).describe('Название') });
registerConfigPart(
  collection<z.infer<typeof project>>({
    tables: ['projects'], key: 'projects', title: mark('Проекты'), one: mark('Проект'), cap, watch: ['/finance/projects'],
    about: mark('По проектам раскладывают операции.'),
    item: project,
    objects: async (db) => (await db`select id, name, archived_at from projects order by id`).map((p) => ({ id: p.id, name: p.name, archived: !!p.archived_at })),
    read: async ({ db }) => new Map((await db`select id, name from projects where archived_at is null`).map((p) => [p.id, { name: p.name }])),
    create: async (ctx, p) => (await ctx.call('POST', '/finance/projects', p)).id,
    update: async (ctx, id, p) => {
      await ctx.call('PATCH', `/finance/projects/${id}`, p);
    },
    archive: (ctx, id) => ctx.call('POST', `/finance/projects/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/finance/projects/${id}/restore`);
    },
  }),
);
