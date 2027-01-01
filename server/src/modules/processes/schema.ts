// Разбор описания процесса из запроса. Черновик может быть недоделанным, но не может быть непонятным движку.
import { z } from 'zod';
import { CODE_BYTES } from '@crm/shared/calculator';
import { FIELD_TYPES, MAX_MASK, OPS, PICKS, type Filter, type Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { AiStep, Branch, CodeStep, FormField, Guide, HttpStep, Operand, ProcessDef, Step, ToolStep } from '@crm/shared/process';
import { LIST_WAYS, READ_WAYS } from '@crm/shared/hook';
import { SHIFT_EMPTY } from '@crm/shared/shifts';
import { LATER, OPEN_BY, SHOW_IDS, VIEWER, type FieldSight, type Viewer } from '@crm/shared/sight';
import { allSteps, branchesOf } from '@crm/shared/tree';
import { bad } from '../../core/errors.ts';
import { peopleSchema } from '../bases/pick-schema.ts';
import { slotSchema, staySchema } from '../portal/slot-schema.ts';

const keys = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as [T, ...T[]];
const id = z.string().regex(/^[\w-]{1,60}$/);
const ref = z.string().max(200);
const short = z.string().max(300);
const text = z.string().max(5000);
const json: z.ZodType<Json> = z.json();
const whole = (max: number) => z.number().int().min(1).max(max);

const operand: z.ZodType<Operand> = z.union([z.strictObject({ value: json }), z.strictObject({ ref }), z.strictObject({ expr: text })]);
const condition = z.object({ id: short, field: ref, op: z.enum(keys(OPS)), value: z.union([z.strictObject({ ref }), json]).optional() });
const filter: z.ZodType<Filter> = z.lazy(() => z.object({ match: z.enum(['all', 'any']), items: z.array(z.union([filter, condition])).max(100) }));

const viewer = z.string().max(90).refine((x) => VIEWER.test(x), 'Участник: starter, filler, doers, step:<id шага>, role:<id роли>, lead, owner, watch, client или service') as unknown as z.ZodType<Viewer>;
const show = z.enum(SHOW_IDS);
const see: z.ZodType<FieldSight> = z.object({
  who: z.array(z.object({ who: viewer, show })).max(100).default([]), rest: show, open: z.enum(keys(OPEN_BY)).optional(), opens: z.array(viewer).max(100).optional(),
  later: z.object({ do: z.enum(keys(LATER)), days: z.number().int().min(0).max(36_500).default(30) }).optional(),
});
/** Что показать исполнителю. */
const view = z.array(ref).max(300).optional();

const field: z.ZodType<FormField> = z.object({
  id, name: short, type: z.enum(keys(FIELD_TYPES)).refine((x) => x !== 'rollup' && x !== 'lookup', 'Сводное поле бывает только в базе'),
  required: z.boolean().optional(), unique: z.boolean().optional(), personal: z.boolean().optional(), hint: text.optional(),
  options: z.array(z.object({ id, label: short, color: z.string().max(20).optional() })).max(300).optional(),
  mask: z.number().int().min(0).max(MAX_MASK).optional(),
  linkBaseId: id.optional(), currency: z.string().max(10).optional(), currencyField: id.optional(), pick: z.enum(keys(PICKS)).optional(), expr: text.optional(), resultType: z.enum(['number', 'money', 'text', 'date']).optional(), default: operand.optional(),
  showWhen: filter.optional(), requiredWhen: filter.optional(), slot: slotSchema(filter).optional(), stay: staySchema(filter).optional(), see: see.optional(),
  where: filter.optional(), people: peopleSchema.optional(), onlyYes: z.boolean().optional(),
  outside: z.object({
    show: z.array(id).max(20).default([]).describe('Поля связанной базы, которые видно рядом с названием строки. Личные, закрытые, файлы, сотрудники и связи не подходят'),
    many: z.boolean().optional().describe('true: можно выбрать несколько строк'),
  }).optional(),
});
const form = z.array(field).max(100);
const who = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('role'), roleId: id, team: id, shift: z.enum(keys(SHIFT_EMPTY)).optional() }),
  z.object({ kind: z.literal('user'), userId: z.string().regex(/^[\w-]{0,60}$/) }),
  z.object({ kind: z.literal('starter') }),
  z.object({ kind: z.literal('lead'), of: ref.optional() }),
  z.object({
    kind: z.literal('ref'), ref,
    otherwise: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('role'), roleId: id, team: id }), z.object({ kind: z.literal('user'), userId: z.string().regex(/^[\w-]{0,60}$/) }), z.object({ kind: z.literal('starter') }), z.object({ kind: z.literal('lead') }),
    ]).nullable().optional(),
  }),
  z.object({ kind: z.literal('external'), label: short }),
]).nullable();
const due = z.object({ n: whole(100_000), unit: z.enum(['min', 'hour', 'day', 'workday']), work: z.boolean().optional() });
const stepDue = z.union([due.extend({ shift: z.boolean().optional() }), z.strictObject({ ref })]).nullable();
const late = z.enum(['remind', 'lead', 'return']);
/** Имя значения внутри кода. Неподходящее имя сохраняется в черновике, о нём скажет проверка. */
const codeName = z.string().max(60);
const watchers = z.array(id).max(100);
const branches: z.ZodType<Branch[]> = z.lazy(() => z.array(z.object({ id, label: short, rule: filter.nullable(), share: operand.optional(), steps: z.array(step) })).min(1).max(30));
const rates = z.object({ setId: id.nullable() }).nullable().optional();
const save = z.array(z.object({ path: short, field })).max(50);

const block = z.discriminatedUnion('kind', [
  z.object({ id, kind: z.literal('text'), text: z.string().max(20_000) }),
  z.object({ id, kind: z.literal('image'), file: id.nullable(), caption: short }),
  z.object({ id, kind: z.literal('video'), url: z.string().max(1000) }),
  z.object({ id, kind: z.literal('videoFile'), file: id.nullable(), caption: short }),
  z.object({ id, kind: z.literal('article'), articleId: id.nullable() }),
]);
const guide: z.ZodType<Guide> = z.object({ show: z.boolean().default(true), blocks: z.array(block).max(50).default([]), checks: z.array(short).max(30).default([]), must: z.boolean().default(false), rev: z.number().int().min(1).max(100_000).default(1) });

/** У «Очистить» значения нет, поэтому писать его не нужно, а присланное ничего не значит. */
const recordValue = z.preprocess(
  (x) => (x && typeof x === 'object' && (x as { op?: unknown }).op === 'clear' ? { fieldId: (x as { fieldId?: unknown }).fieldId, op: 'clear', value: { value: null } } : x),
  z.object({ fieldId: z.string().max(60), op: z.enum(['set', 'add', 'sub', 'clear']).optional(), value: operand, min: operand.optional() }),
);
const common = { id, title: short.optional(), guide: guide.optional() };
const step: z.ZodType<Step> = z.lazy(() => z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('task'), who, action: text, form, due: stepDue, late, watchers, reveal: z.array(ref).max(20).optional(), view }),
  z.object({ ...common, kind: z.literal('approval'), who, action: text, form, mode: z.enum(['one', 'all', 'majority']), due: stepDue, reject: id.nullable(), branches: branches.optional(), afterReject: z.enum(['close', 'next']).optional(), watchers, view }),
  z.object({
    ...common, kind: z.literal('issue'), baseId: id.nullable(), filter, who, perTake: whole(10_000), perDay: whole(100_000).nullable(), repeat: z.enum(['scoped', 'once', 'free']),
    scope: z.array(ref).max(20), cooldownDays: whole(100_000).nullable(), order: id, orderDesc: z.boolean().optional(), returnHours: whole(100_000).nullable(),
    short: z.enum(['partial', 'wait']), exclusive: z.boolean(), editable: z.array(id).max(200), see: z.array(z.object({ field: id, show })).max(200).optional(), renew: z.boolean().optional(),
  }),
  z.object({
    ...common, kind: z.literal('record'), op: z.enum(['create', 'update', 'find']), baseId: id.nullable(), target: z.string().max(80), filter,
    set: z.array(recordValue).max(200), branches: branches.optional(), owner: who.optional(),
  }),
  z.object({ ...common, kind: z.literal('money'), op: z.enum(['income', 'expense', 'accrual']), categoryId: id.nullable(), accountId: id.nullable(), amount: operand.nullable(), currency: operand.nullable().optional(), rateSetId: id.nullable().optional(), who, day: operand.nullable().optional(), comment: text }),
  z.object({ ...common, kind: z.literal('calc'), field, expr: text }),
  z.object({
    ...common, kind: z.literal('convert'), amount: operand.nullable(), from: operand.nullable(), to: operand.nullable(),
    rate: z.discriminatedUnion('kind', [z.object({ kind: z.literal('set'), setId: id.nullable() }), z.object({ kind: z.literal('value'), value: operand })]),
    markup: z.number().min(-99.99).max(10_000), field, rateField: field.nullable(),
  }),
  z.object({
    ...common, kind: z.literal('http'), method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']), url: text, headers: z.array(z.object({ name: short, value: text })).max(50),
    body: z.string().max(50_000), secret: short.nullable(), save, onError: z.enum(['stop', 'continue']),
  }),
  z.object({
    ...common, kind: z.literal('tool'), connectionId: id.nullable(), tool: z.string().max(200), inputs: z.array(z.union([z.strictObject({ path: short, value: operand }), z.strictObject({ path: short, text: z.string().max(50_000) })])).max(100).default([]),
    save: save.default([]), seconds: z.number().int().min(1).max(600).default(30), onError: z.enum(['stop', 'continue']).default('stop'),
  }),
  z.object({
    ...common, kind: z.literal('ai'), task: z.string().max(20_000), give: z.array(ref).max(50).default([]), talk: z.number().int().min(0).max(1000).default(0), fill: form,
    check: z.enum(['unsure', 'always', 'never']).default('unsure'), who: who.default(null), due: stepDue.default(null), late: late.default('remind'), watchers: watchers.default([]), view,
  }),
  z.object({ ...common, kind: z.literal('condition'), question: text, branches }),
  z.object({ ...common, kind: z.literal('parallel'), branches, join: z.enum(['all', 'first']) }),
  z.object({
    ...common, kind: z.literal('wait'), mode: z.enum(['time', 'date', 'change']), due, until: ref.nullable(), filter,
    baseId: id.nullable().optional(), target: z.string().max(80).optional(), rows: z.enum(['all', 'any']).optional(), within: due.nullable().optional(), branches: branches.optional(),
  }),
  z.object({ ...common, kind: z.literal('notify'), who, text }),
  z.object({
    ...common, kind: z.literal('message'), to: ref.nullable().optional(), text, template: z.object({ channel: z.string().max(200), id: z.string().max(300), values: z.array(z.string().max(1000)).max(30).default([]) }).nullable().optional(), reveal: z.array(ref).max(20).optional(), files: z.array(ref).max(20).default([]), wait: z.boolean().default(false), reply: field.nullable().default(null), due: due.nullable().default(null),
    branches: branches.optional(),
  }),
  z.object({ ...common, kind: z.literal('mail'), mailboxId: id.nullable().default(null), to: operand.nullable(), subject: z.string().max(1000), text: z.string().max(50_000), reveal: z.array(ref).max(20).optional(), files: z.array(ref).max(20).default([]), bulk: z.boolean().optional(), branches: branches.optional() }),
  z.object({
    ...common, kind: z.literal('paper'), paperId: id.nullable(), row: ref.nullable().default(null), format: z.enum(['pdf', 'word', 'both']).default('pdf'), field: field.nullable().default(null), rowField: id.nullable().optional(), renew: z.boolean().optional(),
    consent: z.object({ to: operand.nullable().default(null), due: due.nullable().default(null) }).nullable().optional(), branches: branches.optional(),
  }),
  z.object({ ...common, kind: z.literal('subprocess'), processId: id.nullable(), wait: z.boolean(), inputs: z.array(z.object({ fieldId: id, value: operand })).max(200) }),
  z.object({ ...common, kind: z.literal('action'), action: z.string().max(100), inputs: z.record(z.string().max(60), operand) }),
  // Чуть больше разрешённого: о слишком длинном коде проверка скажет понятнее, чем отказ сохранить черновик.
  z.object({ ...common, kind: z.literal('code'), inputs: z.array(z.object({ name: codeName, value: operand })).max(50), code: z.string().max(CODE_BYTES * 2), outputs: z.array(z.object({ key: codeName, field })).max(50) }),
  z.object({
    ...common, kind: z.literal('calculator'), who, action: text, calculatorId: id.nullable(), version: z.number().int().min(1).optional(),
    inputs: z.array(z.union([z.strictObject({ key: id, field }), z.strictObject({ key: id, value: operand })])).max(100), outputs: z.array(z.object({ key: id, field })).max(100), due: stepDue, late, watchers, view,
  }),
  z.object({ ...common, kind: z.literal('each'), baseId: id.nullable(), filter, order: id, orderDesc: z.boolean().optional(), limit: whole(100_000), sum: ref.nullable().default(null), rates, branches }),
  z.object({
    ...common, kind: z.literal('answer'), accept: z.array(z.object({ path: short, op: z.enum(keys(OPS)), value: z.union([z.strictObject({ ref }), json]).optional() })).max(20).default([]), save: save.default([]),
    sign: z.object({ secret: short, header: short, algo: z.enum(['sha256', 'sha512', 'sha1']) }).nullable().default(null), due: due.nullable().default(null), branches,
  }),
  z.object({ ...common, kind: z.literal('total'), baseId: id.nullable(), filter, op: z.enum(['count', 'sum', 'avg', 'min', 'max', 'first', 'last']), of: id.nullable().default(null), order: ref.optional(), rates, field }),
  z.object({ ...common, kind: z.literal('goto'), target: id.nullable() }),
  z.object({ ...common, kind: z.literal('end'), label: short, outcome: z.enum(['ok', 'fail']), show: z.boolean().optional() }),
])) as z.ZodType<Step>;

export function readHttpStep(value: unknown): HttpStep {
  const parsed = step.safeParse(value);
  if (!parsed.success || parsed.data.kind !== 'http') throw bad('Настройки запроса не распознаны');
  return parsed.data;
}

/** Шаги из запроса «Попробовать». */
export function readToolStep(value: unknown): ToolStep {
  const parsed = step.safeParse(value);
  if (!parsed.success || parsed.data.kind !== 'tool') throw bad('Настройки инструмента не распознаны');
  return parsed.data;
}
export function readAiStep(value: unknown): AiStep {
  const parsed = step.safeParse(value);
  if (!parsed.success || parsed.data.kind !== 'ai') throw bad('Настройки шага «ИИ» не распознаны');
  return parsed.data;
}
/** Код из запроса «Попробовать». */
export function readCodeStep(value: unknown): CodeStep {
  const parsed = step.safeParse(value);
  if (!parsed.success || parsed.data.kind !== 'code') throw bad('Настройки шага с кодом не распознаны');
  return parsed.data;
}

const path = z.string().trim().min(1, 'Не выбрано, откуда взять значение').max(500);
/** В черновике путь ещё не выбран: об этом скажет проверка перед публикацией. */
const draftPath = z.string().trim().max(500);
const readWay = {
  list: z.enum(LIST_WAYS).optional().describe('Что взять из списка: first первое, last последнее, join всё через запятую, count сколько их, sum сумму. Нет значения: в текст через запятую, иначе первое'),
  as: z.enum(READ_WAYS).optional().describe('minor: сумма в самых мелких единицах валюты, 1099 это 10,99; dmy или mdy: день или месяц стоит первым в дате 03/04/2026; point или comma: дробь в числе отделяет точка или запятая. Без point и comma сумма «1,299» читается как тысяча двести девяносто девять, а число как дробь'),
};
const secretName = z.string().trim().max(300);
/** Старт «Из другого сервиса». Разбор пробного сообщения проверяет им же настройку, которую ещё не сохранили. */
export const hookStart = z.object({
  kind: z.literal('webhook'),
  take: z.array(z.object({
    field: id, path, ...readWay, rows: z.object({
      set: z.array(z.object({ field: id.describe('Ключ поля базы'), path: draftPath, ...readWay })).max(50).describe('Что записать в новую строку: [{ field: ключ поля базы, path: "items.*.name" }]'),
      key: id.optional().describe('Ключ поля базы, по которому узнать уже имеющуюся строку и взять её вместо новой'),
    }).optional().describe('Только для поля типа link: на каждый элемент списка path завести строку связанной базы, в поле попадут все эти строки'),
  })).max(200).optional(),
  each: path.optional(), once: draftPath.optional(),
  accept: z.array(z.object({ path: draftPath, op: z.enum(keys(OPS)), value: json.optional() })).max(20).optional(),
  sign: z.discriminatedUnion('way', [
    z.object({ way: z.literal('hmac'), secret: secretName, header: short, algo: z.enum(['sha256', 'sha512', 'sha1']).default('sha256'), time: short.optional(), over: short.optional() }),
    z.object({ way: z.literal('timed'), secret: secretName, header: short }),
    z.object({ way: z.literal('standard'), secret: secretName }),
    z.object({ way: z.literal('word'), secret: secretName, in: z.enum(['header', 'query', 'body']).default('header'), name: short }),
  ]).nullable().optional(),
  check: z.object({ echo: short.nullable().default(null), word: z.object({ name: short, secret: secretName }).nullable().optional() }).nullable().optional(),
});
export const hookForm = z.array(field).max(100);

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const start = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('button') }),
  z.object({ kind: z.literal('row'), baseId: id.nullable(), on: z.enum(['create', 'change']), filter }),
  z.object({
    kind: z.literal('schedule'), every: z.enum(['min', 'hour', 'day', 'week', 'month']), day: z.number().int().min(1).max(28).default(1), time: time.default('09:00'),
    n: whole(10_000).optional(), days: z.array(z.number().int().min(1).max(7)).max(7).optional(), last: z.boolean().optional(), workdays: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('date'), baseId: id.nullable(), field: z.string().max(60), shift: z.object({ n: z.number().int().min(0).max(100_000), unit: z.enum(['min', 'hour', 'day', 'workday', 'week', 'month']), dir: z.enum(['before', 'after']) }),
    time: time.nullable(), yearly: z.boolean().optional(), missed: z.boolean().optional(), filter,
  }),
  z.object({ kind: z.literal('link') }),
  hookStart,
  z.object({ kind: z.literal('client'), channels: z.array(z.string().max(40)).max(50).default([]), words: z.array(z.string().max(100)).max(50).default([]), on: z.enum(['first', 'any']).default('first'), baseId: id.nullable().default(null) }),
  z.object({ kind: z.literal('mail'), mailboxId: id.nullable().default(null), filter: filter.default({ match: 'all', items: [] }), on: z.enum(['first', 'any', 'each']).default('any'), robots: z.boolean().default(false), baseId: id.nullable().default(null) }),
]);

/** Нужна и документу настройки: по ней строится описание для ИИ-агента. */
export const def: z.ZodType<ProcessDef> = z.object({ start, form, title: text, steps: z.array(step), teams: z.array(id).max(1000).nullable(), guide: guide.optional() });

const depth = (steps: Step[]): number => 1 + Math.max(0, ...steps.flatMap((s) => branchesOf(s).map((b) => depth(b.steps))));

export function readDef(value: unknown): ProcessDef {
  const parsed = def.safeParse(value);
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    throw bad(tr('Описание процесса не распознано: {path} ({message})', { path: path.join('.') || tr('весь процесс'), message: tr(message) }));
  }
  const steps = allSteps(parsed.data.steps);
  if (steps.length > 300) throw bad('В процессе слишком много шагов: больше 300. Вынесите часть в свой блок');
  if (depth(parsed.data.steps) > 20) throw bad('Слишком много вложенных веток. Вынесите часть в свой блок');
  // Движок и ссылки находят шаги и ветки по id, поэтому повторов быть не может.
  const ids = steps.flatMap((s) => [s.id, ...branchesOf(s).map((b) => b.id)]);
  if (new Set(ids).size !== ids.length || ids.some((x) => x === 'start' || x === 'finish')) throw bad('В процессе повторяются номера шагов');
  return parsed.data;
}
