// Калькуляторы в документе настройки.
import { z } from 'zod';
import { CALC_FIELD_TYPES, CALC_LINE_TYPES, calcDefaults, type CalculatorDef } from '@crm/shared/calculator';
import type { FieldDef, Json, RowData } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { currencyOf, toMajor, toMinor } from '@crm/shared/money';
import { collection } from '../config/describe.ts';
import { registerConfigPart, type ApplyContext } from '../config/registry.ts';

const id = z.string().regex(/^[\w-]{1,60}$/).describe('Латинский ключ, неповторимый внутри калькулятора. По нему на поле и строку ссылаются формулы');
const money = {
  currency: z.string().max(10).optional().describe('Валюта суммы. Код, например USDT; не задана: основная валюта'),
  currencyField: id.optional().describe('Поле с валютой суммы. id поля типа currency из этого же калькулятора, важнее чем currency'),
};
const field = z.object({
  id, name: z.string().trim().min(1).max(300).describe('Название'),
  type: z.enum(CALC_FIELD_TYPES).describe('Тип. number число, money сумма, currency выбор валюты, list список, bool да или нет, date дата, text текст'),
  required: z.boolean().optional().describe('Обязательное'), hint: z.string().max(1000).optional().describe('Подсказка под полем'), ...money,
  options: z.array(z.object({ id, label: z.string().max(300), color: z.string().max(20).optional() })).max(300).optional().describe('Варианты списка'),
  default: z.union([z.string().max(1000), z.number(), z.boolean()]).optional().describe('Начальное значение. Сумма в основных единицах валюты, вариант списка его id, дата ГГГГ-ММ-ДД'),
});
const line = z.object({
  id, name: z.string().trim().min(1).max(300).describe('Название'), type: z.enum(CALC_LINE_TYPES).describe('Тип результата'), ...money,
  expr: z.string().max(5000).default('').describe('Формула. Ссылки на поля и строки выше в фигурных скобках: {sum} * 2%. Функции: если, округлить, мин, макс, сумма, курс, конвертация и другие. Пусто, если задан code'),
  show: z.enum(['big', 'row', 'hidden']).default('row').describe('Как показать. big крупно, row обычной строкой, hidden не показывать: промежуточный расчёт'),
  hint: z.string().max(1000).optional().describe('Пояснение к строке'),
  code: z.object({
    inputs: z.array(z.object({ name: z.string().max(60).describe('Имя в коде: input.<имя>'), ref: id.describe('id поля или строки выше') })).max(50).describe('Что получит код'),
    text: z.string().max(131_072).describe('Тело функции на JavaScript: получает input, возвращает одно значение. Работает без сети, файлов и таймеров, не дольше секунды. Суммы приходят и уходят в основных единицах'),
  }).optional().describe('Код вместо формулы. Нужно право «Добавлять код в процессы»; сначала попробуйте обойтись формулой'),
});
const calculator = z.object({
  name: z.string().trim().min(1).max(120).describe('Название'),
  about: z.string().trim().max(2000).default('').describe('Описание'),
  icon: z.string().max(40).default('calculator').describe('Значок. Имя из набора lucide'),
  fields: z.array(field).max(60).default([]).describe('Поля ввода. Что заполняет человек, по порядку. Список заменяется целиком'),
  lines: z.array(line).min(1).max(100).describe('Строки расчёта. Считаются сверху вниз. Список заменяется целиком'),
  note: z.string().max(5000).default('').describe('Пояснение под расчётом'),
});
type Doc = z.infer<typeof calculator>;

/** Начальные суммы в документе записаны в основных единицах: так их пишет и читает человек. */
const defaults = (def: Pick<CalculatorDef, 'fields'>, near: RowData, turn: (n: number, code: string | null) => number) =>
  def.fields.map((f) => (f.type === 'money' && typeof f.default === 'number' ? { ...f, default: turn(f.default, currencyOf(f as FieldDef, near)) as Json } : f));
const near = (fields: { id: string; type: string; default?: unknown }[]): RowData => Object.fromEntries(fields.flatMap((f) => (f.type === 'currency' && f.default ? [[f.id, f.default as Json]] : [])));
const toDef = (c: Doc): CalculatorDef => ({ fields: defaults(c as CalculatorDef, near(c.fields), toMinor) as CalculatorDef['fields'], lines: c.lines as CalculatorDef['lines'], note: c.note });

function warnCode(ctx: ApplyContext<Record<string, Doc>>, c: Doc, key?: string): void {
  const old = new Map((key ? ctx.before[key]?.lines : undefined)?.map((l) => [l.id, JSON.stringify(l.code)]));
  if (c.lines.some((l) => l.code && old.get(l.id) !== JSON.stringify(l.code))) {
    ctx.warn('code', tr('Калькулятор «{name}»: в нём есть новый или изменённый код. Он работает в изолированной среде, но прочитайте его', { name: c.name }), ...(key ? [`calculators.${key}`] : []));
  }
}

registerConfigPart(
  collection<Doc>({
    tables: ['calculators', 'calculator_versions'], key: 'calculators', title: mark('Калькуляторы'), one: mark('Калькулятор'), cap: ['sections', 'processes'], watch: ['/calculators'], whole: ['fields', 'lines'], keyTable: 'calculators',
    about: mark('Расчёты, которые собирают без программиста: поля ввода и строки с формулами. Открываются в разделе «Калькуляторы» и работают шагом процесса calculator. Кому калькулятор открыт, описывает раздел rights.'),
    item: calculator,
    objects: async (db) => (await db`select id, key, name, archived_at from calculators order by position, created_at`).map((c) => ({ id: c.id, key: c.key, name: c.name, archived: !!c.archived_at })),
    async read({ db }) {
      const list = await db<{ id: string; name: string; about: string; icon: string; def: CalculatorDef }[]>`select c.id, c.name, c.about, c.icon, v.def from calculators c join calculator_versions v on v.calculator_id = c.id and v.version = c.version where c.archived_at is null`;
      return new Map(list.map((c): [string, Doc] => [c.id, { name: c.name, about: c.about, icon: c.icon, fields: defaults(c.def, calcDefaults(c.def), toMajor) as Doc['fields'], lines: c.def.lines, note: c.def.note }]));
    },
    async create(ctx, c) {
      warnCode(ctx, c);
      return (await ctx.call('POST', '/calculators', { name: c.name, about: c.about, icon: c.icon, def: toDef(c) })).id;
    },
    async update(ctx, calculatorId, c, key) {
      warnCode(ctx, c, key);
      await ctx.call('PATCH', `/calculators/${calculatorId}`, { name: c.name, about: c.about, icon: c.icon, def: toDef(c) });
    },
    archive: (ctx, calculatorId) => ctx.call('POST', `/calculators/${calculatorId}/archive`),
    restore: async (ctx, calculatorId) => {
      await ctx.call('POST', `/calculators/${calculatorId}/restore`);
    },
    order: async (ctx, ids) => {
      await ctx.call('PUT', '/calculators/order', { ids });
    },
  }),
);
