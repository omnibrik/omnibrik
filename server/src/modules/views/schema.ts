// Описание отчёта: по нему проверяют запросы и документ настройки, и по нему же отчёт составляет ИИ-агент.
import { z } from 'zod';
import { MAX_SOON } from '@crm/shared/fields';
import { later, tr } from '@crm/shared/i18n';
import { FNS, PERIODS, STEPS, VIEWS, type DateStep, type Fn, type PeriodKind, type ReportConfig, type ReportView } from '@crm/shared/report';
import { filterSchema } from '../bases/common.ts';

const keys = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as [T, ...T[]];
const words = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}: ${tr(v).toLowerCase()}`).join(', ');
const field = z.string().max(130);
const day = z.iso.date('Укажите дату');

export const periodSchema = z.object({
  field: field.nullable().default(null).describe('Дата отбора. id поля с датой; null: главная дата источника'),
  kind: z.enum(keys<PeriodKind>(PERIODS)).default('month').describe(later(() => tr('Период. {list}', { list: words(PERIODS) }))),
  from: day.nullish().describe('Начало. ГГГГ-ММ-ДД, только для kind custom'),
  to: day.nullish().describe('Конец. ГГГГ-ММ-ДД включительно, только для kind custom'),
  days: z.number().int().min(0).max(MAX_SOON).nullish().describe('Дней вперёд. Только для kind next: с сегодняшнего дня и ещё столько дней, 0 это один сегодняшний день. Обычно 14'),
});
export const configSchema = z.object({
  source: z.string().min(1).max(40).describe('Источник. base: строки базы, requests: заявки, tasks: задачи и решения, issued: выдача строк, operations: операции, accruals: начисления'),
  of: z.string().max(80).nullable().default(null).describe('Уточнение источника. Для base это база; для requests процесс, null: заявки всех процессов; для остальных null'),
  filter: filterSchema.default({ match: 'all', items: [] }).describe('Условие отбора. Поля источника'),
  period: periodSchema.default({ field: null, kind: 'month' }).describe('Период'),
  groups: z.array(z.object({
    field: field.describe('Поле источника'), step: z.enum(keys<DateStep>(STEPS)).optional().describe(later(() => tr('Шаг. Для дат, {list}', { list: words(STEPS) }))),
  })).max(2, 'Групп может быть не больше двух').default([]).describe('Группировка. До двух уровней'),
  measures: z.array(z.object({
    id: z.string().regex(/^[\w-]{1,40}$/).describe('Ключ показателя, неповторимый внутри отчёта'),
    name: z.string().trim().min(1, 'Назовите показатель').max(100).describe('Название'),
    fn: z.enum(keys<Fn>(FNS)).describe(later(() => tr('Что считать. {list}. share без filter: доля группы в целом, с filter: какая часть группы подходит условию', { list: words(FNS) }))),
    field: field.nullable().default(null).describe('Поле. Число или сумма; для count и share null'),
    filter: filterSchema.nullish().describe('Условие показателя. Считать только подходящие записи'),
    good: z.enum(['up', 'down']).optional().describe('Куда хорошо. up: чем больше, тем лучше; down: чем меньше, тем лучше'),
  })).min(1, 'Добавьте хотя бы один показатель').max(12).describe('Показатели. По первому идёт порядок и строится график'),
  view: z.enum(keys<ReportView>(VIEWS)).default('table').describe(later(() => tr('Вид. {list}', { list: Object.entries(VIEWS).map(([k, v]) => `${k}: ${tr(v.name).toLowerCase()}`).join(', ') }))),
  currency: z.string().max(10).nullable().default('main').describe('Валюта. null: каждая отдельно, main: всё в основной, иначе код валюты'),
  rateSetId: z.string().max(80).nullable().default(null).describe('Набор курсов. null: основной'),
  compare: z.enum(['none', 'prev', 'year']).default('none').describe('Сравнение. prev: с прошлым таким же периодом, year: с тем же периодом год назад'),
  goal: z.object({
    measure: z.string().max(40).describe('Ключ показателя'), per: z.enum(['week', 'month', 'quarter', 'year']).describe('На какой срок цель'),
    plan: z.array(z.object({
      key: z.string().max(80).describe('Кому. * всем, иначе команда или сотрудник'), from: day.describe('С какой даты действует'), value: z.number().min(0).max(1e13).describe('Цель. Суммы в основных единицах валюты отчёта'),
    })).max(2000).default([]).describe('Значения. Новое записывают с новой датой, прежнее остаётся для прошлых периодов'),
  }).nullable().default(null).describe('Цель'),
  funnel: z.object({ field: field.describe('Поле с этапами. Список базы или step у заявок процесса'), stages: z.array(z.string().max(80)).max(40).describe('Этапы по порядку') }).nullable().default(null).describe('Воронка. Для вида funnel'),
  sort: z.enum(['value', 'name']).default('value').describe('Порядок. value: по первому показателю, name: по названию'),
  limit: z.number().int().min(1).max(500).default(12).describe('Сколько групп показать. Остальные складываются в одну'),
});
export const toConfig = (v: z.infer<typeof configSchema>): ReportConfig => v as ReportConfig;

export const scheduleSchema = z.object({
  every: z.enum(['day', 'week', 'month']).describe('Как часто. day: каждый день, week: каждую неделю, month: каждый месяц'),
  day: z.number().int().min(1).max(28).default(1).describe('День. Для week от 1 (понедельник) до 7, для month число от 1 до 28'),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время в виде 09:00').default('09:00').describe('Время. По часам компании'),
  roleIds: z.array(z.string().max(80)).max(100).default([]).describe('Кому. Роли; придёт только тем, кому отчёт открыт'),
}).refine((s) => s.every !== 'week' || s.day <= 7, 'День недели от 1 до 7');
