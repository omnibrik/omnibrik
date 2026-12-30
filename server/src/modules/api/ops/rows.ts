// Операции с базами и строками.
import { z } from 'zod';
import { isCovered, parseValue, type FieldDef, type RowData } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { config } from '../../../config.ts';
import { AppError, bad, missing } from '../../../core/errors.ts';
import { ChoiceError, registerOperation, registerScope, type OperationContext } from '../../../core/operations.ts';
import { holdBase } from '../../../core/rows.ts';
import { titleOf, type Sight } from '../../bases/common.ts';
import {
  describeFields, fieldNames, fieldSchema, filterInput, findBase, findField, isUuid, keysInput, limitOutput, named, nextOf, ownerAndTeam, ownerInput, pageOutput, paging, ref, refSchema, time, toFilter, toOutput, toStored, valuesInput, valuesOutput, whoIs,
} from '../names.ts';
import { fromStrangers } from './strangers.ts';

registerScope({
  id: 'bases', name: mark('Базы'), about: mark('Строки выбранных баз: искать, читать, создавать, менять, удалять в корзину'),
  objects: async (db) => db<{ id: string; name: string }[]>`select id, name from bases where archived_at is null order by position, name`,
});

export const baseInput = z.string().min(1).max(200).describe('База: название или id');
export const rowOutput = z.object({
  id: z.string().describe('id строки'),
  no: z.number().describe('Номер строки в базе'),
  title: z.string().describe('Название строки'),
  base: refSchema.describe('База'),
  url: z.string().describe('Адрес строки в CRM'),
  owner: refSchema.nullable().describe('Ответственный'),
  team: refSchema.nullable().describe('Команда строки'),
  author: refSchema.nullable().describe('Кто создал'),
  version: z.number().describe('Версия: растёт с каждой правкой'),
  createdAt: time.describe('Создана'),
  updatedAt: time.describe('Изменена'),
  fields: valuesOutput,
});
const itemsOutput = z.object({ items: z.array(rowOutput).describe('Строки в том же порядке, что в запросе') });

export const rowUrl = (baseId: string, rowId: string) => `${config.publicUrl}/bases/${baseId}?row=${rowId}`;
export interface RawRow {
  id: string;
  no: number;
  data: RowData;
  ownerId: string | null;
  teamId: string | null;
  authorId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
type Reply = { row: RawRow; labels: Record<string, string> };

export async function showRows(ctx: OperationContext, s: Sight, rows: RawRow[], labels: Record<string, string>, byId: boolean, only?: FieldDef[]) {
  const fields = await toOutput(ctx, only ?? s.fields, rows.map((r) => r.data), { labels, byId });
  const names = await whoIs(ctx, rows.flatMap((r) => [r.ownerId, r.teamId, r.authorId]));
  if (await fromStrangers(ctx.sql, { rows: rows.map((r) => r.id) })) ctx.foreign();
  return rows.map((r, i) => ({
    id: r.id, no: r.no, title: titleOf(s, r), base: { id: s.base.id, name: s.base.name }, url: rowUrl(s.base.id, r.id), owner: ref(names, r.ownerId), team: ref(names, r.teamId), author: ref(names, r.authorId),
    version: r.version, createdAt: r.createdAt, updatedAt: r.updatedAt, fields: fields[i],
  }));
}
const traced = (out: z.output<typeof itemsOutput>) => ({ base: out.items[0]?.base.id ?? null, rows: out.items.map((r) => r.id) });
/** В пакете ошибка называет строку, в которой она случилась. */
const at = (i: number, n: number) => (n > 1 ? `items.${i}.` : '');

registerOperation({
  id: 'bases.list', title: mark('Список баз'), about: mark('Какие базы открыты ключу. Начните с неё, если не знаете названий.'), scope: 'bases', kind: 'read',
  input: z.object({}), example: {},
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id базы'), name: z.string().describe('Название'), about: z.string().describe('Описание'), rows: z.number().nullable().describe('Сколько строк видно. null: строки этой базы читать нельзя'), access: z.enum(['read', 'write', 'remove']).describe('Что разрешено ключу') })).describe('Базы') }),
  run: async (_input, ctx) => {
    const { bases } = await ctx.call<{ bases: { id: string; name: string; about: string; count: number | null }[] }>('GET', '/bases');
    return { items: bases.filter((b) => ctx.may('bases', b.id)).map((b) => ({ id: b.id, name: b.name, about: b.about, rows: b.count, access: ctx.may('bases', b.id, 'remove') ? 'remove' as const : ctx.may('bases', b.id, 'write') ? 'write' as const : 'read' as const })) };
  },
});
registerOperation({
  id: 'bases.get', title: mark('Поля базы'), about: mark('Какие поля есть в базе, какого они типа, какие обязательны и какие варианты есть у списков. Вызовите перед тем, как писать строки.'), scope: 'bases', kind: 'read',
  input: z.object({ base: baseInput }), example: { base: 'Клиенты' },
  output: z.object({ id: z.string().describe('id базы'), name: z.string().describe('Название'), about: z.string().describe('Описание'), titleField: z.string().nullable().describe('Каким полем называется строка'), fields: z.array(fieldSchema).describe('Поля, открытые ключу') }),
  run: async ({ base }, ctx) => {
    const s = await findBase(ctx, base);
    return { id: s.base.id, name: s.base.name, about: s.base.about, titleField: s.fields.find((f) => f.id === s.base.titleField)?.name ?? null, fields: describeFields(s.fields, { writable: ctx.may('bases', s.base.id, 'write') ? s.writable : new Set(), ...(await fieldNames(ctx, s.fields)) }) };
  },
});

registerOperation({
  id: 'rows.find', title: mark('Найти строки'), about: mark('Строки базы по условию, поиску и порядку, постранично. Возвращает только те строки и поля, которые открыты ключу. Базу целиком читайте по номеру: sort по @no, а для следующей страницы filter @no gt последний номер. С offset строки сдвигаются, пока другие добавляют и удаляют свои.'), scope: 'bases', kind: 'read',
  input: z.object({
    base: baseInput, filter: filterInput.optional(), search: z.string().max(200).default('').describe('Поиск по всем полям сразу'),
    sort: z.array(z.strictObject({ field: z.string().max(200).describe('Поле: название, id или системное, например @created'), desc: z.boolean().default(false).describe('По убыванию') })).max(5).default([]).describe('Порядок. По умолчанию сначала новые'),
    fields: z.array(z.string().max(200)).max(200).optional().describe('Вернуть только эти поля. По умолчанию все'), keys: keysInput, ...paging(200, 50),
  }),
  example: { base: 'Клиенты', filter: [{ field: '@created', op: 'gte', value: '2026-01-01' }], limit: 10 },
  output: z.object({ items: z.array(rowOutput).describe('Строки'), ...pageOutput, limit: limitOutput }),
  run: async (q, ctx) => {
    const s = await findBase(ctx, q.base);
    const only = q.fields?.map((f) => findField(s.fields, f));
    const { rows, total, labels, limit } = await ctx.call<{ rows: RawRow[]; total: number; labels: Record<string, string>; limit?: { text: string } }>('POST', `/bases/${s.base.id}/query`, {
      filter: await toFilter(ctx, s.fields, q.filter), search: q.search, limit: q.limit, offset: q.offset, sort: q.sort.map((x) => ({ field: x.field.startsWith('@') ? x.field : findField(s.fields, x.field).id, desc: x.desc })),
    });
    return { items: await showRows(ctx, s, rows, labels, q.keys === 'id', only), total, next: nextOf(q.offset, rows.length, total), limit: limit?.text ?? null };
  },
});

/** Строка по id или по номеру внутри базы. */
export async function locateRow(ctx: OperationContext, row: string | number, base: string | undefined): Promise<{ id: string; baseId: string }> {
  if (isUuid(row)) {
    const [r] = await ctx.sql<{ id: string; base_id: string }[]>`select id, base_id from rows where id = ${row} and deleted_at is null`;
    if (!r || !ctx.may('bases', r.base_id, 'read')) throw missing(tr('Такой строки нет, или она не открыта этому ключу'));
    ctx.need('bases', r.base_id);
    return { id: r.id, baseId: r.base_id };
  }
  if (!base) throw bad(tr('По номеру строку можно найти только внутри базы: укажите base'));
  const no = Number(String(row).replace(/^№\s*/, ''));
  const s = await findBase(ctx, base);
  ctx.need('bases', s.base.id);
  const [r] = Number.isSafeInteger(no) ? await ctx.sql<{ id: string }[]>`select id from rows where base_id = ${s.base.id} and no = ${no} and deleted_at is null` : [];
  if (!r) throw missing(tr('Такой строки нет, или она не открыта этому ключу'));
  return { id: r.id, baseId: s.base.id };
}
export const rowRef = z.union([z.string().min(1).max(100), z.number().int().positive()]).describe('Строка: id или её номер, тогда нужна база');
export async function readRow(ctx: OperationContext, id: string, byId: boolean) {
  const r = await ctx.call<Reply & { baseId: string }>('GET', `/rows/${id}`);
  return (await showRows(ctx, await findBase(ctx, r.baseId), [r.row], r.labels, byId))[0];
}
registerOperation({
  id: 'rows.get', title: mark('Одна строка'), about: mark('Строка целиком со всеми открытыми полями.'), scope: 'bases', kind: 'read',
  input: z.object({ row: rowRef, base: baseInput.optional(), keys: keysInput }), example: { row: 12, base: 'Клиенты' }, output: rowOutput,
  run: async (q, ctx) => readRow(ctx, (await locateRow(ctx, q.row, q.base)).id, q.keys === 'id'),
});

registerOperation({
  id: 'rows.reveal', title: mark('Открыть скрытое значение'), about: mark('Секрет или скрытая часть телефона, почты и текста одной строки. Каждое открытие попадает в журнал и считается в пределе просмотров. Не вызывайте без прямой просьбы человека.'),
  scope: 'bases', kind: 'read', extra: 'secrets',
  input: z.object({ row: rowRef, base: baseInput.optional(), field: z.string().min(1).max(200).describe('Поле: название или id') }), example: { row: 12, base: 'Клиенты', field: 'Телефон' },
  output: z.object({ value: z.string().describe('Значение целиком') }),
  run: async (q, ctx) => {
    const row = await locateRow(ctx, q.row, q.base);
    const f = findField((await findBase(ctx, row.baseId)).fields, q.field);
    if (f.personal && !ctx.rights.extras.includes('personal')) throw missing(tr('Поля «{name}» нет, или оно не открыто этому ключу', { name: q.field }));
    if (!isCovered(f)) throw bad(tr('Поле «{name}» не скрыто: его значение есть в rows.get', { name: f.name }));
    if (await fromStrangers(ctx.sql, { rows: [row.id] })) ctx.foreign();
    return ctx.call<{ value: string }>('POST', `/rows/${row.id}/reveal`, { field: f.id });
  },
});

// ——— Запись ———

const MAX = 200;
type Item = { fields: Record<string, unknown>; owner?: string | null; team?: string | null };
async function setOwner(ctx: OperationContext, r: Reply, o: Pick<Item, 'owner' | 'team'>): Promise<Reply> {
  const who = await ownerAndTeam(ctx, o);
  const moved = (who.ownerId !== undefined && who.ownerId !== r.row.ownerId) || (who.teamId !== undefined && who.teamId !== r.row.teamId);
  return moved ? ctx.call('PATCH', `/rows/${r.row.id}`, { ...who, version: r.row.version }) : r;
}
async function create(ctx: OperationContext, s: Sight, item: Item, prefix: string): Promise<Reply> {
  return named(s.fields, async () => {
    const made = await ctx.call<Reply>('POST', `/bases/${s.base.id}/rows`, { data: await toStored(ctx, s.fields, item.fields) });
    return setOwner(ctx, made, item);
  }, prefix);
}
/** Без version побеждает последний, но только в тех полях, которые прислали. */
async function change(ctx: OperationContext, s: Sight, id: string, item: Item & { version?: number }, prefix: string): Promise<Reply> {
  return named(s.fields, async () => {
    const data = await toStored(ctx, s.fields, item.fields);
    const who = await ownerAndTeam(ctx, item);
    await holdBase(ctx.sql, s.base.id);
    const [r] = await ctx.sql<{ version: number }[]>`select version from rows where id = ${id} and base_id = ${s.base.id} and deleted_at is null for update`;
    if (!r) throw missing(tr('Такой строки нет, или она не открыта этому ключу'));
    return ctx.call<Reply>('PATCH', `/rows/${id}`, { data, ...who, version: item.version ?? r.version });
  }, prefix);
}
const finish = async (ctx: OperationContext, s: Sight, list: Reply[], byId: boolean) =>
  ({ items: await showRows(ctx, s, list.map((r) => r.row), Object.assign({}, ...list.map((r) => r.labels)), byId) });

registerOperation({
  id: 'rows.create', title: mark('Создать строки'), about: mark('Одна строка или до 200 сразу. Если в одной ошибка, не создаётся ни одна. Чтобы повтор запроса не создал вторую строку, пришлите заголовок Idempotency-Key.'), scope: 'bases', kind: 'write',
  input: z.object({ base: baseInput, items: z.array(z.strictObject({ fields: valuesInput, ...ownerInput })).min(1).max(MAX).describe('Новые строки'), keys: keysInput }),
  example: { base: 'Клиенты', items: [{ fields: { Название: 'Новый клиент' } }] }, output: itemsOutput, trace: traced,
  run: async (q, ctx) => {
    const s = await findBase(ctx, q.base, 'create');
    const list: Reply[] = [];
    for (const [i, item] of q.items.entries()) list.push(await create(ctx, s, item, at(i, q.items.length)));
    return finish(ctx, s, list, q.keys === 'id');
  },
});
registerOperation({
  id: 'rows.update', title: mark('Изменить строки'), about: mark('Меняет только присланные поля, остальные остаются. До 200 строк одной базы, целиком или никак.'), scope: 'bases', kind: 'write',
  input: z.object({
    base: baseInput,
    items: z.array(z.strictObject({ row: rowRef, fields: valuesInput.default({}), ...ownerInput, version: z.number().int().optional().describe('Версия, которую вы видели. Если строку успели изменить, придёт ошибка 409, а чужая правка не пропадёт') })).min(1).max(MAX).describe('Что изменить'),
    keys: keysInput,
  }),
  example: { base: 'Клиенты', items: [{ row: 12, fields: { Название: 'Другое название' } }] }, output: itemsOutput, trace: traced,
  run: async (q, ctx) => {
    const s = await findBase(ctx, q.base, 'edit');
    const list: Reply[] = [];
    for (const [i, item] of q.items.entries()) list.push(await change(ctx, s, (await locateRow(ctx, item.row, s.base.id)).id, item, at(i, q.items.length)));
    return finish(ctx, s, list, q.keys === 'id');
  },
});
const KEY_TYPES = ['text', 'phone', 'email', 'url', 'number', 'date', 'user', 'list'];
registerOperation({
  id: 'rows.save', title: mark('Создать или обновить строки'), about: mark('Ищет строку по значению ключевого поля, например по телефону. Нашлась: обновляет присланные поля. Не нашлась: создаёт. Одинаковые запросы, пришедшие одновременно, не создадут двух строк.'), scope: 'bases', kind: 'write',
  input: z.object({ base: baseInput, by: z.string().min(1).max(200).describe('Ключевое поле: название или id. Его значение должно быть у каждой строки'), items: z.array(z.strictObject({ fields: valuesInput, ...ownerInput })).min(1).max(MAX).describe('Строки'), keys: keysInput }),
  example: { base: 'Клиенты', by: 'Телефон', items: [{ fields: { Телефон: '+1 202 555 01 23', Название: 'Клиент с сайта' } }] },
  output: z.object({ items: z.array(rowOutput.extend({ created: z.boolean().describe('Строка новая') })).describe('Строки в том же порядке, что в запросе') }),
  trace: (out) => ({ base: out.items[0]?.base.id ?? null, rows: out.items.map((r) => r.id) }),
  run: async (q, ctx) => {
    const s = await findBase(ctx, q.base, 'create');
    const key = findField(s.fields, q.by);
    if (!KEY_TYPES.includes(key.type)) throw bad(tr('По полю «{name}» искать строку нельзя. Подойдёт текст, телефон, почта, ссылка, число, дата, список или сотрудник', { name: key.name }));
    const values: RowData[string][] = [];
    for (const [i, item] of q.items.entries()) {
      const raw = Object.entries(item.fields).find(([k]) => k === key.id || k.trim().toLowerCase() === key.name.trim().toLowerCase())?.[1];
      const r = await named(s.fields, async () => parseValue(key, (await toStored(ctx, s.fields, { [key.id]: raw ?? null }))[key.id]), at(i, q.items.length));
      if (!r.ok || r.value === undefined) throw bad(tr('{at}Поле «{name}»: {error}', { at: at(i, q.items.length), name: key.name, error: r.ok ? tr('без значения строку не найти') : r.error }));
      values.push(r.value);
    }
    if (new Set(values.map((v) => JSON.stringify(v))).size < values.length) throw bad(tr('Значения поля «{name}» в запросе повторяются', { name: key.name }));
    // Замок тот же, что у проверки на повторы, и берётся в одном порядке: два запроса не создадут двух строк и не будут ждать друг друга по кругу.
    const locks = values.map((v) => `${key.id}:${JSON.stringify(v)}`).sort();
    await ctx.sql`select pg_advisory_xact_lock(hashtextextended(k, 0)) from (select k from unnest(${locks}::text[]) with ordinality t(k, i) order by i) x`;
    const list: (Reply & { created: boolean })[] = [];
    for (const [i, item] of q.items.entries()) {
      const prefix = at(i, q.items.length);
      const { rows, limit } = await ctx.call<{ rows: RawRow[]; limit?: { text: string } }>('POST', `/bases/${s.base.id}/query`, { filter: { match: 'all', items: [{ field: key.id, op: 'eq', value: values[i] }] }, limit: 5 });
      // Из нескольких подходящих строк видна только часть: решать по ней нельзя.
      if (limit) throw new AppError(429, 'limit', limit.text);
      if (rows.length > 1) throw new ChoiceError(tr('{at}Строк со значением «{value}» в поле «{name}» несколько. Уберите повторы или меняйте строку по id', { at: prefix, value: String(item.fields[q.by] ?? values[i]), name: key.name }), rows.map((r) => ({ id: r.id, name: titleOf(s, r) })), 409);
      list.push(rows.length ? { ...(await change(ctx, s, rows[0].id, item, prefix)), created: false } : { ...(await create(ctx, s, item, prefix)), created: true });
    }
    const { items } = await finish(ctx, s, list, q.keys === 'id');
    return { items: items.map((r, i) => ({ ...r, created: list[i].created })) };
  },
});

const many = z.object({ rows: z.array(z.guid()).min(1).max(MAX).describe('id строк') });
const done = z.object({ rows: z.array(z.string()).describe('id строк') });
registerOperation({
  id: 'rows.remove', title: mark('Удалить строки в корзину'), about: mark('Строка лежит в корзине обычно 30 дней (настройка server.keep.trash), вернуть её можно операцией rows.restore. Целиком или никак.'), scope: 'bases', kind: 'remove',
  input: many.extend({ reason: z.string().trim().max(500).optional().describe('Почему удаляете. Обязательно, если так решила компания (правило rowReason)') }), example: { rows: ['0199f1c0-0000-7000-8000-000000000000'] }, output: done, trace: (out) => ({ rows: out.rows }), back: () => tr('Вернуть из корзины: run rows.restore с теми же rows, пока не вышел срок хранения'),
  run: async ({ rows, reason }, ctx) => {
    for (const id of new Set(rows)) await ctx.call('DELETE', `/rows/${(await locateRow(ctx, id, undefined)).id}`, { reason: reason ?? '' });
    return { rows };
  },
});
registerOperation({
  id: 'rows.erase', title: mark('Стереть строки из корзины насовсем'), about: mark('Только для строк, которые уже в корзине, и только если компания это разрешила (правило rowErase). Вместе со строкой исчезают её история и обсуждение, вернуть их нельзя. Целиком или никак.'), scope: 'bases', kind: 'remove', effect: 'forever', words: mark('стереть навсегда насовсем удалить персональные данные корзина'),
  input: many, example: { rows: ['0199f1c0-0000-7000-8000-000000000000'] }, output: done, trace: (out) => ({ rows: out.rows }),
  run: async ({ rows }, ctx) => {
    for (const id of new Set(rows)) {
      const [r] = await ctx.sql<{ base_id: string }[]>`select base_id from rows where id = ${id} and deleted_at is not null`;
      if (!r || !ctx.may('bases', r.base_id, 'read')) throw missing(tr('Строки нет в корзине'));
      ctx.need('bases', r.base_id);
      await ctx.call('POST', `/rows/${id}/erase`);
    }
    return { rows };
  },
});
registerOperation({
  id: 'rows.restore', title: mark('Вернуть строки из корзины'), about: mark('Отменяет удаление и объединение: вместе со строкой к ней возвращается всё, что перешло к главной.'), scope: 'bases', kind: 'remove',
  input: many, example: { rows: ['0199f1c0-0000-7000-8000-000000000000'] }, output: done, trace: (out) => ({ rows: out.rows }),
  run: async ({ rows }, ctx) => {
    const found = await ctx.sql<{ id: string; base_id: string }[]>`select id, base_id from rows where id = any(${rows}::uuid[]) and deleted_at is not null`;
    for (const id of new Set(rows)) {
      const r = found.find((x) => x.id === id);
      if (!r || !ctx.may('bases', r.base_id, 'read')) throw missing(tr('Строки нет в корзине'));
      ctx.need('bases', r.base_id);
      await ctx.call('POST', `/rows/${id}/restore`);
    }
    return { rows };
  },
});
