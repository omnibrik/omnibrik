// Деньги: остатки, операции, бюджет, курсы. Суммы в ответах и запросах в основных единицах: 1500.5, а не 150050.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { isCurrency, mainCurrency, toMajor } from '@crm/shared/money';
import { bad, missing } from '../../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../../core/operations.ts';
import { loadWorkdays, zoned } from '../../engine/time.ts';
import { choose, isUuid, nextOf, pageOutput, paging, refSchema, type Named } from '../names.ts';
import { fromStrangers } from './strangers.ts';

registerScope({
  id: 'money', name: mark('Деньги'), about: mark('Остатки на счетах, операции, бюджет и курсы. Проводить и отменять операции агент просит человека, если владелец не разрешил иначе'), levels: ['none', 'read', 'write', 'remove'],
  caps: { read: ['finance_view'], write: ['finance_operate', 'finance_settings', 'finance_close'] },
});

export const major = (v: number | null | undefined, currency: string | null | undefined): number | null => (v === null || v === undefined ? null : toMajor(Number(v), currency ?? mainCurrency()));
export const today = async (ctx: OperationContext): Promise<string> => zoned(new Date(), (await loadWorkdays(ctx.sql)).timezone).date;
export const monthInput = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).describe('Месяц, ГГГГ-ММ');
export const amountInput = z.number().describe('Сумма в основных единицах, например 1500.5');
export const currencyInput = z.string().trim().toUpperCase().min(2).max(10).describe('Валюта, код');
export const needCurrency = (code: string): string => {
  if (!isCurrency(code)) throw bad(tr('Валюты «{name}» нет в списке компании', { name: code }));
  return code;
};
const like = z.string().max(200);
export const companyInput = like.optional().describe('Своя компания: название или id. Нужна, когда их несколько');
export async function findCompany(ctx: OperationContext, wanted: string | undefined): Promise<Named | null> {
  if (!wanted) return null;
  return choose(await ctx.sql<Named[]>`select id, name from companies where archived_at is null order by main desc, position, name`, wanted, tr('Компании «{name}» нет', { name: wanted }));
}
interface Account extends Named {
  companyId: string;
  kind: string;
  currency: string;
  archived: boolean;
  balance: number | null;
  main: number | null;
}
const accounts = (ctx: OperationContext, company?: Named | null) => ctx.call<Account[]>('GET', `/finance/accounts${company ? `?company=${company.id}` : ''}`);
export const findAccount = async (ctx: OperationContext, wanted: string): Promise<Account> => choose((await accounts(ctx)).filter((a) => !a.archived), wanted, tr('Счёта «{name}» нет, или он не открыт этому ключу', { name: wanted }));
const findCategory = async (ctx: OperationContext, wanted: string, kind?: string) =>
  choose(await ctx.sql<Named[]>`select id, key, name from categories where archived_at is null ${kind ? ctx.sql`and kind = ${kind}` : ctx.sql``} order by name`, wanted, tr('Статьи «{name}» нет', { name: wanted }));
const findProject = async (ctx: OperationContext, wanted: string) => choose(await ctx.sql<Named[]>`select id, name from projects where archived_at is null order by name`, wanted, tr('Проекта «{name}» нет', { name: wanted }));
const teamOf = async (ctx: OperationContext, wanted: string) => choose(await ctx.sql<Named[]>`select id, name from teams where archived_at is null order by name`, wanted, tr('Команды «{name}» нет', { name: wanted }));

registerOperation({
  id: 'money.balances', title: mark('Остатки на счетах'), about: mark('Сколько денег на каждом счёте и всего в основной валюте.'), scope: 'money', kind: 'read', words: mark('сколько денег баланс касса кошелёк банк деньги есть сейчас balance cash how much money'),
  input: z.object({ company: companyInput }), example: {},
  output: z.object({
    currency: z.string().nullable().describe('Основная валюта'), total: z.number().nullable().describe('Всего в основной валюте. null: для какой-то валюты нет курса'),
    items: z.array(refSchema.extend({ kind: z.string().describe('bank: банк, cash: касса, wallet: кошелёк'), company: refSchema.nullable().describe('Чей счёт'), currency: z.string().describe('Валюта счёта'), balance: z.number().nullable().describe('Остаток в валюте счёта'), inMain: z.number().nullable().describe('В основной валюте по сегодняшнему курсу') })).describe('Счета'),
  }),
  run: async (q, ctx) => {
    const list = (await accounts(ctx, await findCompany(ctx, q.company))).filter((a) => !a.archived);
    const companies = new Map((await ctx.sql<Named[]>`select id, name from companies`).map((c) => [c.id, c.name]));
    const main = mainCurrency();
    return {
      currency: main, total: list.some((a) => a.main === null) ? null : major(list.reduce((s, a) => s + a.main!, 0), main),
      items: list.map((a) => ({ id: a.id, name: a.name, kind: a.kind, company: companies.has(a.companyId) ? { id: a.companyId, name: companies.get(a.companyId)! } : null, currency: a.currency, balance: major(a.balance, a.currency), inMain: major(a.main, main) })),
    };
  },
});

const KIND = z.enum(['income', 'expense', 'transfer']);
registerOperation({
  id: 'money.find', title: mark('Операции со счетами'), about: mark('Доходы, расходы и переводы за период, постранично, с итогами в основной валюте.'), scope: 'money', kind: 'read', words: mark('платежи расходы доходы поступления траты движение денег transactions payments expenses'),
  input: z.object({
    from: z.iso.date().optional().describe('С этого дня'), to: z.iso.date().optional().describe('По этот день включительно'), kind: KIND.optional().describe('income: доход, expense: расход, transfer: перевод'), account: like.optional().describe('Счёт'), category: like.optional().describe('Статья вместе с вложенными'), team: like.optional().describe('Команда'), project: like.optional().describe('Проект'),
    company: companyInput, search: z.string().max(200).default('').describe('Слова из комментария или номер операции'), cancelled: z.boolean().default(false).describe('Показать и отменённые'), ...paging(200, 50),
  }),
  example: { from: '2026-11-01', to: '2026-11-30', kind: 'expense' },
  output: z.object({
    income: z.number().nullable().describe('Доходы за период в основной валюте'), expense: z.number().nullable().describe('Расходы за период в основной валюте'), currency: z.string().nullable().describe('Основная валюта'),
    items: z.array(z.object({
      id: z.string().describe('id'), no: z.number().describe('Номер'), date: z.string().describe('День'), kind: KIND.describe('Вид'), account: z.string().describe('Счёт'), to: z.string().nullable().describe('На какой счёт, если это перевод'), amount: z.number().nullable().describe('Сумма'), currency: z.string().nullable().describe('Валюта'), inMain: z.number().nullable().describe('В основной валюте'),
      category: z.string().nullable().describe('Статья'), team: z.string().nullable().describe('Команда'), project: z.string().nullable().describe('Проект'), partner: z.string().nullable().describe('Контрагент'), request: z.string().nullable().describe('id заявки'), comment: z.string().describe('Комментарий'), author: z.string().nullable().describe('Кто записал'), cancelled: z.string().nullable().describe('Почему отменена. null: действует'),
    })).describe('Операции, свежее сверху'),
    ...pageOutput,
  }),
  run: async (q, ctx) => {
    const query = new URLSearchParams({ limit: String(q.limit), offset: String(q.offset), cancelled: q.cancelled ? '1' : '0', ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}), ...(q.kind ? { kind: q.kind } : {}), ...(q.search ? { text: q.search } : {}) });
    if (q.account) query.set('accountId', (await findAccount(ctx, q.account)).id);
    if (q.category) query.set('categoryId', (await findCategory(ctx, q.category, q.kind === 'transfer' ? undefined : q.kind)).id);
    if (q.team) query.set('teamId', (await teamOf(ctx, q.team)).id);
    if (q.project) query.set('projectId', (await findProject(ctx, q.project)).id);
    const company = await findCompany(ctx, q.company);
    if (company) query.set('company', company.id);
    const r = await ctx.call<any>('GET', `/finance/operations?${query}`);
    // Комментарий и контрагент операции из процесса приходят из его заявки.
    if (await fromStrangers(ctx.sql, { requests: r.items.flatMap((o: any) => o.requestId ?? []) })) ctx.foreign();
    return {
      income: major(r.totals.income, r.main), expense: major(r.totals.expense, r.main), currency: r.main, total: r.total, next: nextOf(q.offset, r.items.length, r.total),
      items: r.items.map((o: any) => ({
        id: o.id, no: o.no, date: o.date, kind: o.kind, account: o.account, to: o.toAccount, amount: major(o.amount, o.currency), currency: o.currency, inMain: major(o.mainAmount, r.main), category: o.category, team: o.team, project: o.project, partner: o.partner, request: o.requestId, comment: o.comment,
        author: o.author, cancelled: o.cancelledAt ? (o.cancelReason ?? '') : null,
      })),
    };
  },
});

registerOperation({
  id: 'money.add', title: mark('Записать операцию'), about: mark('Доход, расход или перевод между своими счетами. Деньги в банке это не двигает: операция только записывается в CRM.'), scope: 'money', kind: 'write', effect: 'money', words: mark('записать расход доход оплату платёж потратили получили перевести между счетами add expense income transfer'),
  input: z.object({
    kind: KIND.describe('income: доход, expense: расход, transfer: перевод'), date: z.iso.date().optional().describe('День, ГГГГ-ММ-ДД. По умолчанию сегодня'), account: like.min(1).describe('Счёт: название или id'), to: like.optional().describe('Для transfer: на какой счёт'), amount: amountInput, currency: currencyInput.optional().describe('Валюта суммы. По умолчанию валюта счёта'),
    toAmount: z.number().optional().describe('Для transfer между валютами: сколько пришло. Без него посчитается по курсу'), category: like.optional().describe('Статья. Обязательна для дохода и расхода'), team: like.optional().describe('Команда'), project: like.optional().describe('Проект'), comment: z.string().max(1000).default('').describe('Комментарий'),
  }),
  example: { kind: 'expense', account: 'Касса', amount: 1500, category: 'Аренда', comment: 'Офис за ноябрь' },
  output: z.object({ id: z.string().describe('id операции'), no: z.number().describe('Номер'), unrated: z.boolean().describe('true: для валюты нет курса, поэтому в основной валюте сумма не посчитана') }), trace: (out) => ({ operation: out.id }), back: (out) => tr('Отменить: run money.cancel с operation: {no}', { no: String(out.no) }),
  run: async (q, ctx) => {
    if (q.kind !== 'transfer' && !q.category) throw bad(tr('Укажите статью'), { category: tr('Статья обязательна') });
    const r = await ctx.call<{ id: string; no: number; unrated: boolean }>('POST', '/finance/operations', {
      kind: q.kind, date: q.date ?? (await today(ctx)), accountId: (await findAccount(ctx, q.account)).id, toAccountId: q.to ? (await findAccount(ctx, q.to)).id : null, amount: q.amount, currency: q.currency ? needCurrency(q.currency) : null, toAmount: q.toAmount ?? null,
      categoryId: q.category && q.kind !== 'transfer' ? (await findCategory(ctx, q.category, q.kind)).id : null, teamId: q.team ? (await teamOf(ctx, q.team)).id : null, projectId: q.project ? (await findProject(ctx, q.project)).id : null, comment: q.comment,
    });
    return { id: r.id, no: r.no, unrated: r.unrated };
  },
});
registerOperation({
  id: 'money.cancel', title: mark('Отменить операцию'), about: mark('Операция остаётся в списке отменённой, остатки и отчёты её больше не считают. Отмена выплаты ведомости снова открывает ведомость для оплаты.'), scope: 'money', kind: 'remove', effect: 'money', words: mark('удалить платёж ошибочная операция возврат void cancel transaction'),
  input: z.object({ operation: z.union([z.string().min(1).max(60), z.number().int().positive()]).describe('Операция: номер или id'), reason: z.string().trim().min(1).max(500).describe('Почему') }), example: { operation: 125, reason: 'Записали дважды' },
  output: z.object({ id: z.string().describe('id операции'), no: z.number().describe('Номер') }), trace: (out) => ({ operation: out.id }), back: () => tr('Отмену не вернуть, но такую же операцию можно записать снова: run money.add'),
  run: async (q, ctx) => {
    const no = Number(String(q.operation).replace(/^№\s*/, ''));
    const [o] = isUuid(q.operation) ? await ctx.sql<{ id: string; no: number }[]>`select id, no from operations where id = ${q.operation}` : Number.isSafeInteger(no) ? await ctx.sql<{ id: string; no: number }[]>`select id, no from operations where no = ${no}` : [];
    if (!o) throw missing(tr('Такой операции нет'));
    await ctx.call('POST', `/finance/operations/${o.id}/cancel`, { reason: q.reason });
    return { id: o.id, no: Number(o.no) };
  },
});

// ——— Бюджет и месяцы ———

const budgetOf = (ctx: OperationContext, month: string, company: Named | null) => ctx.call<{ currency: string | null; items: { id: string; name: string; kind: 'income' | 'expense'; plan: number | null; fact: number; missing: number }[] }>('GET', `/finance/budget?month=${month}${company ? `&company=${company.id}` : ''}`);
registerOperation({
  id: 'money.budget', title: mark('Бюджет месяца'), about: mark('План и факт по статьям за месяц в основной валюте.'), scope: 'money', kind: 'read', words: mark('план факт бюджет перерасход статьи budget plan'), input: z.object({ month: monthInput, company: companyInput }), example: { month: '2026-11' },
  output: z.object({ currency: z.string().nullable().describe('Основная валюта'), items: z.array(refSchema.extend({ kind: z.enum(['income', 'expense']).describe('Доход или расход'), plan: z.number().nullable().describe('План. null: не задан'), fact: z.number().nullable().describe('Факт') })).describe('Статьи') }),
  run: async (q, ctx) => {
    const b = await budgetOf(ctx, q.month, await findCompany(ctx, q.company));
    return { currency: b.currency, items: b.items.filter((x) => x.plan !== null || x.fact).map((x) => ({ id: x.id, name: x.name, kind: x.kind, plan: major(x.plan, b.currency), fact: major(x.fact, b.currency) })) };
  },
});
registerOperation({
  id: 'money.plan', title: mark('Задать план бюджета'), about: mark('План одной или нескольких статей на месяц. copy_from_last берёт незаполненное из прошлого месяца.'), scope: 'money', kind: 'write', words: mark('бюджет план установить скопировать прошлый месяц set budget'),
  input: z.object({ month: monthInput, items: z.array(z.strictObject({ category: like.min(1).describe('Статья: название или id'), amount: z.number().min(0).nullable().describe('План в основной валюте. null: убрать') })).max(100).default([]).describe('Статьи и суммы'), copy_from_last: z.boolean().default(false).describe('true: сначала взять план прошлого месяца, заполненное не трогать'), company: companyInput }),
  example: { month: '2026-12', items: [{ category: 'Аренда', amount: 300000 }] },
  output: z.object({ month: z.string().describe('Месяц'), changed: z.number().describe('Сколько статей изменено'), before: z.array(z.object({ category: z.string().describe('Статья'), amount: z.number().nullable().describe('Был план') })).describe('Как было') }), trace: (out) => ({ month: out.month }),
  back: (out) => (out.before.length ? tr('Вернуть прежний план: write money.plan с items {items}', { items: JSON.stringify(out.before) }) : null),
  run: async (q, ctx) => {
    if (!q.items.length && !q.copy_from_last) throw bad(tr('Укажите items или copy_from_last'));
    const company = await findCompany(ctx, q.company);
    const old = await budgetOf(ctx, q.month, company);
    const own = company ? { company: company.id } : {};
    let n = 0;
    if (q.copy_from_last) n += (await ctx.call<{ copied: number }>('POST', '/finance/budget/copy', { month: q.month, ...own })).copied;
    const before = [];
    for (const x of q.items) {
      const c = await findCategory(ctx, x.category);
      await ctx.call('PUT', '/finance/budget', { month: q.month, categoryId: c.id, amount: x.amount, ...own });
      before.push({ category: c.name, amount: major(old.items.find((y) => y.id === c.id)?.plan, old.currency) });
      n++;
    }
    return { month: q.month, changed: n, before };
  },
});
registerOperation({
  id: 'money.month', title: mark('Закрыть или открыть месяц'), about: mark('В закрытом месяце операции не добавляют и не отменяют. Действует сразу для всех своих компаний.'), scope: 'money', kind: 'write', effect: 'money', words: mark('закрытие месяца период сверка close month'),
  input: z.object({ month: monthInput, closed: z.boolean().describe('true: закрыть, false: открыть') }), example: { month: '2026-11', closed: true }, output: z.object({ month: z.string().describe('Месяц'), closed: z.boolean().describe('Закрыт') }), trace: (out) => ({ month: out.month, closed: out.closed }),
  back: (out) => tr('Вернуть: run money.month с closed: {value}', { value: String(!out.closed) }),
  run: async (q, ctx) => {
    await ctx.call('POST', `/finance/months/${q.month}/${q.closed ? 'close' : 'open'}`);
    return { month: q.month, closed: q.closed };
  },
});

// ——— Курсы ———

const setOf = async (ctx: OperationContext, wanted: string | undefined) => {
  const list = await ctx.sql<(Named & { parent_id: string | null })[]>`select id, key, name, parent_id from rate_sets where archived_at is null order by position, name`;
  return wanted ? choose(list, wanted, tr('Набора курсов «{name}» нет', { name: wanted })) : list.find((s) => s.key === 'main')!;
};
registerOperation({
  id: 'rates.set', title: mark('Поставить свой курс'), about: mark('Сколько основной валюты стоит единица другой: сейчас или с прошлой даты. rate: null снимает свой курс у набора, который считается от другого. Посмотреть курс: rates.get.'), scope: 'money', kind: 'write', effect: 'money', words: mark('изменить курс валюты доллар установить exchange rate'),
  input: z.object({ currency: currencyInput, rate: z.number().positive().nullable().describe('Сколько основной валюты стоит одна единица. null: снять свой курс'), set: like.optional().describe('Набор курсов: название или id. По умолчанию основной'), date: z.iso.date().optional().describe('С какой прошлой даты. По умолчанию с этой минуты'), sure: z.boolean().default(false).describe('true: курс верный, хотя отличается от прежнего больше чем в 3 раза') }),
  example: { currency: 'USD', rate: 520.5 }, output: z.object({ set: z.string().describe('Набор'), currency: z.string().describe('Валюта'), rate: z.number().nullable().describe('Новый курс'), before: z.number().nullable().describe('Был') }), trace: (out) => ({ currency: out.currency }),
  back: (out) => (out.before === null ? null : tr('Вернуть прежний: run rates.set с rate: {rate}', { rate: String(out.before) })),
  run: async (q, ctx) => {
    const code = needCurrency(q.currency);
    const s = await setOf(ctx, q.set);
    const r = await ctx.call<{ cells: Record<string, Record<string, { rate: number } | null>> }>('GET', '/finance/rates?all=1');
    // Свой курс берём из таблицы: память сервера обновляется на миг позже записи.
    const [own] = await ctx.sql<{ rate: number | null }[]>`select rate from rates where set_id = ${s.id} and code = ${code} and at <= now() order by at desc limit 1`;
    const before = own?.rate ? Number(own.rate) : (r.cells[s.id]?.[code]?.rate ?? null);
    if (q.rate === null) await ctx.call('POST', '/finance/rates/reset', { setId: s.id, code });
    else await ctx.call('PUT', '/finance/rates', { setId: s.id, code, rate: q.rate, ...(q.date ? { date: q.date } : {}), sure: q.sure });
    return { set: s.name, currency: code, rate: q.rate, before };
  },
});
registerOperation({
  id: 'rates.update', title: mark('Обновить курсы'), about: mark('Спросить источник прямо сейчас, посчитать операции, записанные без курса, и решить судьбу подозрительных курсов. doubts: курсы, которые резко изменились и ждут решения.'), scope: 'money', kind: 'write', effect: 'money', own: true, words: mark('обновить курс источник подозрительный refresh rates'),
  input: z.object({ set: like.optional().describe('Набор курсов. По умолчанию основной'), fill: z.boolean().default(false).describe('true: посчитать в основной валюте операции, записанные до появления курса'), decide: z.array(z.strictObject({ currency: currencyInput, accept: z.boolean().describe('true: курс верный, false: оставить прежний') })).max(50).default([]).describe('Решения по подозрительным курсам') }), example: {},
  output: z.object({ filled: z.number().describe('Сколько операций посчитано'), error: z.string().nullable().describe('Что ответил источник, если не вышло'), doubts: z.array(z.object({ currency: z.string().describe('Валюта'), rate: z.number().describe('Прислали'), before: z.number().nullable().describe('Был') })).describe('Ждут решения') }), trace: (out) => ({ filled: out.filled }),
  run: async (q, ctx) => {
    const s = await setOf(ctx, q.set);
    const read = async () => (await ctx.call<{ doubts: { setId: string; code: string; rate: number; oldRate: number | null }[] }>('GET', '/finance/rates?all=1')).doubts.filter((d) => d.setId === s.id);
    const doubts = q.decide.length ? await read() : [];
    for (const x of q.decide) {
      const d = doubts.find((y) => y.code === needCurrency(x.currency));
      if (!d) throw missing(tr('Подозрительного курса {code} нет', { code: x.currency }));
      await ctx.call('POST', '/finance/rates/doubt', { setId: s.id, code: d.code, accept: x.accept, rate: d.rate });
    }
    const r = q.decide.length ? { error: null } : await ctx.call<{ error: string | null }>('POST', `/finance/rate-sets/${s.id}/update`);
    const { filled } = q.fill ? await ctx.call<{ filled: number }>('POST', '/finance/operations/fill') : { filled: 0 };
    return { filled, error: r.error, doubts: (await read()).map((d) => ({ currency: d.code, rate: d.rate, before: d.oldRate })) };
  },
});
