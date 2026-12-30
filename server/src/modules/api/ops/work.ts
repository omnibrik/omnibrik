// Операции с процессами, заявками, задачами и выданными строками.
import { z } from 'zod';
import { isEmpty, type RowData } from '@crm/shared/fields';
import { later, live, mark, tr } from '@crm/shared/i18n';
import { processGrant } from '@crm/shared/rights';
import type { RequestDetail, StartManyReply, StartReply, TaskCard, TaskDetail } from '@crm/shared/runtime';
import { config } from '../../../config.ts';
import { AppError, bad, missing } from '../../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../../core/operations.ts';
import { loadFields } from '../../../core/rows.ts';
import { baseNames, describeFields, fieldNames, fieldSchema, findProcess, findTeam, findUser, keysInput, named, nextOf, pageOutput, paging, ref, refSchema, time, toOutput, toStored, valuesInput, valuesOutput, whoIs } from '../names.ts';
import { fromStrangers } from './strangers.ts';

registerScope({
  id: 'processes', name: mark('Процессы и заявки'), about: mark('Запускать процессы, видеть заявки, брать и выполнять задачи'),
  objects: async (db) => db<{ id: string; name: string }[]>`select id, name from processes where archived_at is null and not is_block order by name`,
});

export const processInput = z.string().min(1).max(200).describe('Процесс: название или id');
const id = (what: string) => z.guid().describe(later(() => `id: ${tr(what)}`));
const requestUrl = (x: string) => `${config.publicUrl}/requests/${x}`;
const taskUrl = (x: string) => `${config.publicUrl}/tasks/${x}`;
const requestRef = z.object({ id: z.string().describe('id заявки'), no: z.number().describe('Номер'), title: z.string().describe('Название'), url: z.string().describe('Адрес в CRM') });
const STATUS = ['active', 'done', 'failed', 'cancelled', 'error'] as const;
const statusText = mark('Состояние: active идёт, done закончена, failed закончена неудачей, cancelled отменена, error остановлена ошибкой');

/** Заявка закрытого для ключа процесса неотличима от несуществующей. */
async function needRequest(ctx: OperationContext, requestId: string): Promise<void> {
  const [r] = await ctx.sql<{ process_id: string }[]>`select process_id from requests where id = ${requestId}`;
  if (!r || !ctx.may('processes', r.process_id, 'read')) throw missing(tr('Такой заявки нет, или она не открыта этому ключу'));
  ctx.need('processes', r.process_id);
}
export async function needTask(ctx: OperationContext, taskId: string): Promise<void> {
  const [t] = await ctx.sql<{ process_id: string }[]>`select r.process_id from tasks t join requests r on r.id = t.request_id where t.id = ${taskId}`;
  if (!t || !ctx.may('processes', t.process_id, 'read')) throw missing(tr('Такой задачи нет, или она не открыта этому ключу'));
  ctx.need('processes', t.process_id);
}

// ——— Процессы ———

registerOperation({
  id: 'processes.list', title: mark('Список процессов'), about: mark('Какие процессы можно запускать и смотреть.'), scope: 'processes', kind: 'read', input: z.object({}), example: {},
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id процесса'), name: z.string().describe('Название'), about: z.string().describe('Описание'), start: z.boolean().describe('Ключ может его запустить') })).describe('Процессы') }),
  run: async (_input, ctx) => {
    const list = await ctx.sql<{ id: string; name: string; about: string; kind_id: string }[]>`select id, name, about, kind_id from processes where archived_at is null and published is not null and not is_block order by name`;
    return { items: list.map((p) => ({ p, g: processGrant(ctx.user.access, p.id, p.kind_id) })).filter(({ p, g }) => ctx.may('processes', p.id) && (g.start || g.watch !== 'none')).map(({ p, g }) => ({ id: p.id, name: p.name, about: p.about, start: g.start })) };
  },
});
registerOperation({
  id: 'processes.get', title: mark('Форма запуска процесса'), about: mark('Какие поля нужны для запуска и с чего процесс начинается. Вызовите перед requests.start.'), scope: 'processes', kind: 'read', input: z.object({ process: processInput }), example: { process: 'Согласование платежа' },
  output: z.object({
    id: z.string().describe('id процесса'), name: z.string().describe('Название'), start: z.boolean().describe('Ключ может его запустить'),
    row: refSchema.nullable().describe('Процесс начинается со строки этой базы: передайте row в requests.start. null: строка не нужна'), teams: z.array(refSchema).describe('Каким командам доступен. Пусто: всем'), form: z.array(fieldSchema).describe('Поля запуска'),
  }),
  run: async (q, ctx) => {
    const p = await findProcess(ctx, q.process);
    const bases = await baseNames(ctx);
    const { start, teams, form } = p.def;
    const names = await whoIs(ctx, teams ?? []);
    return { id: p.id, name: p.name, start: processGrant(ctx.user.access, p.id, p.kindId).start, row: (start.kind === 'row' || start.kind === 'date') && start.baseId ? { id: start.baseId, name: bases.get(start.baseId) ?? '' } : null, teams: (teams ?? []).map((t) => ref(names, t)!), form: describeFields(form, await fieldNames(ctx, form)) };
  },
});

// ——— Заявки ———

registerOperation({
  id: 'requests.start', title: mark('Запустить процесс'), about: mark('Создаёт заявку. Чтобы повтор запроса не создал вторую, пришлите заголовок Idempotency-Key.'), scope: 'processes', kind: 'write', effect: 'outside',
  input: z.object({ process: processInput, fields: valuesInput.default({}), row: z.guid().optional().describe('id строки, с которой начинается процесс'), team: z.string().max(200).optional().describe('Команда заявки: название или id. По умолчанию команда того, от чьего имени работает ключ') }),
  example: { process: 'Согласование платежа', fields: {} },
  output: requestRef.omit({ title: true }).extend({ task: z.string().nullable().describe('id первой задачи, если она досталась тому, от чьего имени работает ключ') }), trace: (out) => ({ request: out.id }),
  run: async (q, ctx) => {
    const p = await findProcess(ctx, q.process);
    ctx.need('processes', p.id);
    const r = await named(p.def.form, async () => ctx.call<StartReply>('POST', `/processes/${p.id}/start`, { data: await toStored(ctx, p.def.form, q.fields), rowId: q.row, teamId: q.team && (await findTeam(ctx, q.team)).id }));
    return { id: r.requestId, no: r.no, url: requestUrl(r.requestId), task: r.taskId };
  },
});
registerOperation({
  id: 'requests.start.rows', title: mark('Запустить процесс для многих строк'), about: mark('По заявке на каждую строку базы, до 100 строк за раз. Строки не зависят друг от друга: одна неудачная не отменяет остальные.'), scope: 'processes', kind: 'write', effect: 'outside',
  input: z.object({ process: processInput, rows: z.array(z.guid()).min(1).max(100).describe('id строк'), fields: valuesInput.default({}), team: z.string().max(200).optional().describe('Команда заявок: название или id. По умолчанию команда того, от чьего имени работает ключ') }),
  example: { process: 'Напоминание об оплате', rows: ['0199f1c0-0000-7000-8000-000000000000'], fields: {} },
  output: z.object({
    done: z.array(requestRef.omit({ title: true }).extend({ row: z.string().describe('id строки') })).describe('Созданные заявки'),
    failed: z.array(z.object({ row: z.string().describe('id строки'), error: z.string().describe('Почему не запустилось') })).describe('Строки, для которых заявки нет'),
  }),
  run: async (q, ctx) => {
    const p = await findProcess(ctx, q.process);
    ctx.need('processes', p.id);
    const r = await named(p.def.form, async () => ctx.call<StartManyReply>('POST', `/processes/${p.id}/start-many`, { rowIds: q.rows, data: await toStored(ctx, p.def.form, q.fields), teamId: q.team && (await findTeam(ctx, q.team)).id }));
    return { done: r.done.map((x) => ({ row: x.rowId, id: x.requestId, no: x.no, url: requestUrl(x.requestId) })), failed: r.failed.map((x) => ({ row: x.rowId, error: x.message })) };
  },
});
const requestCard = requestRef.extend({
  process: refSchema.describe('Процесс'), status: z.enum(STATUS).describe(statusText), result: z.string().nullable().describe('Чем закончилась'), now: z.string().describe('На каких шагах сейчас'), stuck: z.boolean().describe('Исполнитель сообщил, что не получается, или шаг остановлен ошибкой'),
  starter: refSchema.nullable().describe('Кто запустил'), team: refSchema.nullable().describe('Команда'), createdAt: time.describe('Создана'), finishedAt: time.nullable().describe('Закончена'),
});
registerOperation({
  id: 'requests.find', title: mark('Найти заявки'), about: mark('Заявки по процессу, состоянию, строке и словам из названия, постранично.'), scope: 'processes', kind: 'read',
  input: z.object({
    process: processInput.optional(), status: z.enum(['open', ...STATUS]).optional().describe(later(() => tr('{list}. open: все незакрытые', { list: tr(statusText) }))), row: z.guid().optional().describe('id строки, к которой относятся заявки'), team: z.string().max(200).optional().describe('Команда: название или id'),
    mine: z.boolean().default(false).describe('Только те, где участвует тот, от чьего имени работает ключ'), search: z.string().max(200).default('').describe('Номер или слова из названия'), ...paging(200, 50),
  }),
  example: { status: 'open', limit: 10 }, output: z.object({ items: z.array(requestCard).describe('Заявки'), ...pageOutput }),
  run: async (q, ctx) => {
    const query = new URLSearchParams({ limit: String(q.limit), offset: String(q.offset), ...(q.search ? { search: q.search } : {}), ...(q.mine ? { mine: '1' } : {}) });
    if (q.process) query.set('processId', (await findProcess(ctx, q.process)).id);
    if (q.status) query.set('status', q.status);
    if (q.row) query.set('rowId', q.row);
    if (q.team) query.set('teamId', (await findTeam(ctx, q.team)).id);
    const { total, items } = await ctx.call<{ total: number; items: any[] }>('GET', `/requests?${query}`);
    const names = await whoIs(ctx, items.flatMap((r) => [r.starterId, r.teamId]));
    if (await fromStrangers(ctx.sql, { requests: items.map((r) => r.id) })) ctx.foreign();
    return {
      items: items.map((r) => ({
        id: r.id, no: r.no, title: r.title, url: requestUrl(r.id), process: { id: r.processId, name: r.processName }, status: r.status, result: r.result, now: r.now, stuck: r.stuck || r.status === 'error',
        starter: ref(names, r.starterId), team: ref(names, r.teamId), createdAt: r.createdAt, finishedAt: r.finishedAt,
      })),
      total, next: nextOf(q.offset, items.length, total),
    };
  },
});
registerOperation({
  id: 'requests.get', title: mark('Состояние заявки'), about: mark('Где заявка сейчас, кто её держит, что заполнено и что происходило.'), scope: 'processes', kind: 'read', input: z.object({ request: id(mark('заявка')), keys: keysInput }), example: { request: '0199f1c0-0000-7000-8000-000000000000' },
  output: requestRef.extend({
    process: refSchema.describe('Процесс'), status: z.enum(STATUS).describe(statusText), result: z.string().nullable().describe('Чем закончилась'), error: z.string().nullable().describe('Почему остановилась'), starter: refSchema.nullable().describe('Кто запустил'), team: refSchema.nullable().describe('Команда'),
    createdAt: time.describe('Создана'), finishedAt: time.nullable().describe('Закончена'), row: refSchema.nullable().describe('Строка, с которой началась'), fields: valuesOutput,
    now: z.array(z.object({
      text: z.string().describe('Что происходит'), person: z.string().nullable().describe('Кто выполняет'), task: z.string().nullable().describe('id задачи'), dueAt: time.nullable().describe('Срок'), late: z.boolean().describe('Просрочено'),
      link: z.string().nullable().describe('Ссылка для человека без входа в CRM. Видна ключу, которому можно менять заявки этого процесса'), blocked: z.string().nullable().describe('Почему у исполнителя не получается'),
    })).describe('Где заявка сейчас'),
    rows: z.array(z.object({
      name: z.string().describe('Шаг'), base: z.string().describe('База'), total: z.number().describe('Сколько строк подошло'), done: z.number().describe('Обработано'), failed: z.number().describe('С ошибкой'), skipped: z.number().describe('Пропущено'), running: z.boolean().describe('Обработка ещё идёт'),
      errors: z.array(z.object({ row: z.string().nullable().describe('id строки'), name: z.string().describe('Название строки'), error: z.string().describe('Что случилось') })).describe('Первые 50 строк с ошибкой'),
    })).describe('Обработка строк базы шагами «Для каждой строки»'),
    log: z.array(z.object({ at: time.describe('Когда'), person: z.string().nullable().describe('Кто'), text: z.string().describe('Что произошло'), comment: z.string().nullable().describe('Комментарий') })).describe('Ход заявки'),
  }),
  run: async (q, ctx) => {
    await needRequest(ctx, q.request);
    const r = await ctx.call<RequestDetail>('GET', `/requests/${q.request}`);
    if (await fromStrangers(ctx.sql, { requests: [r.id] })) ctx.foreign();
    const [fields] = await toOutput(ctx, r.fields, [r.data], { labels: r.labels, byId: q.keys === 'id' });
    const names = await whoIs(ctx, [r.starterId, r.teamId]);
    const writes = ctx.may('processes', r.process.id, 'write');
    return {
      id: r.id, no: r.no, title: r.title, url: requestUrl(r.id), process: { id: r.process.id, name: r.process.name }, status: r.status, result: r.result, error: r.error, starter: ref(names, r.starterId), team: ref(names, r.teamId),
      createdAt: r.createdAt, finishedAt: r.finishedAt, row: r.row && ctx.may('bases', r.row.baseId, 'read') ? { id: r.row.id, name: r.row.title } : null, fields,
      now: r.now.map((n) => ({ text: n.text, person: n.person, task: n.taskId, dueAt: n.dueAt, late: n.late, link: writes ? n.link : null, blocked: n.blocked?.note ?? null })),
      rows: r.loops.map((l) => ({ name: l.name, base: l.base, total: l.total, done: l.done, failed: l.failed, skipped: l.skipped, running: l.running, errors: l.errors.map((e) => ({ row: e.rowId, name: e.title, error: e.error })) })),
      log: r.log.map(({ at, person, text, comment }) => ({ at, person, text, comment })),
    };
  },
});
registerOperation({
  id: 'requests.stop.rows', title: mark('Остановить обработку строк'), about: mark('Останавливает шаг «Для каждой строки». Уже обработанные строки остаются как есть, остальные пропускаются, заявка идёт дальше.'), scope: 'processes', kind: 'write',
  input: z.object({ request: id(mark('заявка')) }), example: { request: '0199f1c0-0000-7000-8000-000000000000' },
  output: z.object({ id: z.string().describe('id заявки'), skipped: z.number().describe('Сколько строк пропущено') }), trace: (out) => ({ request: out.id }),
  run: async (q, ctx) => {
    await needRequest(ctx, q.request);
    const r = await ctx.call<{ skipped: number }>('POST', `/requests/${q.request}/rows/stop`);
    return { id: q.request, skipped: r.skipped };
  },
});
registerOperation({
  id: 'requests.cancel', title: mark('Отменить заявку'), about: mark('Закрывает заявку. Выданные по ней строки возвращаются в базу. Вернуть отменённую заявку нельзя.'), scope: 'processes', kind: 'remove', effect: 'forever',
  input: z.object({ request: id(mark('заявка')), comment: z.string().trim().max(5000).default('').describe('Почему') }), example: { request: '0199f1c0-0000-7000-8000-000000000000', comment: 'Клиент передумал' },
  output: z.object({
    id: z.string().describe('id заявки'), status: z.literal('cancelled').describe('Состояние'),
    again: z.object({ process: z.string().describe('id процесса'), fields: valuesOutput, row: z.string().nullable().describe('id строки, с которой заявка началась') }).describe('Как начать такую же заявку заново: значения формы запуска, какими они были. Их принимает requests.start'),
  }),
  trace: (out) => ({ request: out.id }), back: (out) => tr('Отменённую заявку не вернуть, но можно начать такую же: run requests.start с input {input}', { input: JSON.stringify({ process: out.again.process, fields: out.again.fields, ...(out.again.row ? { row: out.again.row } : {}) }) }),
  run: async (q, ctx) => {
    await needRequest(ctx, q.request);
    const r = await ctx.call<RequestDetail>('GET', `/requests/${q.request}`);
    const [v] = await ctx.sql<{ form: { id: string }[] }[]>`select v.def -> 'form' as form from requests r join process_versions v on v.process_id = r.process_id and v.version = r.version where r.id = ${q.request}`;
    const form = r.fields.filter((f) => v.form.some((x) => x.id === f.id));
    const [fields] = await toOutput(ctx, form, [Object.fromEntries(form.map((f) => [f.id, r.data[f.id]]).filter(([, x]) => !isEmpty(x as never)))], { labels: r.labels });
    await ctx.call('POST', `/requests/${q.request}/cancel`, { comment: q.comment });
    return { id: q.request, status: 'cancelled' as const, again: { process: r.process.id, fields, row: r.row?.id ?? null } };
  },
});

// ——— Задачи ———

const taskCard = z.object({
  id: z.string().describe('id задачи'), kind: z.enum(['task', 'approval']).describe('task: выполнить (tasks.complete), approval: принять решение (tasks.decide)'), title: z.string().describe('Что сделать'), url: z.string().describe('Адрес в CRM'),
  request: requestRef.describe('Заявка'), process: refSchema.describe('Процесс'), mine: z.boolean().describe('false: задача свободна, сначала возьмите её (tasks.take)'), createdAt: time.describe('Появилась'), dueAt: time.nullable().describe('Срок'), late: z.boolean().describe('Просрочена'),
  blocked: z.string().nullable().describe('Почему не получается, если об этом сообщили'),
});
const cardOf = (ctx: OperationContext, t: TaskCard) => ({
  id: t.id, kind: t.kind, title: t.title, url: taskUrl(t.id), request: { id: t.requestId, no: t.requestNo, title: t.requestTitle, url: requestUrl(t.requestId) }, process: { id: t.processId, name: t.processName }, mine: t.assigneeId === ctx.user.id,
  createdAt: t.createdAt, dueAt: t.dueAt, late: t.late, blocked: t.blocked?.note ?? null,
});
registerOperation({
  id: 'tasks.list', title: mark('Мои задачи'), about: mark('Открытые задачи и подтверждения того, от чьего имени работает ключ, и свободные задачи его ролей. Сначала срочные.'), scope: 'processes', kind: 'read',
  input: z.object({ kind: z.enum(['all', 'task', 'approval']).default('all').describe('task: только задачи, approval: только подтверждения') }), example: {}, output: z.object({ items: z.array(taskCard).describe('Задачи') }),
  run: async (q, ctx) => {
    const list = await ctx.call<TaskCard[]>('GET', `/tasks${q.kind === 'all' ? '' : `?tab=${q.kind === 'task' ? 'tasks' : 'approvals'}`}`);
    if (await fromStrangers(ctx.sql, { requests: list.map((t) => t.requestId) })) ctx.foreign();
    return { items: list.map((t) => cardOf(ctx, t)) };
  },
});

const taskInput = live({ task: id('задача') });
const locked = () => new AppError(403, 'guide', tr('Сначала прочитайте инструкцию: она в ответе tasks.get, поле guides. Потом подтвердите это операцией tasks.learn'));
registerOperation({
  id: 'tasks.get', title: mark('Одна задача'), about: mark('Что сделать, какие поля заполнить, что уже известно по заявке, выданные строки и инструкция. Вызовите перед выполнением.'), scope: 'processes', kind: 'read', input: z.object({ ...taskInput, keys: keysInput }), example: { task: '0199f1c0-0000-7000-8000-000000000000' },
  output: taskCard.extend({
    status: z.enum(['open', 'done', 'rejected', 'cancelled']).describe('open: ждёт выполнения'), action: z.string().describe('Что сделать, подробно'), returnedWith: z.string().nullable().describe('Комментарий, с которым задачу вернули на доработку'),
    form: z.array(fieldSchema).describe('Поля, которые нужно заполнить'), values: valuesOutput.describe('Что в них уже есть'), context: valuesOutput.describe('Что известно по заявке'),
    row: z.object({ id: z.string().describe('id строки'), base: z.string().describe('id базы'), title: z.string().describe('Название'), fields: valuesOutput }).nullable().describe('Строка, с которой началась заявка'),
    issued: z.array(z.object({ id: z.number().describe('id выдачи для tasks.row'), row: z.string().describe('id строки'), no: z.number().describe('Номер строки'), status: z.enum(['active', 'done', 'returned']).describe('active: в работе, done: готова, returned: возвращена'), fields: valuesOutput, editable: z.array(z.string()).describe('Какие поля можно менять') })).describe('Строки, выданные по этой задаче'),
    guides: z.array(z.object({ text: z.string().describe('Текст инструкции'), checks: z.array(z.string()).describe('Проверь себя'), must: z.boolean().describe('Обязательная'), read: z.boolean().describe('Уже прочитана') })).describe('Как это сделать'), locked: z.boolean().describe('Форма и строки придут после того, как инструкцию подтвердят операцией tasks.learn'),
  }),
  run: async (q, ctx) => {
    await needTask(ctx, q.task);
    const t = await ctx.call<TaskDetail>('GET', `/tasks/${q.task}`);
    if (await fromStrangers(ctx.sql, { requests: [t.requestId], rows: [...(t.row ? [t.row.id] : []), ...t.issued.flatMap((g) => g.rows.map((r) => r.rowId))] })) ctx.foreign();
    const o = { labels: t.labels, byId: q.keys === 'id' };
    const show = async (fields: TaskDetail['form'], data: RowData) => (await toOutput(ctx, fields, [data], o))[0];
    const context = t.context.filter((c) => !isEmpty(c.value));
    const issued = [];
    for (const group of t.issued) for (const r of group.rows) issued.push({ id: Number(r.id), row: r.rowId, no: r.no, status: r.status, fields: await show(group.fields, r.data), editable: group.fields.filter((f) => group.editable.includes(f.id)).map((f) => (o.byId ? f.id : f.name)) });
    return {
      ...cardOf(ctx, t), status: t.status, action: t.action, returnedWith: t.returnedWith, form: describeFields(t.form, await fieldNames(ctx, t.form)), values: await show(t.form, t.values), context: await show(context.map((c) => c.field), Object.fromEntries(context.map((c) => [c.field.id, c.value]))),
      row: t.row ? { id: t.row.id, base: t.row.baseId, title: ctx.may('bases', t.row.baseId, 'read') ? t.row.title : '', fields: await show(t.row.fields, t.row.data) } : null, issued,
      guides: (t.learning?.parts ?? []).map((p) => ({ text: p.guide.blocks.map((b) => (b.kind === 'text' ? b.text : b.kind === 'video' ? b.url : b.kind === 'article' && b.articleId ? `${config.publicUrl}/knowledge/a/${b.articleId}` : '')).filter(Boolean).join('\n\n'), checks: p.guide.checks.filter(Boolean), must: p.guide.must, read: p.read })), locked: !!t.learning?.locked,
    };
  },
});
registerOperation({
  id: 'tasks.learn', title: mark('Подтвердить, что инструкция прочитана'), about: mark('Нужно, когда tasks.get вернул locked: true. После этого придут форма и строки.'), scope: 'processes', kind: 'write', input: z.object(taskInput), example: { task: '0199f1c0-0000-7000-8000-000000000000' },
  output: z.object({ read: z.number().describe('Сколько инструкций подтверждено') }),
  run: async (q, ctx) => {
    await needTask(ctx, q.task);
    const t = await ctx.call<TaskDetail>('GET', `/tasks/${q.task}`);
    const fresh = (t.learning?.parts ?? []).filter((p) => !p.read);
    for (const p of fresh) await ctx.call('POST', '/learning/read', { taskId: q.task, stepId: p.stepId, rev: p.guide.rev });
    return { read: fresh.length };
  },
});
registerOperation({
  id: 'tasks.take', title: mark('Взять задачу'), about: mark('Свободная задача роли становится задачей того, от чьего имени работает ключ. Если её уже взяли, придёт ошибка 409.'), scope: 'processes', kind: 'write', input: z.object(taskInput), example: { task: '0199f1c0-0000-7000-8000-000000000000' },
  output: z.object({ id: z.string().describe('id задачи') }), trace: (out) => ({ task: out.id }),
  run: async (q, ctx) => {
    await needTask(ctx, q.task);
    await ctx.call('POST', `/tasks/${q.task}/take`);
    return { id: q.task };
  },
});
const answered = z.object({ request: z.string().describe('id заявки'), next: z.string().nullable().describe('id следующей задачи в этой заявке, если она досталась тому же исполнителю') });
/** Форма той версии процесса, по которой идёт заявка. */
async function formFor(ctx: OperationContext, taskId: string): Promise<TaskDetail['form']> {
  const t = await ctx.call<TaskDetail>('GET', `/tasks/${taskId}`);
  if (t.learning?.locked) throw locked();
  return t.form;
}
registerOperation({
  id: 'tasks.complete', title: mark('Выполнить задачу'), about: mark('Заполняет поля и закрывает задачу, заявка идёт дальше. Обязательные поля смотрите в tasks.get.'), scope: 'processes', kind: 'write', effect: 'outside',
  input: z.object({ ...taskInput, fields: valuesInput.default({}), comment: z.string().trim().max(5000).default('').describe('Комментарий для коллег') }), example: { task: '0199f1c0-0000-7000-8000-000000000000', fields: {}, comment: 'Готово' }, output: answered, trace: (out, input) => ({ task: input.task, request: out.request }),
  run: async (q, ctx) => {
    await needTask(ctx, q.task);
    const form = await formFor(ctx, q.task);
    const r = await named(form, async () => ctx.call('POST', `/tasks/${q.task}/complete`, { data: await toStored(ctx, form, q.fields), comment: q.comment }));
    return { request: r.requestId, next: r.taskId };
  },
});
registerOperation({
  id: 'tasks.decide', title: mark('Подтвердить или отказать'), about: mark('Решение по задаче вида approval. Для отказа нужна причина.'), scope: 'processes', kind: 'write', effect: 'outside',
  input: z.object({ ...taskInput, approve: z.boolean().describe('true: подтвердить, false: отказать'), comment: z.string().trim().max(5000).default('').describe('Причина. При отказе обязательна'), fields: valuesInput.default({}) }), example: { task: '0199f1c0-0000-7000-8000-000000000000', approve: true }, output: answered, trace: (out, input) => ({ task: input.task, request: out.request, approve: input.approve }),
  run: async (q, ctx) => {
    await needTask(ctx, q.task);
    const form = await formFor(ctx, q.task);
    const r = await named(form, async () => ctx.call('POST', `/tasks/${q.task}/decide`, { ok: q.approve, comment: q.comment, data: await toStored(ctx, form, q.fields) }));
    return { request: r.requestId, next: r.taskId };
  },
});
registerOperation({
  id: 'tasks.stuck', title: mark('Не получается'), about: mark('Сообщает руководителю команды и ответственным за процесс, что мешает. Задача остаётся открытой.'), scope: 'processes', kind: 'write',
  input: z.object({ ...taskInput, note: z.string().trim().min(1).max(2000).describe('Что мешает'), pass: z.boolean().default(false).describe('Попросить передать задачу другому') }), example: { task: '0199f1c0-0000-7000-8000-000000000000', note: 'Нет доступа к сервису' }, output: z.object({ id: z.string().describe('id задачи') }), trace: (out) => ({ task: out.id }),
  run: async (q, ctx) => {
    await needTask(ctx, q.task);
    await ctx.call('POST', `/tasks/${q.task}/stuck`, { note: q.note, pass: q.pass });
    return { id: q.task };
  },
});
registerOperation({
  id: 'tasks.pass', title: mark('Передать задачу'), about: mark('Отдаёт задачу другому сотруднику или возвращает в общую очередь роли. Может руководитель команды заявки или тот, кто управляет процессом.'), scope: 'processes', kind: 'write',
  input: z.object({ ...taskInput, to: z.string().max(200).nullable().describe('Кому: имя, логин или id. null: в общую очередь') }), example: { task: '0199f1c0-0000-7000-8000-000000000000', to: null }, output: z.object({ id: z.string().describe('id задачи') }), trace: (out) => ({ task: out.id }),
  run: async (q, ctx) => {
    await needTask(ctx, q.task);
    await ctx.call('POST', `/tasks/${q.task}/reassign`, { userId: q.to === null ? null : (await findUser(ctx, q.to)).id });
    return { id: q.task };
  },
});
registerOperation({
  id: 'tasks.row', title: mark('Выданная строка'), about: mark('Меняет строку, выданную по задаче, отмечает её готовой или возвращает. id строки выдачи приходит в tasks.get, поле issued.'), scope: 'processes', kind: 'write',
  input: z.object({ issued: z.number().int().positive().describe('id выдачи из tasks.get'), fields: valuesInput.default({}), state: z.enum(['active', 'done', 'returned']).default('active').describe('done: готова, returned: вернуть в базу, active: оставить в работе') }), example: { issued: 1, fields: {}, state: 'done' },
  output: z.object({ issued: z.number().describe('id выдачи'), state: z.enum(['active', 'done', 'returned']).describe('Состояние') }), trace: (out) => ({ issued: out.issued, state: out.state }),
  run: async (q, ctx) => {
    const [i] = await ctx.sql`select i.process_id, i.request_id, i.step_id, r.version, w.base_id from issued_rows i join requests r on r.id = i.request_id join rows w on w.id = i.row_id where i.id = ${q.issued} and i.user_id = ${ctx.user.id}`;
    if (!i || !ctx.may('processes', i.process_id, 'read')) throw missing(tr('Такой выданной строки нет'));
    ctx.need('processes', i.process_id);
    if (Object.keys(q.fields).length) {
      if (q.state === 'returned') throw bad(tr('Возвращаемую строку менять нельзя. Уберите fields'));
      const fields = (await loadFields(ctx.sql, i.base_id)).filter((f) => !f.personal || ctx.rights.extras.includes('personal'));
      await named(fields, async () => ctx.call('PATCH', `/issued/${q.issued}`, { data: await toStored(ctx, fields, q.fields) }));
    }
    if (q.state !== 'active') await ctx.call('POST', `/issued/${q.issued}/${q.state === 'done' ? 'done' : 'return'}`);
    return { issued: q.issued, state: q.state };
  },
});
