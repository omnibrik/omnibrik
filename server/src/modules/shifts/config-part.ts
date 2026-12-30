// График смен в документе настройки: виды смен, сколько людей нужно и правила. Сам график это жизнь людей, в документе его нет.
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { COLORS } from '@crm/shared/directory';
import { mark, tr } from '@crm/shared/i18n';
import type { DutyBlock } from '@crm/shared/section';
import { RULES, type ShiftRules } from '@crm/shared/shifts';
import type { Db } from '../../db.ts';
import { collection, describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { registerBlock } from '../views/blocks.ts';
import { loadRules } from './duty.ts';
import { rulesShape } from './settings.ts';
import { toKind, toNeed } from './store.ts';

registerBlock<DutyBlock>({
  kind: 'duty', about: mark('Кто сейчас на смене. Кому это видно, решают правила графика'), sight: async (_db, _user, b) => b,
  schema: { scope: z.enum(['all', 'team']).default('all').describe('Кого показать. all: всех, team: только команду того, кто смотрит') },
});

const at = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время в виде ЧЧ:ММ');
const objects = (table: string) => async (db: Db) => (await db`select id, name, archived_at from ${db(table)} order by position, created_at, id`).map((x) => ({ id: x.id, name: x.name, archived: !!x.archived_at }));

const kind = z.object({
  name: z.string().trim().min(1).max(60).describe('Название'),
  color: z.enum(COLORS).default('blue').describe('Цвет'),
  from: at.describe('Начало. ЧЧ:ММ по часам компании'),
  to: at.describe('Конец. ЧЧ:ММ. Не позже начала: смена кончается на следующий день, 08:00 и 08:00 это сутки'),
  rest: z.number().int().min(0).max(720).default(0).describe('Перерыв. Минут, в рабочее время не входит'),
});
registerConfigPart(collection<z.infer<typeof kind>>({
  tables: ['shift_kinds'], key: 'shiftKinds', title: mark('Виды смен'), one: mark('Вид смены'), cap: 'schedule', watch: ['/shifts/kinds'], item: kind, objects: objects('shift_kinds'),
  about: mark('Заготовки для графика смен: время, перерыв и цвет. Уже поставленные смены от правки вида не меняются. Кто когда работает, в документ не входит, это операции schedule.'),
  read: async ({ db }) => new Map((await db`select * from shift_kinds where archived_at is null`).map((r) => { const { id, ...k } = toKind(r); return [id, k as z.infer<typeof kind>]; })),
  create: async (ctx, k) => (await ctx.call('POST', '/shifts/kinds', k)).id,
  update: async (ctx, id, k) => void (await ctx.call('PATCH', `/shifts/kinds/${id}`, k)),
  archive: (ctx, id) => ctx.call('POST', `/shifts/kinds/${id}/archive`),
  restore: async (ctx, id) => void (await ctx.call('POST', `/shifts/kinds/${id}/restore`)),
  order: async (ctx, ids) => void (await ctx.call('PUT', '/shifts/kinds/order', { ids })),
}));

const need = z.object({
  name: z.string().trim().min(1).max(100).describe('Название'),
  team: z.string().nullable().default(null).describe('Команда. Адрес, например teams.support; считается вместе с командами внутри неё. null: люди всех команд'),
  role: z.string().describe('Роль. Адрес, например roles.manager'),
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7).describe('Дни недели. 1 понедельник, 7 воскресенье'),
  from: at.describe('С какого часа. ЧЧ:ММ'),
  to: at.describe('До какого часа. ЧЧ:ММ; не позже начала: до этого часа следующего дня'),
  people: z.number().int().min(1).max(1000).describe('Сколько людей. Не меньше стольких одновременно'),
});
type Need = z.infer<typeof need>;
registerConfigPart(collection<Need>({
  tables: ['shift_needs'], key: 'shiftNeeds', title: mark('Сколько людей нужно на смене'), one: mark('Потребность'), cap: 'schedule', needs: ['roles', 'teams'], watch: ['/shifts/needs'], item: need, objects: objects('shift_needs'),
  about: mark('Сколько людей какой роли нужно по дням и часам. По этому график смен показывает, где людей не хватает.'),
  read: async ({ db, ref }) => new Map((await db`select * from shift_needs where archived_at is null`).flatMap((r) => {
    const { id, teamId, roleId, ...n } = toNeed(r);
    const role = ref('roles', roleId);
    return role ? [[id, { name: n.name, team: ref('teams', teamId), role, days: n.days, from: n.from, to: n.to, people: n.people }] as const] : [];
  })),
  create: async (ctx, n) => (await ctx.call('POST', '/shifts/needs', body(n, ctx.id))).id,
  update: async (ctx, id, n) => void (await ctx.call('PATCH', `/shifts/needs/${id}`, body(n, ctx.id))),
  archive: (ctx, id) => ctx.call('POST', `/shifts/needs/${id}/archive`),
  restore: async (ctx, id) => void (await ctx.call('POST', `/shifts/needs/${id}/restore`)),
}));
const body = ({ team, role, ...n }: Need, id: { (ref: string): string; (ref: string | null): string | null }) => ({ ...n, teamId: id(team), roleId: id(role) });

const { checks, ...plain } = rulesShape;
const rules = z.object({
  ...Object.fromEntries(Object.entries(plain).map(([k, x]) => [k, (x as z.ZodType).default(RULES[k as keyof ShiftRules]).describe(x.description!)])),
  checks: z.object(Object.fromEntries(Object.entries(checks.shape).map(([k, x]) => [k, x.default(RULES.checks[k as keyof ShiftRules['checks']]).describe(x.description!)]))).default(RULES.checks).describe(checks.description!),
});
registerConfigPart<ShiftRules>({
  tables: ['settings'], key: 'shiftRules', title: mark('Правила графика смен'), single: true, cap: 'schedule', watch: ['/settings/shifts'],
  about: mark('Что видят и делают сами сотрудники, кто решает обмены, сколько нужно отдыха и что считать опозданием. Что делать с задачей, когда на смене никого нет, выбирают в самом шаге процесса.'),
  schema: rules as unknown as z.ZodType<ShiftRules>,
  read: ({ db }) => loadRules(db),
  diff({ before, after, name }) {
    const lines = [...describeProps(rules.shape as never, before as never, after as never, name, ['checks']), ...describeProps(checks.shape as never, before.checks as never, after.checks as never, name)];
    return lines.length ? [{ part: 'shiftRules', path: 'shiftRules', kind: 'change', title: tr('Правила графика смен'), lines }] : [];
  },
  async apply(ctx) {
    if (!same(ctx.before, ctx.after)) await ctx.call('PUT', '/settings/shifts', ctx.after);
  },
});
