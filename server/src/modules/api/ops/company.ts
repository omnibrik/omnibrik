// Кто я, сотрудники, курсы, отчёты и настройка системы.
import { z } from 'zod';
import type { Directory } from '@crm/shared/directory';
import { later, mark, tr } from '@crm/shared/i18n';
import { findRate, isCurrency, type RateBook } from '@crm/shared/money';
import { EXTRA_IDS, EXTRAS } from '@crm/shared/operations';
import { kindOf, type Cell, type ReportItem, type ReportResult } from '@crm/shared/report';
import { rateAt } from '../../../core/rates.ts';
import { bad, forbidden } from '../../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../../core/operations.ts';
import { can } from '@crm/shared/rights';
import { applyConfig, exportDoc, planConfig, type RunOptions } from '../../config/engine.ts';
import { loadTemplate } from '../../config/templates.ts';
import { choose, isUuid, ref, refSchema, whoIs } from '../names.ts';
import { fromStrangers } from './strangers.ts';

registerScope({
  id: 'people', name: mark('Сотрудники'), about: mark('Имена, команды и роли сотрудников. С изменением: принять, перевести, указать отпуск, закрыть вход, сбросить пароль. Самих паролей в ответах нет'), levels: ['none', 'read', 'write'],
  caps: { write: ['users', 'teams'] },
});
registerScope({
  id: 'reports', name: mark('Отчёты'), about: mark('Считать сохранённые отчёты'), levels: ['none', 'read'],
  objects: async (db) => db<{ id: string; name: string }[]>`select id, name from reports where archived_at is null order by lower(name)`,
});
registerScope({ id: 'config', name: mark('Настройка системы'), about: mark('Базы, поля, процессы, меню и остальное устройство через единый документ. Данных в нём нет. Процессы остаются черновиками, удалить ничего нельзя'), levels: ['none', 'read', 'write'] });

registerOperation({
  id: 'me.get', title: mark('Кто я'), about: mark('От чьего имени работает ключ и что ему разрешено. Хороший первый запрос для проверки.'), scope: null, kind: 'read', input: z.object({}), example: {},
  output: z.object({
    user: refSchema.describe('От чьего имени работает ключ'), team: refSchema.nullable().describe('Его команда'), key: z.string().describe('Название ключа'),
    scopes: z.record(z.string(), z.record(z.string(), z.enum(['none', 'read', 'write', 'remove']))).describe('Разрешения по разделам. * действует на всё, что не названо отдельно'), extras: z.array(z.enum(EXTRA_IDS)).describe(later(() => tr('Отдельные разрешения. {list}', { list: Object.entries(EXTRAS).map(([k, v]) => `${k}: ${tr(v.name).toLowerCase()}`).join(', ') }))),
  }),
  run: async (_input, ctx) => {
    const { user } = ctx.caller;
    return { user: { id: user.id, name: user.name }, team: ref(await whoIs(ctx, [user.teamId]), user.teamId), key: ctx.caller.via.name, scopes: ctx.rights.scopes, extras: ctx.rights.extras };
  },
});
registerOperation({
  id: 'people.list', title: mark('Сотрудники и команды'), about: mark('Кто работает в компании, в каких командах и с какими ролями.'), scope: 'people', kind: 'read', input: z.object({ search: z.string().max(200).default('').describe('Часть имени') }), example: {},
  output: z.object({
    people: z.array(refSchema.extend({ team: refSchema.nullable().describe('Команда'), roles: z.array(z.string()).describe('Роли'), agent: z.boolean().describe('Это ИИ-агент, а не человек') })).describe('Работающие сотрудники'),
    teams: z.array(refSchema.extend({ lead: refSchema.nullable().describe('Руководитель') })).describe('Команды'),
  }),
  run: async (q, ctx) => {
    const d = await ctx.call<Directory>('GET', '/directory');
    const names = new Map([...d.users, ...d.teams, ...d.roles].map((x) => [x.id, x.name]));

    const text = q.search.trim().toLowerCase();
    return {
      people: d.users.filter((u) => u.active && u.name.toLowerCase().includes(text)).map((u) => ({ id: u.id, name: u.name, team: ref(names, u.teamId), roles: u.roleIds.map((r) => names.get(r) ?? ''), agent: !!u.agent })),
      teams: d.teams.map((t) => ({ id: t.id, name: t.name, lead: ref(names, t.leadId) })),
    };
  },
});

const code = (what: string) => z.string().trim().toUpperCase().min(2).max(10).describe(what);
registerOperation({
  id: 'rates.get', title: mark('Курс валюты'), about: mark('Курс одной валюты к другой сейчас или на дату. С amount сразу пересчитывает сумму.'), scope: null, kind: 'read',
  input: z.object({ from: code(mark('Из какой валюты, код')), to: code(mark('В какую валюту, код')), amount: z.number().optional().describe('Сумма в основных единицах'), date: z.iso.date().optional().describe('На дату, ГГГГ-ММ-ДД. По умолчанию сейчас'), set: z.string().max(200).optional().describe('Набор курсов: название или id. По умолчанию основной') }),
  example: { from: 'USD', to: 'EUR', amount: 100 }, output: z.object({ from: z.string().describe('Из какой валюты'), to: z.string().describe('В какую валюту'), rate: z.number().describe('Сколько единиц to стоит одна единица from'), amount: z.number().nullable().describe('Пересчитанная сумма. null: сумму не прислали') }),
  run: async (q, ctx) => {
    for (const c of [q.from, q.to]) if (!isCurrency(c)) throw bad(tr('Валюты «{name}» нет в списке компании', { name: c }));
    const book = await ctx.call<RateBook>('GET', '/rates');
    const set = q.set ? choose(book.sets, q.set, tr('Набора курсов «{name}» нет', { name: q.set })).id : null;
    const rate = q.date ? (await rateAt(ctx.sql, q.from, q.to, q.date, set)).rate : findRate(book, q.from, q.to, set);
    if (!rate) throw bad(tr('Курса {from} к {to} нет. Его добавляют в разделе «Курсы»', { from: q.from, to: q.to }));
    return { from: q.from, to: q.to, rate, amount: q.amount === undefined ? null : Number((q.amount * rate).toPrecision(15)) };
  },
});

// ——— Отчёты ———

const reports = async (ctx: OperationContext) => (await ctx.call<ReportItem[]>('GET', '/reports')).filter((r) => !r.archived && ctx.may('reports', r.id));
registerOperation({
  id: 'reports.list', title: mark('Список отчётов'), about: mark('Сохранённые отчёты, открытые ключу.'), scope: 'reports', kind: 'read', input: z.object({}), example: {},
  output: z.object({ items: z.array(refSchema.extend({ about: z.string().describe('Описание'), source: z.string().describe('Откуда данные') })).describe('Отчёты') }),
  run: async (_input, ctx) => ({ items: (await reports(ctx)).map(({ id, name, about, source }) => ({ id, name, about, source })) }),
});
const amounts = z.array(z.object({ value: z.number().describe('Число'), currency: z.string().nullable().describe('Валюта. null: это не деньги') })).describe('Значение показателя. Несколько: суммы в разных валютах, складывать их нельзя');
const cells = (names: string[], list: Cell[]) => Object.fromEntries(names.map((n, i) => [n, (list[i] ?? []).map((a) => ({ value: a.v, currency: a.c }))]));
registerOperation({
  id: 'reports.run', title: mark('Посчитать отчёт'), about: mark('Числа сохранённого отчёта за период. Считаются по правам того, от чьего имени работает ключ, и только по открытым ключу базам и процессам.'), scope: 'reports', kind: 'read',
  input: z.object({
    report: z.string().min(1).max(200).describe('Отчёт: название или id'),
    period: z.strictObject({ kind: z.string().max(40).describe('Период: today, week, month, quarter, year и другие, как в отчёте; custom: свои даты'), from: z.iso.date().optional().describe('Начало для custom'), to: z.iso.date().optional().describe('Конец для custom, включительно') }).optional().describe('По умолчанию период самого отчёта'),
  }),
  example: { report: 'Продажи за месяц' },
  output: z.object({
    id: z.string().describe('id отчёта'), name: z.string().describe('Название'), range: z.object({ from: z.string().describe('С'), to: z.string().describe('По') }).nullable().describe('Даты'), measures: z.array(z.string()).describe('Показатели'),
    rows: z.array(z.object({ key: z.string().nullable().describe('Ключ группы'), label: z.string().describe('Группа'), values: z.record(z.string(), amounts).describe('Показатели'), parts: z.record(z.string(), z.record(z.string(), amounts)).optional().describe('Второй уровень группировки') })).describe('Группы'),
    total: z.record(z.string(), amounts).describe('Итого'), funnel: z.array(z.object({ label: z.string().describe('Этап'), count: z.number().describe('Дошли'), now: z.number().describe('Сейчас на этапе') })).nullable().describe('Воронка'), hidden: z.number().describe('Сколько показателей скрыто правами'),
    limit: z.string().nullable().describe('Предел просмотров базы кончился, и часть групп сложена в «Остальные». null: показаны все'),
  }),
  run: async (q, ctx) => {
    const r = choose(await reports(ctx), q.report, tr('Отчёта «{name}» нет, или он не открыт этому ключу', { name: q.report }));
    ctx.need('reports', r.id);
    const x = await ctx.call<ReportResult>('POST', `/data/reports/${r.id}/run`, q.period ? { period: q.period } : {});
    // Группа по тексту или по строке другой базы подписана тем, что в неё вписали, а вписать мог и клиент.
    const keys = (i: number) => (i ? x.columns : x.rows).flatMap((g) => g.key ?? []);
    const kinds = x.groups.map((g) => kindOf(g.field));
    if (kinds.some((k, i) => k === 'text' && keys(i).length) || (await fromStrangers(ctx.sql, { rows: kinds.flatMap((k, i) => (k === 'link' ? keys(i).filter(isUuid) : [])) }))) ctx.foreign();
    const names = x.measures.map((m, i) => (x.measures.findIndex((y) => y.name === m.name) === i ? m.name : `${m.name} (${m.id})`));
    const label = (key: string) => x.columns.find((c) => (c.key ?? '') === key)?.label ?? key;
    return {
      id: r.id, name: r.name, range: x.range, measures: names, total: cells(names, x.total), funnel: x.funnel?.map((f) => ({ label: f.label, count: f.count, now: f.now })) ?? null, hidden: x.hidden, limit: x.limit ?? null,
      rows: [...x.rows, ...(x.rest ? [x.rest] : [])].map((g) => ({ key: g.key, label: g.label, values: cells(names, g.cells), ...(g.parts ? { parts: Object.fromEntries(Object.entries(g.parts).map(([k, v]) => [label(k), cells(names, v)])) } : {}) })),
    };
  },
});

// ——— Настройка ———

/** Документ настройки проверяет права сам, поэтому работает от полных прав владельца, а ключ сужает его запретами. */
function setupUser(ctx: OperationContext) {
  if (!can(ctx.caller.user.access, 'settings')) throw forbidden(tr('Тому, от чьего имени работает ключ, нельзя менять настройки системы'));
  return ctx.caller.user;
}
const limitsOf = (ctx: OperationContext) => {
  const has = (x: (typeof EXTRA_IDS)[number]) => ctx.rights.extras.includes(x);
  return { publish: has('publish'), deny: ['loss', 'remove', ...(has('roles') ? [] : ['rights']), ...(has('code') ? [] : ['code'])] as ('rights' | 'code' | 'loss' | 'remove')[] };
};
const doc = z.record(z.string(), z.unknown()).describe('Документ настройки: { version, parts }. Как он устроен, видно в ответе config.get');
const planOutput = {
  changes: z.array(z.object({ path: z.string().describe('Адрес объекта в документе'), title: z.string().describe('Что изменится') })).describe('Изменения'), warnings: z.array(z.string()).describe('О чём стоит знать'), problems: z.array(z.string()).describe('Почему применить нельзя'),
  examples: z.array(z.object({ base: z.string().describe('Адрес базы'), name: z.string().describe('Название базы'), rows: z.array(z.string()).describe('Строки') })).describe('Примеры строк, которые есть в документе. Появятся с examples: true'),
};
const target = {
  doc: doc.optional(), template: z.string().max(200).optional().describe('Вместо doc: готовый шаблон, id из templates.list'),
  examples: z.boolean().default(false).describe('true: добавить и примеры строк: первые услуги, этапы. Только в базах, где строк ещё нет'),
};
/** Документ программы или готовый шаблон, подогнанный под эту систему. */
async function targetOf(ctx: OperationContext, q: { doc?: unknown; template?: string; examples: boolean }): Promise<{ doc: unknown; o: RunOptions }> {
  if (!q.doc === !q.template) throw bad(tr('Пришлите что-то одно: doc или template'));
  if (q.examples) ctx.need('bases', '*', 'write');
  if (!q.template) return { doc: q.doc, o: { ...limitsOf(ctx), examples: q.examples } };
  const { doc: ready, notes } = await loadTemplate(ctx.sql as never, q.template);
  return { doc: ready, o: { ...limitsOf(ctx), examples: q.examples, notes } };
}
const planOf = (p: Awaited<ReturnType<typeof planConfig>>['plan']) => ({ changes: p.changes.map((c) => ({ path: c.path, title: c.title })), warnings: p.warnings.map((w) => w.text), problems: p.problems.map((x) => x.text), examples: p.examples ?? [] });
registerOperation({
  id: 'config.get', title: mark('Устройство системы'), about: mark('Единый документ настройки: базы с полями, процессы, роли, меню. Людей, строк и секретов в нём нет.'), scope: 'config', kind: 'read',
  input: z.object({ pick: z.array(z.string().max(200)).max(200).optional().describe('Только эти разделы и объекты вместе с тем, от чего они зависят: ["bases"], ["processes.sale"]') }), example: { pick: ['bases'] }, output: z.object({ doc }),
  run: async (q, ctx) => ({ doc: (await exportDoc(ctx.sql as never, setupUser(ctx), { pick: q.pick })) as unknown as Record<string, unknown> }),
});
registerOperation({
  id: 'config.plan', title: mark('Что изменит документ'), about: mark('Сравнивает документ с системой и ничего не записывает. Возвращает stamp для config.apply.'), scope: 'config', kind: 'read', input: z.object(target), example: { doc: { version: 1, parts: {} } }, own: true,
  output: z.object({ stamp: z.string().describe('Отпечаток плана: с ним применяют именно то, что показано'), ...planOutput }),
  run: async (q, ctx) => {
    const { doc: wanted, o } = await targetOf(ctx, q);
    const { plan } = await planConfig(ctx.app, setupUser(ctx), wanted, o);
    return { stamp: plan.stamp, ...planOf(plan) };
  },
});
registerOperation({
  id: 'config.apply', title: mark('Применить документ'), about: mark('Меняет устройство системы целиком или никак. Изменение видно в истории настройки, вернуть его можно одной кнопкой.'), scope: 'config', kind: 'write', own: true,
  input: z.object({ ...target, stamp: z.string().max(200).describe('Отпечаток из config.plan') }), example: { doc: { version: 1, parts: {} }, stamp: '…' }, output: z.object({ history: z.number().nullable().describe('Номер записи в истории. null: менять было нечего'), ...planOutput }), trace: (out) => ({ history: out.history }),
  run: async (q, ctx) => {
    const { doc: wanted, o } = await targetOf(ctx, q);
    const r = await applyConfig(ctx.app, setupUser(ctx), wanted, { ...o, stamp: q.stamp, source: 'agent', label: ctx.caller.via.name });
    return { history: r.historyId, ...planOf(r.plan) };
  },
});
