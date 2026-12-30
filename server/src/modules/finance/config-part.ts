// Разделы единой настройки: свои компании, правила зарплаты, удержания, схемы оплаты, свои источники курсов и старые курсы.
import { z } from 'zod';
import { HIDDEN } from '@crm/shared/config/doc';
import { later, mark, tr } from '@crm/shared/i18n';
import { toMajor } from '@crm/shared/money';
import { DEDUCTION_BASES } from '@crm/shared/payroll';
import { companiesOf } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import type { Db } from '../../db.ts';
import { bad } from '../../core/errors.ts';
import { redact } from '../config/def-map.ts';
import { collection, describeProps } from '../config/describe.ts';
import { registerConfigPart, type ApplyContext } from '../config/registry.ts';
import { companyFields } from '../../core/companies.ts';
import { refreshMoney } from '../../core/rates.ts';
import { COMPANY_FIELD_TYPES } from './companies.ts';
import { payRules } from './payroll.ts';
import { loadSources } from './sources.ts';

const payroll = z.object({
  finalPay: z.enum(['separate', 'payroll']).default('separate').describe('Последний месяц при увольнении. separate: отдельным расчётом в процессе «Увольнение», payroll: вместе с зарплатной ведомостью'),
  advance: z.object({
    mode: z.enum(['off', 'percent', 'fixed', 'days']).default('off').describe('Как считать аванс. off: авансов нет, percent: процент от ставки за месяц, fixed: всем одна сумма, days: заработанное за отработанные дни и часы первой половины'),
    percent: z.number().min(1).max(100).default(40).describe('Процент от ставки. Для percent'),
    amount: z.number().min(0).default(0).describe('Сумма каждому. Для fixed, в основных единицах валюты'),
    currency: z.string().nullable().default(null).describe('Валюта суммы. Код; null: основная'),
    day: z.number().int().min(1).max(27).default(15).describe('По какое число считается первая половина месяца'),
  }).prefault({}).describe('Аванс за первую половину месяца. Платится своей ведомостью, а зарплатная ведомость его вычитает'),
});
registerConfigPart<z.infer<typeof payroll>>({
  key: 'payroll', title: mark('Зарплата'), single: true, cap: 'finance_settings', needs: ['money'], watch: ['/finance/payroll-settings'],
  about: mark('Правила расчёта зарплаты. Сами ведомости, ставки и начисления это данные, в документ они не входят.'),
  schema: payroll,
  read: async ({ db }) => {
    const { finalPay, advance } = await payRules(db);
    return { finalPay, advance: { ...advance, amount: toMajor(advance.amount, advance.currency) } };
  },
  diff({ before, after, name }) {
    const lines = [...describeProps(payroll.shape, before, after, name, ['advance']), ...describeProps(payroll.shape.advance.unwrap().shape, before.advance, after.advance, name)];
    return lines.length ? [{ part: 'payroll', path: 'payroll', kind: 'change', title: tr('Зарплата'), lines }] : [];
  },
  apply: (ctx) => ctx.call('PUT', '/finance/payroll-settings', ctx.after),
});

const scheme = z.object({
  name: z.string().trim().min(1).max(60).describe('Название'),
  monthly: z.boolean().default(true).describe('Платить оклад. Сумма берётся из карточки сотрудника, по рабочим дням'),
  hourly: z.boolean().default(false).describe('Платить за час. Ставка часа умножается на одобренные часы; работает, только если в системе есть учёт времени. Можно вместе с окладом. Когда схему уже назначили людям, вид оплаты в ней не меняется'),
  hourRate: z.number().positive().nullable().default(null).describe('Ставка часа. В основных единицах валюты, например 12.5; подставляется, когда схему назначают человеку. null: ставку впишут при назначении'),
  currency: z.string().nullable().default(null).describe('Валюта ставки часа. Код, например USD; null: основная'),
});
type Scheme = z.infer<typeof scheme>;
const schemeBody = (s: Scheme) => ({ name: s.name, monthly: s.monthly, hourly: s.hourly, rate: s.hourly ? s.hourRate : null, currency: s.currency });
registerConfigPart(
  collection<Scheme>({
    tables: ['pay_schemes'], key: 'paySchemes', title: mark('Схемы оплаты'), one: mark('Схема оплаты'), cap: 'finance_settings', needs: ['money', 'worktime'], watch: ['/finance/pay-schemes'], keyTable: 'pay_schemes',
    about: mark('За что платят сотруднику: оклад, часы или вместе. Кому какая схема назначена и с какой ставкой, это личные данные, в документ они не входят. Без назначенной схемы человек получает оклад из карточки.'),
    item: scheme,
    objects: async (db) => (await db`select id, key, name, archived_at from pay_schemes order by created_at, id`).map((s) => ({ id: s.id, key: s.key, name: s.name, archived: !!s.archived_at })),
    read: async ({ db }) => new Map((await db`select id, name, monthly, hourly, hour_rate, currency from pay_schemes where archived_at is null`).map((s) => [s.id, {
      name: s.name, monthly: s.monthly, hourly: s.hourly, hourRate: s.hour_rate === null ? null : toMajor(s.hour_rate, s.currency), currency: s.currency,
    }])),
    create: async (ctx, s) => (await ctx.call('POST', '/finance/pay-schemes', schemeBody(s))).id,
    update: async (ctx, id, s) => {
      await ctx.call('PATCH', `/finance/pay-schemes/${id}`, schemeBody(s));
    },
    archive: (ctx, id) => ctx.call('POST', `/finance/pay-schemes/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/finance/pay-schemes/${id}/restore`);
    },
  }),
);

const source = z.object({
  name: z.string().trim().min(1).max(60).describe('Название'),
  base: z.string().describe('Чья цена. Код валюты, например USDT'),
  quote: z.string().describe('В какой валюте цена. Код, например USD; в основную система пересчитает сама'),
  url: z.string().max(2000).describe(later(() => tr('Адрес. Отвечает на GET в JSON; ключ доступа держите не в адресе, а в секрете. {HIDDEN} на месте ключа: оставить тот, что есть в системе', { HIDDEN }))),
  path: z.string().max(300).describe('Путь к числу в ответе. Через точку, номера в списках с нуля: data.items.0.price'),
  everyMinutes: z.number().int().min(1).max(1440).default(5).describe('Как часто спрашивать. В минутах'),
  header: z.string().nullable().default(null).describe('Заголовок. Например Authorization или X-Api-Key; null: не нужен'),
  headerValue: z.string().nullable().default(null).describe('Значение заголовка. {{secret}} встанет на место секрета: Bearer {{secret}}'),
  secret: z.string().nullable().default(null).describe('Секрет. Только имя секрета из настроек, само значение в документ не входит и вписывается в системе'),
});
type RateSource = z.infer<typeof source>;
/** Скрытое в документе берём из системы, если источник там уже есть. */
async function restored(ctx: ApplyContext<Record<string, RateSource>>, s: RateSource, id?: string): Promise<RateSource> {
  if (![s.url, s.headerValue].some((x) => x?.includes(HIDDEN))) return s;
  const [old] = id ? await loadSources(ctx.tx, [id]) : [];
  const back = <T extends string | null>(next: T, was: T | undefined): T => {
    if (!next?.includes(HIDDEN)) return next;
    if (typeof was === 'string' && redact(was) === next) return was;
    throw bad(tr('Источник курсов «{name}»: ключ в адресе или заголовке скрыт. Впишите его в документ или, лучше, заведите секрет и укажите его имя', { name: s.name }));
  };
  return { ...s, url: back(s.url, old?.url), headerValue: back(s.headerValue, old?.headerValue) };
}
/** Настройку переносят раньше, чем вписывают секреты: источник ложится и ждёт ключа, а не отклоняет весь документ. */
async function needSecret(ctx: ApplyContext<Record<string, RateSource>>, s: RateSource): Promise<void> {
  if (s.secret && !(await ctx.tx`select 1 from secrets where name = ${s.secret}`).length) ctx.warn('note', tr('Источник курсов «{name}»: добавьте секрет «{secret}», без него курсы приходить не будут', { name: s.name, secret: s.secret }), 'rateSources');
}
registerConfigPart(
  collection<RateSource>({
    tables: ['rate_sources'], key: 'rateSources', title: mark('Свои источники курсов'), one: mark('Источник курсов'), cap: 'finance_settings', needs: ['money', 'currencies'], watch: ['/finance/rate-sources'], keyTable: 'rate_sources',
    about: mark('Цена одной валюты в другой из JSON по адресу: так подключают биржу или банк, с которыми у компании есть договор. Чтобы курс заработал, добавьте источник в набор курсов: rateSets → sources.'),
    item: source,
    objects: async (db) => (await db`select id, key, name, archived_at from rate_sources order by created_at, id`).map((s) => ({ id: s.id, key: s.key, name: s.name, archived: !!s.archived_at })),
    read: async ({ db }) => new Map((await loadSources(db)).map(({ id, ...s }) => [id, { ...s, url: redact(s.url), headerValue: s.headerValue && redact(s.headerValue) }])),
    create: async (ctx, s) => {
      await needSecret(ctx, s);
      return (await ctx.call('POST', '/finance/rate-sources', await restored(ctx, s))).id;
    },
    update: async (ctx, id, s) => {
      await needSecret(ctx, s);
      await ctx.call('PATCH', `/finance/rate-sources/${id}`, await restored(ctx, s, id));
    },
    archive: (ctx, id) => ctx.call('POST', `/finance/rate-sources/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/finance/rate-sources/${id}/restore`);
    },
  }),
);

const rateAge = z.object({
  maxAgeHours: z.number().int().min(1).max(8760).nullable().default(null).describe('Через сколько часов курс считается старым. null: 48 для источников и неделя для ручного ввода'),
  block: z.boolean().default(false).describe('Не проводить операции по старому курсу. false: только предупреждать'),
});
registerConfigPart<z.infer<typeof rateAge>>({
  key: 'rateRules', title: mark('Старые курсы'), single: true, cap: 'finance_settings', watch: ['/finance/rate-rules'],
  about: mark('Когда курс считается старым. О старом курсе валюты, которая в ходу, система предупреждает финансистов.'),
  schema: rateAge,
  read: async ({ db }) => {
    const [r] = await db<{ value: Partial<z.infer<typeof rateAge>> }[]>`select value from settings where key = 'rates'`;
    return { maxAgeHours: null, block: false, ...r?.value };
  },
  diff({ before, after, name }) {
    const lines = describeProps(rateAge.shape, before, after, name);
    return lines.length ? [{ part: 'rateRules', path: 'rateRules', kind: 'change', title: tr('Старые курсы'), lines }] : [];
  },
  async apply(ctx) {
    await ctx.call('PUT', '/finance/rate-rules', ctx.after);
    ctx.onEnd(refreshMoney);
  },
});

// ——— Наши компании ———

const fieldsPart = z.object({
  fields: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Латинские буквы, цифры и подчёркивание').describe('Код. Значение реквизита в процессах и документах это our.<код>, например our.tax_id. Код name занят названием компании'),
    name: z.string().trim().min(1).max(60).describe('Название'),
    type: z.enum(COMPANY_FIELD_TYPES).default('text').describe('Тип. text: строка, long: текст, number, date, phone, email, url'),
  })).max(40).default([]).describe('Реквизиты по порядку. Список заменяется целиком'),
});
type FieldsPart = z.infer<typeof fieldsPart>;
registerConfigPart<FieldsPart>({
  key: 'companyFields', title: mark('Реквизиты компаний'), single: true, cap: 'finance_settings', watch: ['/finance/company-fields'],
  about: mark('Какие реквизиты ведут у своих компаний: налоговый номер, адрес, банк. Сами значения лежат в разделе companies.'),
  schema: fieldsPart,
  read: async ({ db }) => ({ fields: (await companyFields(db)).map(({ id, name, type }) => ({ id, name, type }) as FieldsPart['fields'][number]) }),
  diff({ before, after }) {
    const text = (f: FieldsPart['fields'][number]) => tr('«{name}»', { name: f.name });
    const gone = before.fields.filter((f) => !after.fields.some((x) => x.id === f.id));
    const fresh = after.fields.filter((f) => !before.fields.some((x) => x.id === f.id));
    const other = after.fields.filter((f) => before.fields.some((x) => x.id === f.id && (x.name !== f.name || x.type !== f.type)));
    const lines = [
      ...(fresh.length ? [tr('Добавятся: {list}', { list: fresh.map(text).join(', ') })] : []), ...(other.length ? [tr('Меняются: {list}', { list: other.map(text).join(', ') })] : []), ...(gone.length ? [tr('Больше не ведутся: {list}', { list: gone.map(text).join(', ') })] : []),
    ];
    if (!lines.length && before.fields.map((f) => f.id).join() !== after.fields.map((f) => f.id).join()) lines.push(tr('Меняется порядок'));
    return lines.length ? [{ part: 'companyFields', path: 'companyFields', kind: 'change', title: tr('Реквизиты компаний'), lines }] : [];
  },
  apply: (ctx) => ctx.call('PUT', '/finance/company-fields', ctx.after),
});

const company = z.object({
  name: z.string().trim().min(1).max(100).describe('Название. Как в документах'),
  primary: z.boolean().default(false).describe('Основная. Ровно одна: к ней относится всё, где компания не указана. Чтобы сменить, поставьте true новой и false прежней'),
  details: z.record(z.string(), z.union([z.string().max(5000), z.number()]).nullable()).default({}).describe('Реквизиты. Ключ это код из companyFields, null: не заполнено'),
  payAccount: z.string().nullable().default(null).describe('Счёт для зарплаты. Адрес счёта этой же компании; с него платят, когда в процессе указан счёт другой'),
});
type CompanyDoc = z.infer<typeof company>;
const seenCompanies = (user: SessionUser) => companiesOf(user.access, ['finance_settings']);
async function detailsOf(ctx: ApplyContext, c: CompanyDoc): Promise<Record<string, unknown>> {
  const known = (await companyFields(ctx.tx)).map((f) => f.id);
  const strange = Object.keys(c.details).find((id) => !known.includes(id) && c.details[id] !== null);
  if (strange) throw bad(tr('Компания «{name}»: реквизита {id} нет в списке реквизитов', { name: c.name, id: strange }));
  return c.details;
}
const companies = collection<CompanyDoc>({
  tables: ['companies'], key: 'companies', title: mark('Наши компании'), one: mark('Компания'), cap: 'finance_settings', needs: ['companyFields'], watch: ['/finance/companies'], keyTable: 'companies',
  about: mark('Свои юрлица. Первая, с ключом main, есть всегда. Счёт принадлежит одной из компаний, поэтому операции, отчёты и ведомости делятся по ним. Кто кому платит зарплату, это личные данные, в документ они не входят.'),
  item: company,
  objects: async (db) => (await db`select id, key, name, archived_at from companies order by main desc, position, id`).map((c) => ({ id: c.id, key: c.key, name: c.name, archived: !!c.archived_at })),
  visible: async ({ db, names }, user) => {
    const only = seenCompanies(user);
    return (await db<{ id: string }[]>`select id from companies where archived_at is null`).filter((c) => !only || only.includes(c.id)).map((c) => names.key('companies', c.id)!);
  },
  read: async ({ db, ref }) => {
    const fields = await companyFields(db);
    return new Map((await db`select id, name, main, data, pay_account_id from companies where archived_at is null`).map((c) => [c.id, {
      name: c.name, primary: c.main, details: Object.fromEntries(fields.map((f) => [f.id, c.data[f.id] ?? null])), payAccount: ref('accounts', c.pay_account_id),
    }]));
  },
  create: async (ctx, c) => (await ctx.call('POST', '/finance/companies', { name: c.name, data: await detailsOf(ctx, c), ...(c.primary ? { main: true } : {}) })).id,
  update: async (ctx, id, c, key) => {
    await ctx.call('PATCH', `/finance/companies/${id}`, { name: c.name, data: await detailsOf(ctx, c), ...(c.primary && !ctx.before[key]?.primary ? { main: true } : {}) });
  },
  archive: (ctx, id) => ctx.call('POST', `/finance/companies/${id}/archive`),
  restore: async (ctx, id) => {
    await ctx.call('POST', `/finance/companies/${id}/restore`);
  },
});
registerConfigPart<Record<string, CompanyDoc>>({
  ...companies,
  async apply(ctx) {
    const main = Object.values(ctx.after).filter((c) => c.primary);
    if (main.length !== 1) throw bad(main.length ? tr('Основная компания может быть только одна, а отмечены: {list}. Поставьте primary: false лишним', { list: main.map((c) => tr('«{name}»', { name: c.name })).join(', ') }) : tr('Одна из компаний должна быть основной: поставьте ей primary: true'));
    await companies.apply(ctx);
  },
  /** Счёт для зарплаты появляется позже самой компании: счета применяются после неё. */
  async finish(ctx) {
    for (const key of ctx.changed) {
      const c = ctx.after[key];
      if (c && (ctx.before[key]?.payAccount ?? null) !== c.payAccount) await ctx.call('PATCH', `/finance/companies/${ctx.id(`companies.${key}`)}`, { payAccountId: ctx.id(c.payAccount) });
    }
  },
});

// ——— Удержания и взносы ———

const major = (v: number | null, currency: string | null) => (v === null ? null : toMajor(v, currency));
const deduction = z.object({
  name: z.string().trim().min(1).max(80).describe('Название. Его видит сотрудник в расчётном листке'),
  kind: z.enum(['withhold', 'contribution']).default('withhold').describe('Вид. withhold: удержать с сотрудника, contribution: взнос, который компания платит сверх зарплаты, он идёт расходом'),
  percent: z.number().positive().max(100).nullable().default(null).describe('Процент. Указывают процент или сумму. Готовых ставок налогов в системе нет: их задаёт компания, а расчёт проверяет бухгалтер'),
  amount: z.number().positive().nullable().default(null).describe('Сумма за месяц. В основных единицах валюты'),
  currency: z.string().nullable().default(null).describe('Валюта суммы и пределов. Код; null: основная'),
  base: z.enum(Object.keys(DEDUCTION_BASES) as [keyof typeof DEDUCTION_BASES]).default('accrued').describe('С чего считать процент. accrued: со всего начисленного, salary: только со ставки и часов, rest: с того, что осталось после удержаний выше по списку'),
  monthLimit: z.number().positive().nullable().default(null).describe('Предел за одну ведомость. null: без предела'),
  totalLimit: z.number().positive().nullable().default(null).describe('Предел за всё время с одного человека. null: без предела'),
  role: z.string().nullable().default(null).describe('Только с роли. Адрес роли; null: со всех'),
  company: z.string().nullable().default(null).describe('Только в компании. Адрес своей компании; null: во всех'),
  category: z.string().nullable().default(null).describe('Статья расхода для взноса. Адрес статьи; null: «Зарплата»'),
  from: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).nullable().default(null).describe('С какого месяца. Год и месяц: 2027-01; null: без начала'),
  to: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).nullable().default(null).describe('По какой месяц включительно. null: бессрочно'),
});
type Deduction = z.infer<typeof deduction>;
const deductionBody = (ctx: ApplyContext, d: Deduction) => ({
  name: d.name, kind: d.kind, percent: d.percent, amount: d.amount, currency: d.currency, base: d.base, monthLimit: d.monthLimit, totalLimit: d.totalLimit, from: d.from, to: d.to,
  scope: d.role ? 'role' : 'all', roleId: ctx.id(d.role), userId: null, companyId: ctx.id(d.company), categoryId: ctx.id(d.category),
});
const common = (db: Db) => db`select * from deductions where scope <> 'user' order by position, created_at, id`;
registerConfigPart(
  collection<Deduction>({
    tables: ['deductions'], key: 'deductions', title: mark('Удержания и взносы'), one: mark('Удержание'), cap: 'finance_settings', needs: ['money', 'roles', 'companies', 'categories'], watch: ['/finance/deductions'], keyTable: 'deductions',
    about: mark('Что вычитают из зарплаты и что компания платит сверху: налоги, взносы, постоянные удержания. Порядок в документе это порядок удержаний. Удержания с одного человека, например долг, это личные данные, в документ они не входят. Ставки задаёт компания, а правильность расчёта должен проверить бухгалтер.'),
    item: deduction,
    objects: async (db) => (await common(db)).map((d) => ({ id: d.id, key: d.key, name: d.name, archived: !!d.archived_at })),
    visible: async ({ db, names }, user) => {
      const only = seenCompanies(user);
      return (await common(db)).filter((d) => !d.archived_at && (!only || !d.company_id || only.includes(d.company_id))).map((d) => names.key('deductions', d.id)!);
    },
    read: async ({ db, ref }) => new Map((await common(db)).filter((d) => !d.archived_at).map((d): [string, Deduction] => [d.id, {
      name: d.name, kind: d.kind, percent: d.percent, amount: major(d.amount, d.currency), currency: d.currency, base: d.base, monthLimit: major(d.month_limit, d.currency), totalLimit: major(d.total_limit, d.currency),
      role: ref('roles', d.role_id), company: ref('companies', d.company_id), category: ref('categories', d.category_id), from: d.from_month && String(d.from_month).slice(0, 7), to: d.to_month && String(d.to_month).slice(0, 7),
    }])),
    create: async (ctx, d) => (await ctx.call('POST', '/finance/deductions', deductionBody(ctx, d))).id,
    update: async (ctx, id, d) => {
      await ctx.call('PATCH', `/finance/deductions/${id}`, deductionBody(ctx, d));
    },
    archive: (ctx, id) => ctx.call('POST', `/finance/deductions/${id}/archive`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/finance/deductions/${id}/restore`);
    },
    // Личные удержания остаются на своих местах среди общих.
    order: async (ctx, ids) => {
      const next = [...ids];
      const all = (await ctx.tx<{ id: string }[]>`select id from deductions order by position, created_at, id`).map((d) => (ids.includes(d.id) ? next.shift()! : d.id));
      await ctx.call('PUT', '/finance/deductions/order', { ids: all });
    },
    added: (d) => [d.percent !== null ? `${d.percent}%` : `${d.amount} ${d.currency ?? ''}`.trim()],
  }),
);
