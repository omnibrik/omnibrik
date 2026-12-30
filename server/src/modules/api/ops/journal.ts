// Журнал: кто, что и когда менял. Значений здесь нет, только названия и то, какие свойства поменялись: суммы и личные данные читаются в своих разделах со своими разрешениями.
import { z } from 'zod';
import type { Json, RowData } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { toMajor } from '@crm/shared/money';
import { registerOperation, registerScope } from '../../../core/operations.ts';
import { loadWorkdays, zoned } from '../../engine/time.ts';
import { findBase, isUuid, keyOf, keysInput, ref, refSchema, time, toOutput, whoIs } from '../names.ts';
import { findPerson } from './people.ts';
import { locateRow } from './rows.ts';
import { fromStrangers } from './strangers.ts';

registerScope({ id: 'journal', name: mark('Журнал'), about: mark('Кто, что и когда менял и кто какие строки открывал. Прежних и новых значений в ответах нет'), levels: ['none', 'read'], caps: { read: ['audit'] } });

/** Обычные слова вместо имён таблиц. Чего здесь нет, находится без about. */
const AREAS = {
  money: ['operation', 'account', 'category', 'project', 'budget', 'month', 'currency', 'rate', 'rate_set', 'rate_source', 'company', 'deduction'],
  pay: ['payroll', 'accrual', 'advance', 'pay_term', 'pay_scheme', 'pay_company', 'commission', 'commission_rule', 'grade', 'grade_line', 'promotion_rule'],
  people: ['user', 'team'], access: ['role', 'signin', 'key', 'secret', 'guard'], agents: ['agent', 'key'], rows: ['row', 'base', 'document'], setup: ['base', 'field', 'process', 'kind', 'section', 'report', 'menu', 'calculator', 'settings', 'brand', 'config', 'template'],
  requests: ['request', 'process'], clients: ['dialog', 'reply', 'mailbox', 'mail_optout'], services: ['connection', 'webhook', 'ai', 'give'],
} as const;
const AREA_IDS = Object.keys(AREAS) as [keyof typeof AREAS, ...(keyof typeof AREAS)[]];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Какие свойства поменялись. Самих значений не отдаём: среди них бывают суммы и личное. */
function changedKeys(data: unknown): string[] {
  if (!isObj(data)) return [];
  const { before, after } = data;
  if (isObj(before) && isObj(after)) return Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k])).slice(0, 40);
  return Array.isArray(data.fields) ? data.fields.map(String).slice(0, 40) : [];
}

registerOperation({
  id: 'journal.find', title: mark('Журнал действий'), about: mark('Кто, что и когда менял, свежее сверху: выплаты и операции, сотрудники, права, настройка, входы, выгрузки. Показывает, что поменялось, но не сами значения. Историю одной строки базы даёт rows.history, прежнюю настройку get_changes.'), scope: 'journal', kind: 'read',
  words: mark('кто менял изменил удалил создал вчера сегодня история действий выплаты зарплату права логи аудит who changed audit log'),
  input: z.object({
    about: z.enum(AREA_IDS).optional().describe('О чём: money операции, счета, бюджет, курсы; pay ведомости, начисления, ставки, комиссии; people сотрудники и команды; access роли, вход, ключи, секреты; agents что делали ИИ-агенты; rows строки и базы; setup настройка; requests заявки и процессы; clients переписка; services сервисы, веб-хуки, ИИ'),
    who: z.string().max(200).optional().describe('Кто: имя, логин или id'), action: z.string().max(60).optional().describe('Действие: create, change, delete, archive, restore, cancel, approve, pay, login, export, import, view_personal, reset_password и другие'),
    object: z.string().max(100).optional().describe('id того, что меняли'), search: z.string().max(200).default('').describe('Слова из названия: «ноябрь», имя сотрудника'), from: z.iso.date().optional().describe('С этого дня, ГГГГ-ММ-ДД'), to: z.iso.date().optional().describe('По этот день включительно'),
    before: z.number().int().optional().describe('Следующая страница: next из прошлого ответа'), limit: z.number().int().min(1).max(200).default(50).describe('Сколько записей, до 200'),
  }),
  example: { about: 'pay', from: '2026-11-01' },
  output: z.object({
    today: z.string().describe('Сегодня по часам компании'),
    items: z.array(z.object({ id: z.number().describe('Номер записи'), at: time.describe('Когда'), who: refSchema.nullable().describe('Кто. null: сделала сама система'), action: z.string().describe('Что сделали'), kind: z.string().describe('С чем: payroll ведомость, accrual начисление, operation операция, user сотрудник, role роль и другие'), object: z.string().nullable().describe('id того, что меняли'), title: z.string().describe('Название'), changed: z.array(z.string()).describe('Какие свойства поменялись') })).describe('Записи, свежее сверху'),
    next: z.number().nullable().describe('before для следующей страницы. null: дальше ничего нет'),
  }),
  run: async (q, ctx) => {
    const { timezone } = await loadWorkdays(ctx.sql);
    const who = q.who ? await findPerson(ctx, q.who) : null;
    const kinds = q.about ? AREAS[q.about] : null;
    const items: any[] = [];
    let before = q.before;
    let more = true;
    // Маршрут ищет по одному виду записей, а «выплаты» это несколько видов: читаем страницами, пока не наберём.
    for (let pages = 0; items.length <= q.limit && more && pages < 25; pages++) {
      const query = new URLSearchParams({ limit: kinds ? '200' : String(Math.min(200, q.limit + 1)), ...(who ? { userId: who.id } : {}), ...(q.action ? { action: q.action } : {}), ...(q.object ? { entityId: q.object } : {}), ...(q.search ? { search: q.search } : {}), ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}), ...(before ? { before: String(before) } : {}) });
      const r = await ctx.call<{ items: any[]; more: boolean }>('GET', `/audit?${query}`);
      items.push(...r.items.filter((x) => !kinds || (kinds as readonly string[]).includes(x.entity)));
      more = r.more;
      before = r.items.at(-1)?.id ?? before;
    }
    const page = items.slice(0, q.limit);
    const names = await whoIs(ctx, page.map((x) => x.userId));
    // Названием записи бывает имя клиента или заголовок его заявки.
    const ids = (kind: string) => page.filter((x) => x.entity === kind && isUuid(x.entityId)).map((x) => x.entityId as string);
    if (page.some((x) => x.entity === 'dialog') || (await fromStrangers(ctx.sql, { requests: ids('request'), rows: ids('row') }))) ctx.foreign();
    return {
      today: zoned(new Date(), timezone).date,
      items: page.map((x) => ({ id: Number(x.id), at: new Date(x.at).toISOString(), who: ref(names, x.userId), action: x.action, kind: x.entity, object: x.entityId, title: x.title, changed: changedKeys(x.data) })),
      next: items.length > q.limit ? Number(page.at(-1).id) : more && before ? Number(before) : null,
    };
  },
});

registerOperation({
  id: 'journal.views', title: mark('Кто что открывал'), about: mark('Кто смотрел строки баз, открывал карточки и скрытые значения. По человеку, базе или одной строке. Видно, открыл сам человек или его ИИ-агент либо программа.'), scope: 'journal', kind: 'read', words: mark('кто смотрел открывал клиента слив данных утечка подозрительное who viewed'),
  input: z.object({ who: z.string().max(200).optional().describe('Кто: имя, логин или id'), base: z.string().max(200).optional().describe('База: название или id'), row: z.guid().optional().describe('id строки'), kind: z.enum(['list', 'card', 'reveal']).optional().describe('list: строки в списках, card: открытые карточки, reveal: открытые скрытые значения'), via: z.enum(['person', 'program']).optional().describe('Чем открыто. person: сам человек, program: его ИИ-агент или программа по ключу'), limit: z.number().int().min(1).max(200).default(50).describe('Сколько записей, до 200') }),
  example: { kind: 'reveal' },
  output: z.object({ items: z.array(z.object({ at: time.describe('Когда'), who: refSchema.describe('Кто'), via: z.object({ id: z.string().describe('id подключения'), name: z.string().describe('Название'), agent: z.boolean().describe('true: ИИ-агент, false: программа по ключу') }).nullable().describe('Чем открыто от имени этого человека. null: открыл сам'), kind: z.string().describe('Что делал'), base: refSchema.nullable().describe('База'), row: z.string().nullable().describe('id строки'), no: z.number().nullable().describe('Номер строки'), count: z.number().describe('Сколько')})).describe('Записи, свежее сверху'), more: z.boolean().describe('Есть ещё') }),
  run: async (q, ctx) => {
    const base = q.base ? (isUuid(q.base) ? q.base : (await findBase(ctx, q.base)).base.id) : null;
    const query = new URLSearchParams({ limit: String(q.limit), ...(q.who ? { userId: (await findPerson(ctx, q.who)).id } : {}), ...(base ? { baseId: base } : {}), ...(q.row ? { rowId: q.row } : {}), ...(q.kind ? { kind: q.kind } : {}), ...(q.via ? { key: q.via === 'person' ? 'none' : 'any' } : {}) });
    const r = await ctx.call<{ items: any[]; more: boolean }>('GET', `/guard/log?${query}`);
    return { items: r.items.map((x) => ({ at: new Date(x.at).toISOString(), who: { id: x.userId, name: x.person }, via: x.via, kind: x.kind, base: x.baseId ? { id: x.baseId, name: x.base ?? '' } : null, row: x.rowId, no: x.no === null || x.no === undefined ? null : Number(x.no), count: Number(x.n ?? 1) })), more: r.more };
  },
});

registerOperation({
  id: 'rows.history', title: mark('История строки'), about: mark('Кто и когда менял одну строку базы, какие поля и на что. Закрытых для ключа полей в ответе нет.'), scope: 'bases', kind: 'read', words: mark('кто изменил клиента что было раньше прежнее значение row history'),
  input: z.object({ row: z.union([z.string().min(1).max(100), z.number().int().positive()]).describe('Строка: id или её номер, тогда нужна база'), base: z.string().max(200).optional().describe('База: название или id'), limit: z.number().int().min(1).max(100).default(30).describe('Сколько записей, до 100'), keys: keysInput }), example: { row: 12, base: 'Клиенты' },
  output: z.object({ items: z.array(z.object({ at: time.describe('Когда'), who: refSchema.nullable().describe('Кто'), event: z.string().describe('create: создана, change: изменена, delete: в корзину, restore: возвращена'), reason: z.string().optional().describe('Почему удалили'), request: z.string().nullable().describe('id заявки, если изменила она'), changes: z.array(z.object({ field: z.string().describe('Поле'), from: z.unknown().describe('Было'), to: z.unknown().describe('Стало') })).describe('Что поменялось') })).describe('Свежее сверху') }),
  run: async (q, ctx) => {
    const row = await locateRow(ctx, q.row, q.base);
    const s = await findBase(ctx, row.baseId);
    const h = await ctx.call<{ items: any[]; labels: Record<string, string> }>('GET', `/rows/${row.id}/history`);
    const items = h.items.slice(0, q.limit);
    const names = await whoIs(ctx, items.map((x) => x.userId));
    const field = (id: string) => s.fields.find((f) => f.id === id);
    const show = async (id: string, v: Json, currency: string | null): Promise<unknown> => {
      const f = field(id);
      if (v === null || v === undefined) return null;
      if (!f) return isUuid(v) ? ((await whoIs(ctx, [v])).get(v) ?? null) : v;
      if (typeof v === 'number' && currency) return toMajor(v, currency);
      const [out] = await toOutput(ctx, [f], [{ [f.id]: v } as RowData], { labels: h.labels });
      return Object.values(out)[0] ?? null;
    };
    const words: Record<string, string> = { '@owner': tr('Ответственный'), '@team': tr('Команда') };
    const out = [];
    for (const x of items) {
      const changes = [];
      for (const c of x.changes) changes.push({ field: field(c.field) ? keyOf(field(c.field)!, s.fields, q.keys === 'id') : (words[c.field] ?? c.field), from: await show(c.field, c.from, c.currency?.[0] ?? null), to: await show(c.field, c.to, c.currency?.[1] ?? null) });
      out.push({ at: new Date(x.at).toISOString(), who: ref(names, x.userId), event: x.event, ...(x.reason ? { reason: x.reason as string } : {}), request: x.requestId, changes });
    }
    // Кто-то из посторонних мог написать значения, которые здесь видны.
    if (await fromStrangers(ctx.sql, { rows: [row.id] })) ctx.foreign();
    return { items: out };
  },
});
