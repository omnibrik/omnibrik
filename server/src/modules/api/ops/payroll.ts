// Зарплата: ведомость, начисления, ставки, комиссии и уровни. Суммы в основных единицах.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { bad, conflict, missing } from '../../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../../core/operations.ts';
import { choose, isUuid, ref, refSchema, whoIs, type Named } from '../names.ts';
import { amountInput, companyInput, currencyInput, findAccount, findCompany, major, monthInput, needCurrency, today } from './money.ts';
import { findPerson } from './people.ts';
import { fromStrangers } from './strangers.ts';

registerScope({
  id: 'payroll', name: mark('Зарплата'), about: mark('Ведомость, начисления, ставки и комиссии сотрудников поимённо'), levels: ['none', 'read', 'write', 'remove'],
  caps: { read: ['payroll_prepare', 'payroll_approve', 'personal', 'motivation', 'finance_view'], write: ['finance_operate'] },
});
const personInput = z.string().min(1).max(200).describe('Сотрудник: имя, логин или id');
const kindInput = z.enum(['salary', 'advance']).default('salary').describe('salary: зарплата, advance: аванс');
const sheetInput = { month: monthInput, kind: kindInput, company: companyInput };
const STATUS = z.enum(['draft', 'review', 'approved', 'paid']);
const statusText = mark('Состояние: draft черновик, review на проверке, approved утверждена, paid выплачена');

interface Sheet {
  companyId: string;
  currency: string | null;
  payroll: { id: string; status: z.output<typeof STATUS>; rev: number; warnings: string[] } | null;
  people: { userId: string; teamId: string | null; currency: string; total: number | null; main: number | null; days: number | null; daysTotal: number | null; lines: { kind: string; amount: number; currency: string }[]; gaps: string[] }[];
  total: number | null;
  gaps: string[];
  free: number;
  why: string | null;
}
async function sheetsOf(ctx: OperationContext, q: { month: string; kind: string; company?: string }): Promise<Sheet[]> {
  const company = await findCompany(ctx, q.company);
  const r = await ctx.call<Sheet & { sheets: Sheet[] | null }>('GET', `/finance/payrolls/${q.month}?kind=${q.kind}${company ? `&company=${company.id}` : ''}`);
  return r.sheets ?? [r];
}
/** Одна ведомость: если компаний несколько, нужно назвать какую. */
async function oneSheet(ctx: OperationContext, q: { month: string; kind: string; company?: string }): Promise<Sheet & { payroll: NonNullable<Sheet['payroll']> }> {
  const made = (await sheetsOf(ctx, q)).filter((s) => s.payroll);
  if (!made.length) throw missing(tr('Ведомости за {month} ещё нет. Соберите её: write payroll.build', { month: q.month }));
  if (made.length > 1) throw bad(tr('Ведомостей за этот месяц несколько. Укажите company'));
  return made[0] as Sheet & { payroll: NonNullable<Sheet['payroll']> };
}

registerOperation({
  id: 'payroll.get', title: mark('Зарплатная ведомость'), about: mark('Кому и сколько к выплате за месяц, из чего сложилось, в каком состоянии ведомость и что мешает утвердить.'), scope: 'payroll', kind: 'read', words: mark('зарплата выплаты сколько платить людям ведомость аванс salary payroll wages'),
  input: z.object(sheetInput), example: { month: '2026-11' },
  output: z.object({
    sheets: z.array(z.object({
      id: z.string().nullable().describe('id ведомости. null: ещё не собрана'), company: refSchema.nullable().describe('Компания'), status: STATUS.nullable().describe(statusText), currency: z.string().nullable().describe('Валюта итога'), total: z.number().nullable().describe('Всего к выплате в основной валюте'), free: z.number().describe('Сколько начислений ещё не вошло в ведомость'),
      warnings: z.array(z.string()).describe('На что обратить внимание'), why: z.string().nullable().describe('Почему сейчас нельзя утвердить'),
      people: z.array(z.object({ person: refSchema.describe('Сотрудник'), team: refSchema.nullable().describe('Команда'), total: z.number().nullable().describe('К выплате. null: не хватает курса'), currency: z.string().describe('Валюта выплаты'), days: z.string().nullable().describe('Отработано дней из рабочих'), lines: z.array(z.object({ kind: z.string().describe('salary ставка, hours часы, base доплата, task задачи, percent комиссия, bonus премия, penalty штраф, advance аванс'), amount: z.number().nullable().describe('Сумма'), currency: z.string().describe('Валюта') })).describe('Из чего сложилось') })).describe('Люди'),
    })).describe('По ведомости на каждую свою компанию'),
  }),
  run: async (q, ctx) => {
    const list = await sheetsOf(ctx, q);
    const names = await whoIs(ctx, list.flatMap((s) => s.people.flatMap((p) => [p.userId, p.teamId])));
    const companies = new Map((await ctx.sql<Named[]>`select id, name from companies`).map((c) => [c.id, c.name]));
    return {
      sheets: list.map((s) => ({
        id: s.payroll?.id ?? null, company: companies.has(s.companyId) ? { id: s.companyId, name: companies.get(s.companyId)! } : null, status: s.payroll?.status ?? null, currency: s.currency, total: major(s.total, s.currency), free: s.free, warnings: [...(s.payroll?.warnings ?? []), ...s.gaps.map((g) => tr('Нет курса {code}', { code: g }))], why: s.why,
        people: s.people.map((p) => ({ person: ref(names, p.userId)!, team: ref(names, p.teamId), total: major(p.total, p.currency), currency: p.currency, days: p.daysTotal ? tr('{a} из {b}', { a: p.days ?? 0, b: p.daysTotal }) : null, lines: p.lines.map((l) => ({ kind: l.kind, amount: major(l.amount, l.currency), currency: l.currency })) })),
      })),
    };
  },
});
registerOperation({
  id: 'payroll.slip', title: mark('Начисления сотрудника'), about: mark('Все начисления одного человека в ведомости месяца: за что, сколько, кто внёс. Здесь же id начислений для payroll.drop.'), scope: 'payroll', kind: 'read', words: mark('премия штраф расчётный лист начисления человеку payslip bonus'),
  input: z.object({ ...sheetInput, person: personInput }), example: { month: '2026-11', person: 'Анна' },
  output: z.object({ total: z.number().nullable().describe('К выплате'), currency: z.string().describe('Валюта выплаты'), items: z.array(z.object({ id: z.string().describe('id начисления'), kind: z.string().describe('Вид'), amount: z.number().nullable().describe('Сумма'), currency: z.string().describe('Валюта'), date: z.string().describe('День'), comment: z.string().describe('За что'), author: z.string().nullable().describe('Кто внёс') })).describe('Начисления') }),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    const s = await oneSheet(ctx, q);
    const r = await ctx.call<any>('GET', `/finance/payrolls/${s.payroll.id}/people/${p.id}`);
    const item = r.item ?? s.people.find((x) => x.userId === p.id);
    return { total: major(item?.total, item?.currency), currency: item?.currency ?? s.currency ?? '', items: r.accruals.map((a: any) => ({ id: a.id, kind: a.kind, amount: major(a.amount, a.currency), currency: a.currency, date: a.date, comment: a.comment, author: a.author })) };
  },
});

registerOperation({
  id: 'payroll.build', title: mark('Собрать ведомость'), about: mark('Черновик ведомости за месяц из ставок, часов и начислений. Уже собранную, но не утверждённую пересчитывает заново. Никому ничего не платит.'), scope: 'payroll', kind: 'write', words: mark('посчитать зарплату сформировать ведомость пересчитать calculate payroll'),
  input: z.object(sheetInput), example: { month: '2026-11' }, output: z.object({ payrolls: z.array(z.string()).describe('id ведомостей') }), trace: (out) => ({ payrolls: out.payrolls }),
  run: async (q, ctx) => {
    const made = (await sheetsOf(ctx, q)).filter((s) => s.payroll);
    const open = made.filter((s) => s.payroll!.status === 'draft' || s.payroll!.status === 'review');
    if (made.length && !open.length) throw conflict(tr('Ведомость за {month} уже утверждена', { month: q.month }));
    for (const s of open) await ctx.call('POST', `/finance/payrolls/${s.payroll!.id}/rebuild`);
    if (open.length) return { payrolls: open.map((s) => s.payroll!.id) };
    const company = await findCompany(ctx, q.company);
    return { payrolls: (await ctx.call<{ ids: string[] }>('POST', '/finance/payrolls', { month: q.month, kind: q.kind, ...(company ? { company: company.id } : {}) })).ids };
  },
});
registerOperation({
  id: 'payroll.move', title: mark('Провести ведомость дальше'), about: mark('review отправляет на проверку, back возвращает на доработку, approve утверждает суммы, pay записывает выплату со счёта. Может ли утвердить тот, кто ведомость собирал, и можно ли вернуть уже утверждённую, решают правила компании: payrollSelf и payrollReturn в разделе choices.'), scope: 'payroll', kind: 'write', words: mark('утвердить зарплату выплатить отправить на проверку approve pay salaries'),
  input: z.object({ ...sheetInput, to: z.enum(['review', 'back', 'approve', 'pay']).describe('Что сделать'), comment: z.string().max(1000).default('').describe('Для back: что поправить'), account: z.string().max(200).optional().describe('Для pay: с какого счёта'), date: z.iso.date().optional().describe('Для pay: каким днём') }),
  example: { month: '2026-11', to: 'approve' }, output: z.object({ id: z.string().describe('id ведомости'), status: STATUS.describe(statusText) }), trace: (out) => ({ payroll: out.id, status: out.status }),
  back: (out) => (out.status === 'paid' ? tr('Отменить выплату: run money.cancel с номером её операции') : null),
  run: async (q, ctx) => {
    if (q.to === 'approve' || q.to === 'pay') ctx.effect('money');
    const s = await oneSheet(ctx, q);
    // Возврат утверждённой снимает фиксацию сумм, вычтенных авансов и удержаний.
    if (q.to === 'back' && s.payroll.status === 'approved') ctx.effect('money');
    if (q.to === 'pay' && !q.account) throw bad(tr('Укажите счёт, с которого платить'), { account: tr('Нужен счёт') });
    const body = q.to === 'back' ? { comment: q.comment } : q.to === 'approve' ? { rev: s.payroll.rev } : q.to === 'pay' ? { accountId: (await findAccount(ctx, q.account!)).id, ...(q.date ? { date: q.date } : {}) } : {};
    await ctx.call('POST', `/finance/payrolls/${s.payroll.id}/${q.to}`, body);
    return { id: s.payroll.id, status: ({ review: 'review', back: 'draft', approve: 'approved', pay: 'paid' } as const)[q.to] };
  },
});
registerOperation({
  id: 'payroll.accrue', title: mark('Начислить сотруднику'), about: mark('Премия, штраф, комиссия или оплата задачи: войдёт в ведомость месяца. Штраф пишется положительной суммой.'), scope: 'payroll', kind: 'write', effect: 'money', words: mark('премия бонус штраф начисление удержать доплатить bonus fine accrual'),
  input: z.object({ person: personInput, kind: z.enum(['bonus', 'penalty', 'percent', 'task']).describe('bonus премия, penalty штраф, percent комиссия, task за задачу'), amount: amountInput, currency: currencyInput.optional().describe('Валюта. По умолчанию основная'), month: monthInput.optional().describe('За какой месяц, ГГГГ-ММ. По умолчанию нынешний'), comment: z.string().trim().min(1).max(500).describe('За что') }),
  example: { person: 'Анна', kind: 'bonus', amount: 5000, comment: 'За ноябрь' }, output: z.object({ id: z.string().describe('id начисления') }), trace: (out) => ({ accrual: out.id }), back: (out) => tr('Убрать: run payroll.drop с accrual: "{id}"', { id: out.id }),
  run: async (q, ctx) => ({ id: (await ctx.call<{ id: string }>('POST', '/finance/accruals', { userId: (await findPerson(ctx, q.person)).id, kind: q.kind, amount: q.amount, currency: q.currency ? needCurrency(q.currency) : null, month: q.month ?? (await today(ctx)).slice(0, 7), comment: q.comment })).id }),
});
registerOperation({
  id: 'payroll.drop', title: mark('Убрать начисление'), about: mark('Удаляет премию, штраф или другое начисление, пока ведомость не утверждена.'), scope: 'payroll', kind: 'remove', effect: 'money', words: mark('отменить премию штраф убрать начисление remove bonus'),
  input: z.object({ accrual: z.guid().describe('id начисления из payroll.slip') }), example: { accrual: '0199f1c0-0000-7000-8000-000000000000' }, output: z.object({ id: z.string().describe('id начисления') }), trace: (out) => ({ accrual: out.id }),
  run: async (q, ctx) => {
    await ctx.call('DELETE', `/finance/accruals/${q.accrual}`);
    return { id: q.accrual };
  },
});
registerOperation({
  id: 'payroll.person', title: mark('Как платить сотруднику'), about: mark('Схема оплаты и ставка часа с даты, своя компания-плательщик, валюта или сумма выплаты в ведомости месяца, списание остатка аванса. Меняет только присланное.'), scope: 'payroll', kind: 'write', effect: 'money', words: mark('ставка оклад почасовая схема оплаты валюта выплаты аванс списать кто платит salary rate currency'),
  input: z.object({
    person: personInput, from: z.iso.date().optional().describe('С какого дня действует новая схема. По умолчанию с сегодняшнего'), scheme: z.string().max(200).optional().describe('Схема оплаты: название или id'), hour_rate: z.number().positive().optional().describe('Ставка за час, если схема почасовая'), currency: currencyInput.optional().describe('Валюта ставки часа'), by_level: z.boolean().default(false).describe('true: ставку часа берёт из уровня сотрудника'),
    drop_scheme: z.boolean().default(false).describe('true: убрать схему, назначенную с дня from'), payer: z.string().max(200).optional().describe('Какая своя компания платит, начиная с месяца month'), month: monthInput.optional().describe('Месяц ведомости или начала для payer, ГГГГ-ММ'), kind: kindInput,
    payout_currency: currencyInput.optional().describe('Валюта выплаты в ведомости month'), advance_amount: z.number().min(0).nullable().optional().describe('Сумма аванса в ведомости month. null: снова по правилу'), forgive_advance: z.string().trim().min(1).max(500).optional().describe('Больше не вычитать остаток выданного аванса: причина'),
  }),
  example: { person: 'Анна', scheme: 'Почасовая', hour_rate: 2500 }, output: z.object({ id: z.string().describe('id сотрудника'), done: z.array(z.string()).describe('Что изменено') }), trace: (out) => ({ user: out.id }),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    const done: string[] = [];
    const from = q.from ?? (await today(ctx));
    if (q.scheme) {
      const s = choose(await ctx.sql<Named[]>`select id, name from pay_schemes where archived_at is null order by name`, q.scheme, tr('Схемы оплаты «{name}» нет', { name: q.scheme }));
      await ctx.call('POST', '/finance/pay-terms', { userId: p.id, schemeId: s.id, from, rate: q.hour_rate ?? null, currency: q.currency ? needCurrency(q.currency) : null, byLevel: q.by_level });
      done.push(tr('Схема «{name}» с {day}', { name: s.name, day: from }));
    }
    if (q.drop_scheme) {
      const t = (await ctx.call<{ id: string; userId: string; from: string }[]>('GET', '/finance/pay-terms')).find((x) => x.userId === p.id && x.from === from);
      if (!t) throw missing(tr('Схемы, назначенной с этого дня, нет'));
      await ctx.call('DELETE', `/finance/pay-terms/${t.id}`);
      done.push(tr('Схема с {day} убрана', { day: from }));
    }
    if (q.payer) {
      const c = (await findCompany(ctx, q.payer))!;
      await ctx.call('POST', '/finance/pay-companies', { userId: p.id, companyId: c.id, from: q.month ?? from.slice(0, 7) });
      done.push(tr('Платит «{name}»', { name: c.name }));
    }
    if (q.payout_currency || q.advance_amount !== undefined) {
      if (!q.month) throw bad(tr('Укажите month: в какой ведомости менять выплату'));
      const sheet = await oneSheet(ctx, { month: q.month, kind: q.kind, company: q.payer });
      await ctx.call('PUT', `/finance/payrolls/${sheet.payroll.id}/people/${p.id}`, { ...(q.payout_currency ? { currency: needCurrency(q.payout_currency) } : {}), ...(q.advance_amount === undefined ? {} : { amount: q.advance_amount }) });
      done.push(tr('Выплата в ведомости изменена'));
    }
    if (q.forgive_advance) {
      const list = (await ctx.call<{ id: string; userId: string }[]>('GET', '/finance/advances')).filter((x) => x.userId === p.id);
      if (!list.length) throw missing(tr('Невозвращённых авансов у сотрудника нет'));
      for (const a of list) await ctx.call('POST', `/finance/advances/${a.id}/close`, { reason: q.forgive_advance });
      done.push(tr('Остаток аванса больше не вычитается'));
    }
    if (!done.length) throw bad(tr('Не сказано, что менять'));
    return { id: p.id, done };
  },
});

// ——— Мотивация поимённо ———

registerOperation({
  id: 'motivation.grade', title: mark('Поменять уровень сотрудника'), about: mark('Уровень в линейке решает ставку комиссии и часа. Сами линейки и уровни настраиваются документом, разделы gradeLines и grades.'), scope: 'payroll', kind: 'write', effect: 'money', words: mark('повысить понизить грейд уровень джун мидл сеньор promote grade level'),
  input: z.object({ person: personInput, grade: z.string().min(1).max(200).nullable().describe('Уровень: название или id. null: снять'), line: z.string().max(200).optional().describe('Линейка, если уровни в разных линейках называются одинаково'), reason: z.string().trim().min(1).max(1000).describe('Почему') }), example: { person: 'Анна', grade: 'Мидл', reason: 'Полгода без ошибок' },
  output: z.object({ id: z.string().describe('id сотрудника'), grade: refSchema.nullable().describe('Новый уровень'), before: refSchema.nullable().describe('Был') }), trace: (out) => ({ user: out.id }), back: (out) => tr('Вернуть: run motivation.grade с grade: {name}', { name: out.before ? `"${out.before.name}"` : 'null' }),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    const lines = await ctx.sql<Named[]>`select id, key, name from grade_lines where archived_at is null order by name`;
    const line = q.line ? choose(lines, q.line, tr('Линейки «{name}» нет', { name: q.line })) : null;
    const grades = await ctx.sql<(Named & { line_id: string })[]>`select g.id, g.key, g.name, g.line_id from grades g join grade_lines l on l.id = g.line_id and l.archived_at is null where g.archived_at is null ${line ? ctx.sql`and g.line_id = ${line.id}` : ctx.sql``} order by g.position`;
    const next = q.grade === null ? null : choose(grades, q.grade, tr('Уровня «{name}» нет', { name: q.grade }));
    const lineId = next?.line_id ?? line?.id ?? (lines.length === 1 ? lines[0].id : null);
    if (!lineId) throw bad(tr('Укажите line: в какой линейке снять уровень'));
    const [was] = await ctx.sql<{ id: string; name: string }[]>`select g.id, g.name from current_grades x join grades g on g.id = x.grade_id where x.user_id = ${p.id} and x.line_id = ${lineId}`;
    await ctx.call('POST', `/motivation/users/${p.id}/grade`, { lineId, gradeId: next?.id ?? null, reason: q.reason });
    return { id: p.id, grade: next && { id: next.id, name: next.name }, before: was ? { ...was } : null };
  },
});
registerOperation({
  id: 'motivation.fill', title: mark('Поставить первый уровень всем с ролью'), about: mark('Когда линейку привязали к роли, а люди уже работали: каждый, у кого уровня ещё нет, получает первый.'), scope: 'payroll', kind: 'write', effect: 'money', words: mark('начальный уровень всем сотрудникам линейка initial grade everyone'),
  input: z.object({ line: z.string().min(1).max(200).describe('Линейка: название или id') }), example: { line: 'Продажи' }, output: z.object({ people: z.number().describe('Скольким поставлен уровень') }), trace: (out) => ({ people: out.people }),
  run: async (q, ctx) => ctx.call<{ people: number }>('POST', `/motivation/lines/${choose(await ctx.sql<Named[]>`select id, key, name from grade_lines where archived_at is null order by name`, q.line, tr('Линейки «{name}» нет', { name: q.line })).id}/fill`),
});
registerOperation({
  id: 'motivation.commissions', title: mark('Начисленные комиссии'), about: mark('Кому, по какому правилу и сколько начислено. problem: true показывает те, что не посчитались.'), scope: 'payroll', kind: 'read', words: mark('комиссия процент с продаж начислено commissions'),
  input: z.object({ month: monthInput.optional(), person: personInput.optional(), problem: z.boolean().default(false).describe('Только те, что не посчитались'), page: z.number().int().min(0).max(1000).default(0).describe('Страница с нуля') }), example: { month: '2026-11' },
  output: z.object({ items: z.array(z.record(z.string(), z.unknown())).describe('Начисления: id, сотрудник, правило, заявка, сумма, день и почему не посчиталось'), more: z.boolean().describe('Есть ещё') }),
  run: async (q, ctx) => {
    const r = await ctx.call<{ rows: Record<string, unknown>[]; more: boolean }>('GET', `/motivation/commissions?${new URLSearchParams({ page: String(q.page), ...(q.month ? { month: q.month } : {}), ...(q.person ? { userId: (await findPerson(ctx, q.person)).id } : {}), ...(q.problem ? { problem: 'true' } : {}) })}`);
    if (await fromStrangers(ctx.sql, { requests: r.rows.flatMap((x) => (typeof x.requestId === 'string' ? x.requestId : [])) })) ctx.foreign();
    return { items: r.rows, more: r.more };
  },
});
registerOperation({
  id: 'motivation.commission', title: mark('Исправить комиссию'), about: mark('reverse отменяет начисленную комиссию обратным начислением, retry считает заново ту, которой не хватило курса.'), scope: 'payroll', kind: 'write', effect: 'money', words: mark('отменить комиссию пересчитать reverse commission'),
  input: z.object({ commission: z.guid().describe('id из motivation.commissions'), action: z.enum(['reverse', 'retry']).describe('reverse: отменить, retry: посчитать снова'), reason: z.string().max(1000).default('').describe('Для reverse: почему') }), example: { commission: '0199f1c0-0000-7000-8000-000000000000', action: 'retry' }, output: z.object({ id: z.string().describe('id комиссии') }), trace: (out) => ({ commission: out.id }),
  run: async (q, ctx) => {
    if (!isUuid(q.commission)) throw missing(tr('Такой комиссии нет'));
    await ctx.call('POST', `/motivation/commissions/${q.commission}/${q.action}`, q.action === 'reverse' ? { reason: q.reason } : {});
    return { id: q.commission };
  },
});
