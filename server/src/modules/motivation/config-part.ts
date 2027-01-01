// Уровни, правила комиссий и условия повышения в документе настройки. Кто на каком уровне и сколько получил, это личные данные, их здесь нет.
import { z } from 'zod';
import { COLORS } from '@crm/shared/directory';
import { isGroup, type Condition, type Filter } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import { toMajor } from '@crm/shared/money';
import { GROWTH_PERIODS, HOW, METRICS, paidRefusals, refusalText, WHO, type CommissionDef, type GrowthPeriod, type How, type Metric, type PromotionItem, type RuleOptions, type Who } from '@crm/shared/motivation';
import type { ProcessDef, Step } from '@crm/shared/process';
import { bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { mapDef, type DefWorld } from '../config/def-map.ts';
import { collection } from '../config/describe.ts';
import { defWorld } from '../config/parts/processes.ts';
import { registerConfigPart, type ApplyContext, type ConfigPart, type ReadContext } from '../config/registry.ts';
import { keepPeople } from '../views/config-part.ts';
import { filter, keys, loadGrades, loadOptions, processesOf, twice } from './rules.ts';

const name = (max: number) => z.string().trim().min(1).max(max).describe('Название');
const about = z.string().trim().max(2000).default('').describe('Описание');
const objects = (table: 'grade_lines' | 'commission_rules' | 'promotion_rules') => async (db: Db) =>
  (await db`select id, key, name, archived_at from ${db(table)} order by ${table === 'promotion_rules' ? db`created_at` : db`position, created_at`}, id`).map((x) => ({ id: x.id, key: x.key, name: x.name, archived: !!x.archived_at }));

// ——— Уровни ———

const line = z.object({ name: name(80), about, role: z.string().nullable().default(null).describe('Роль. Адрес, например roles.junior: кто получит эту роль, сразу встанет на первый уровень. null: уровни назначают руками') });
type Line = z.infer<typeof line>;
const lineBody = (ctx: ApplyContext, l: Line) => ({ name: l.name, about: l.about, roleId: ctx.id(l.role) });
registerConfigPart(
  collection<Line>({
    tables: ['grade_lines'], key: 'gradeLines', title: mark('Линейки уровней'), one: mark('Линейка'), cap: 'motivation', needs: ['roles'], watch: ['/motivation/lines'], keyTable: 'grade_lines',
    about: mark('Своя линейка для каждого вида работы: «Джун», «Продажи». Сами уровни лежат в разделе grades. Кто на каком уровне, это данные, в документ они не входят.'),
    item: line, objects: objects('grade_lines'),
    read: async (ctx) => new Map((await ctx.db`select id, name, about, role_id from grade_lines where archived_at is null`).map((l) => [l.id, { name: l.name, about: l.about, role: ctx.ref('roles', l.role_id) }])),
    create: async (ctx, l) => (await ctx.call('POST', '/motivation/lines', lineBody(ctx, l))).id,
    update: (ctx, id, l) => ctx.call('PATCH', `/motivation/lines/${id}`, lineBody(ctx, l)),
    archive: (ctx, id) => ctx.call('POST', `/motivation/lines/${id}/archive`),
    restore: (ctx, id) => ctx.call('POST', `/motivation/lines/${id}/restore`),
  }),
);

const grade = z.object({
  name: name(60), line: z.string().describe('Линейка. Адрес, например gradeLines.junior; у готового уровня не меняется'), color: z.enum(COLORS).default('slate').describe('Цвет'), about,
  hourRate: z.number().positive().nullable().default(null).describe('Ставка часа. В основных единицах валюты; действует у тех, кому назначена схема с оплатой за час по уровню. null: от уровня не зависит'),
  hourCurrency: z.string().nullable().default(null).describe('Валюта ставки часа. Код; null: основная'),
});
type Grade = z.infer<typeof grade>;
const gradeBody = (g: Grade) => ({ name: g.name, color: g.color, about: g.about, hourRate: g.hourRate, hourCurrency: g.hourRate === null ? null : g.hourCurrency });
registerConfigPart({
  ...collection<Grade>({
    tables: ['grades', 'grade_hours'], key: 'grades', title: mark('Уровни'), one: mark('Уровень'), cap: 'motivation', needs: ['gradeLines', 'money', 'currencies'], watch: ['/motivation/grades'], keyTable: 'grades',
    about: mark('Уровни по порядку: внутри линейки первый стоит раньше старшего. От уровня могут зависеть ставка комиссии и ставка часа.'),
    item: grade,
    objects: async (db) => (await db`select g.id, g.key, g.name, coalesce(g.archived_at, l.archived_at) as gone from grades g join grade_lines l on l.id = g.line_id order by g.position, g.created_at, g.id`).map((g) => ({ id: g.id, key: g.key, name: g.name, archived: !!g.gone })),
    read: async (ctx) => new Map((await ctx.db`select g.id, g.name, g.line_id, g.color, g.about, h.rate, h.currency from grades g left join lateral (select rate, currency from grade_hours where grade_id = g.id order by from_day desc limit 1) h on true where g.archived_at is null`)
      .map((g) => [g.id, { name: g.name, line: ctx.ref('gradeLines', g.line_id) ?? '', color: g.color, about: g.about, hourRate: g.rate === null ? null : toMajor(g.rate, g.currency), hourCurrency: g.rate === null ? null : g.currency }])),
    create: async (ctx, g) => (await ctx.call('POST', '/motivation/grades', { ...gradeBody(g), lineId: ctx.id(g.line) })).id,
    update: async (ctx, id, g) => {
      const [now] = await ctx.tx`select line_id from grades where id = ${id}`;
      if (now.line_id !== ctx.id(g.line)) throw bad(tr('Уровень «{name}»: перенести его в другую линейку нельзя, создайте там новый', { name: g.name }));
      await ctx.call('PATCH', `/motivation/grades/${id}`, gradeBody(g));
    },
    archive: (ctx, id) => ctx.call('POST', `/motivation/grades/${id}/archive`),
    restore: (ctx, id) => ctx.call('POST', `/motivation/grades/${id}/restore`),
    order: (ctx, ids) => ctx.call('PUT', '/motivation/grades/order', { ids }),
  }),
  human: (before: Grade | undefined, after: Grade | undefined) => ((before?.hourRate ?? null) !== (after?.hourRate ?? null) || (after?.hourRate && before?.hourCurrency !== after.hourCurrency) ? tr('Ставка часа меняет зарплату людей, поэтому применяет её человек') : null),
} satisfies ConfigPart);

// ——— Ссылки на поля заявок ———

/**
 * Поля в правиле записаны ссылками заявки, а поля баз в документе зовутся ключами. Переводит их тот же код, что и описание процесса:
 * правило на минуту становится шагом «Условие» того процесса, который это поле знает.
 */
class Refs {
  private world: DefWorld;
  private options: RuleOptions;
  private defs: Map<string, ProcessDef>;
  private constructor(world: DefWorld, options: RuleOptions, defs: Map<string, ProcessDef>) {
    this.world = world;
    this.options = options;
    this.defs = defs;
  }
  static async open(ctx: ReadContext | ApplyContext<any>): Promise<Refs> {
    const db = 'db' in ctx ? ctx.db : ctx.tx;
    const toSystem = 'tx' in ctx;
    const defs = new Map((await db<{ id: string; def: ProcessDef }[]>`select p.id, coalesce(v.def, p.draft) as def from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and not p.is_block`).map((p) => [p.id, p.def]));
    const toDoc = await defWorld(db, ctx.names, 'doc', (id) => id);
    // Обратный перевод начинается с описания в том виде, в каком оно стоит в документе.
    if (toSystem) for (const [id, def] of defs) defs.set(id, mapDef(def, toDoc));
    return new Refs(toSystem ? await defWorld(db, ctx.names, 'system', ctx.id) : toDoc, await loadOptions(db, true), defs);
  }
  private known = (processId: string, ref: string) => !!this.options.processes.find((p) => p.id === processId)?.fields.some((f) => f.id === ref);
  private condition(c: Condition, over: { processes: string[]; kinds: string[] }): Condition {
    const list = over.processes.length || over.kinds.length ? processesOf(this.options, over) : this.options.processes;
    let first: Condition | null = null;
    for (const p of list) {
      const def = this.defs.get(p.id);
      if (!def) continue;
      const probe: Step = { id: '~', kind: 'condition', question: '', branches: [{ id: '~', label: '', rule: { match: 'all', items: [c] }, steps: [] }] };
      const step = mapDef({ ...def, steps: [...def.steps, probe] }, this.world).steps.at(-1) as Extract<Step, { kind: 'condition' }>;
      const out = step.branches[0].rule!.items[0] as Condition;
      if (this.known(p.id, this.world.side === 'doc' ? c.field : out.field)) return out;
      first ??= out;
    }
    return first ?? c;
  }
  refusals = (def: CommissionDef) => paidRefusals(def, this.options);
  twice = (def: CommissionDef) => twice(def, this.options);
  filter = (f: Filter, over: { processes: string[]; kinds: string[] }): Filter => ({ ...f, items: f.items.map((x) => (isGroup(x) ? this.filter(x, over) : this.condition(x, over))) });
  ref = (field: string, over: { processes: string[]; kinds: string[] }): string => this.condition({ id: '', field, op: 'filled' }, over).field;
  expr = (text: string, over: { processes: string[]; kinds: string[] }): string => text.replace(/\{([^{}]+)\}/g, (_, r: string) => `{${this.ref(r.trim(), over)}}`);
}

/** Раздел применяется во втором проходе, после публикации: правило может опираться на поле, которое появилось в этом же документе. */
const afterProcesses = <T>(part: ConfigPart<T>): ConfigPart<T> => ({ ...part, apply: async () => {}, finish: part.apply });
const toggle = async (ctx: ApplyContext<any>, url: string, was: boolean, now: boolean) => {
  if (was !== now) await ctx.call('POST', `${url}/${now ? 'on' : 'off'}`);
};
const over = { processes: z.array(z.string()).default([]).describe('Процессы. Адреса, например processes.p2p_deal'), kinds: z.array(z.string()).default([]).describe('Виды процессов. Адреса, например kinds.sales: считаются все процессы вида, и будущие тоже') };

// ——— Правила комиссий ———

const commission = z.object({
  name: name(120), active: z.boolean().default(false).describe('Включено. true: по заявкам, закрытым с этого момента, начисляются деньги'), ...over,
  filter: filter.default({ match: 'all', items: [] }).describe('Дополнительные условия. Поля записаны ссылками заявки: data.<поле формы>, row.<ключ поля базы>'),
  who: z.enum(keys<Who>(WHO)).default('doers').describe('Кому. doers: всем исполнителям задач поровну, starter: тому, кто запустил, step: исполнителю шагов из steps, lead: руководителю команды заявки'),
  steps: z.array(z.string()).default([]).describe('Шаги. Для step: id шагов процесса'),
  how: z.enum(keys<How>(HOW)).default('percent').describe('Сколько. percent: процент от суммы, fixed: постоянная сумма, formula: по формуле'),
  of: z.array(z.string()).default([]).describe('От какой суммы процент. Денежные поля ссылками, например data.d_sum; берётся первое заполненное'),
  formula: z.string().max(5000).default('').describe('Формула. Поля в фигурных скобках: {data.d_sum} * {rate} / 100, где {rate} ставка уровня'),
  rate: z.number().min(0).default(0).describe('Ставка. Процент, сумма в основных единицах или значение {rate}; действует у всех, для кого нет своей в rates'),
  line: z.string().nullable().default(null).describe('Линейка уровней. Адрес: от уровня в ней зависит ставка. null: ставка одна для всех'),
  rates: z.array(z.object({ grade: z.string().describe('Уровень. Адрес'), rate: z.number().min(0).describe('Ставка на этом уровне') })).default([]).describe('Ставки уровней'),
  currency: z.string().nullable().default(null).describe('Валюта комиссии. Код; null: для процента валюта самого поля, иначе основная'),
  limit: z.number().positive().nullable().default(null).describe('Предел за месяц на человека. В основных единицах; null: без предела'),
  limitCurrency: z.string().nullable().default(null).describe('Валюта предела. Код; null: основная'),
  from: z.iso.date().nullable().default(null).describe('Действует с. Дата закрытия заявки, ГГГГ-ММ-ДД'), to: z.iso.date().nullable().default(null).describe('Действует по. Включительно'),
});
type Commission = z.infer<typeof commission>;
const systemIds = (ctx: ApplyContext<any>, x: { processes: string[]; kinds: string[] }) => ({ processes: x.processes.map((p) => ctx.id(p)), kinds: x.kinds.map((k) => ctx.id(k)) });
async function commissionBody(ctx: ApplyContext<any>, r: Commission, old: CommissionDef | null) {
  const refs = await Refs.open(ctx);
  const x = systemIds(ctx, r);
  const lost = () => ctx.warn('note', tr('Правило «{name}»: условие по сотруднику или строке базы пропадёт, они в документ не входят', { name: r.name }));
  const def: CommissionDef = {
    ...x, filter: keepPeople(refs.filter(r.filter, x), old?.filter, lost), who: r.who, steps: r.steps, how: r.how, of: r.of.map((f) => refs.ref(f, x)), expr: refs.expr(r.formula, x), rate: r.rate, lineId: ctx.id(r.line),
    rates: Object.fromEntries(r.rates.map((y) => [ctx.id(y.grade), y.rate])), currency: r.currency, limit: r.limit, limitCurrency: r.limitCurrency, from: r.from, to: r.to,
  };
  for (const text of refs.twice(def)) ctx.warn('note', tr('Правило «{name}». {text}', { name: r.name, text }));
  for (const x of refs.refusals(def)) ctx.warn('note', tr('Правило «{name}». {text}. Если так нельзя, добавьте условие по решению на этом шаге', { name: r.name, text: refusalText(x) }));
  return { name: r.name, def };
}
const PAYS = () => tr('Включённое правило начисляет людям деньги, поэтому включает и меняет его человек. Выключенное можно подготовить и проверить на прошлом месяце');
registerConfigPart(afterProcesses({
  ...collection<Commission>({
    tables: ['commission_rules', 'commission_rule_versions'], key: 'commissionRules', title: mark('Правила комиссий'), one: mark('Правило'), cap: 'motivation', needs: ['processes', 'kinds', 'grades', 'gradeLines', 'money', 'currencies'], watch: ['/motivation/rules'], keyTable: 'commission_rules',
    about: mark('За что, кому и сколько начислять, когда заявка закрыта успешно. Правка включённого правила действует на заявки, начатые после неё. Сами начисления это данные, в документ они не входят.'),
    item: commission, objects: objects('commission_rules'),
    async read(ctx) {
      const rows = await ctx.db<{ id: string; name: string; active: boolean; def: CommissionDef }[]>`select r.id, r.name, r.active, v.def from commission_rules r join commission_rule_versions v on v.rule_id = r.id and v.version = r.version where r.archived_at is null`;
      // Поля всех процессов собирать дорого, а правил у большинства компаний нет.
      if (!rows.length) return new Map();
      const [refs, { grades }] = await Promise.all([Refs.open(ctx), loadGrades(ctx.db)]);
      return new Map(rows.map(({ id, name, active, def: d }): [string, Commission] => [id, {
        name, active, processes: d.processes.flatMap((p) => ctx.ref('processes', p) ?? []), kinds: d.kinds.flatMap((k) => ctx.ref('kinds', k) ?? []), filter: refs.filter(d.filter, d), who: d.who, steps: d.steps, how: d.how,
        of: d.of.map((f) => refs.ref(f, d)), formula: refs.expr(d.expr, d), rate: d.rate, line: ctx.ref('gradeLines', d.lineId), rates: grades.flatMap((g) => { const at = ctx.ref('grades', g.id); return at && g.id in d.rates ? [{ grade: at, rate: d.rates[g.id] }] : []; }),
        currency: d.currency, limit: d.limit, limitCurrency: d.limitCurrency, from: d.from, to: d.to,
      }]));
    },
    async create(ctx, r) {
      const { id } = await ctx.call('POST', '/motivation/rules', await commissionBody(ctx, r, null));
      await toggle(ctx, `/motivation/rules/${id}`, false, r.active);
      return id;
    },
    async update(ctx, id, r) {
      const [now] = await ctx.tx<{ active: boolean; def: CommissionDef }[]>`select r.active, v.def from commission_rules r join commission_rule_versions v on v.rule_id = r.id and v.version = r.version where r.id = ${id}`;
      await ctx.call('PATCH', `/motivation/rules/${id}`, await commissionBody(ctx, r, now.def));
      await toggle(ctx, `/motivation/rules/${id}`, now.active, r.active);
    },
    archive: (ctx, id) => ctx.call('POST', `/motivation/rules/${id}/archive`),
    restore: (ctx, id) => ctx.call('POST', `/motivation/rules/${id}/restore`),
    order: (ctx, ids) => ctx.call('PUT', '/motivation/rules/order', { ids }),
  }),
  human: (before: Commission | undefined, after: Commission | undefined) => (before?.active || after?.active ? PAYS() : null),
}));

// ——— Условия повышения ———

const promotion = z.object({
  name: name(150), from: z.string().describe('С уровня. Адрес, например grades.junior_1'), to: z.string().describe('На уровень. Адрес уровня той же линейки'),
  active: z.boolean().default(false).describe('Включено. true: система сама предложит повышение, решит его руководитель команды'),
  match: z.enum(['all', 'any']).default('all').describe('Сочетание условий. all: нужны все, any: хватит любого'),
  period: z.enum(keys<GrowthPeriod>(GROWTH_PERIODS)).default('month').describe('За какое время считать. month: текущий месяц, days30 и days90: последние 30 и 90 дней, grade: с начала уровня'),
  items: z.array(z.object({
    metric: z.enum(keys<Metric>(METRICS)).describe('Показатель. closed: закрыто процессов, sum: на какую сумму в основной валюте, days: дней на уровне, late: процент просроченных, returned: процент возвращённых на доработку'),
    value: z.number().min(0).describe('Значение. Для closed, sum и days не меньше него, для late и returned не больше'),
    as: z.enum(['doer', 'starter']).default('doer').describe('Чьи заявки. doer: где человек выполнял задачи, starter: которые он запустил'), ...over,
    of: z.array(z.string()).default([]).describe('Для sum: денежные поля ссылками. Пусто: первое денежное поле заявки'),
  })).default([]).describe('Условия'),
  process: z.string().nullable().default(null).describe('Процесс, который решает. Адрес; null: готовый «Повышение»'),
  waitDays: z.number().int().min(0).max(3650).default(30).describe('Через сколько дней после отказа предложить снова'),
});
type Promotion = z.infer<typeof promotion>;
/** Процесс не назван: берём готовый «Повышение». В системе, собранной с нуля, его ещё нет, тогда заводим. */
async function decider(ctx: ApplyContext<any>, wanted: string | null): Promise<string | null> {
  if (wanted) return ctx.id(wanted);
  const [ready] = await ctx.tx<{ id: string }[]>`select id from processes where key = 'promotion' and archived_at is null`;
  if (ready) return ready.id;
  const { id } = await ctx.call('POST', '/motivation/process');
  ctx.warn('note', tr('Появится готовый процесс «Повышение»: в нём руководитель решает, повысить ли сотрудника'));
  return id;
}
async function promotionBody(ctx: ApplyContext<any>, r: Promotion) {
  const refs = await Refs.open(ctx);
  return {
    name: r.name, fromId: ctx.id(r.from), toId: ctx.id(r.to), match: r.match, period: r.period, processId: await decider(ctx, r.process), waitDays: r.waitDays,
    items: r.items.map((i) => { const x = systemIds(ctx, i); return { metric: i.metric, value: i.value, as: i.as, ...x, of: i.of.map((f) => refs.ref(f, x)) }; }),
  };
}
/** Процесс из этого же документа могли не опубликовать: тогда условия сохраняются выключенными. */
async function switchPromotion(ctx: ApplyContext<any>, id: string, r: Promotion, was: boolean) {
  if (r.active && !was) {
    const [p] = await ctx.tx`select p.published is not null as works from promotion_rules r join processes p on p.id = r.process_id where r.id = ${id}`;
    if (!p.works) return ctx.warn('note', tr('Повышение «{name}» останется выключенным, пока не опубликован его процесс', { name: r.name }));
  }
  await toggle(ctx, `/motivation/promotions/${id}`, was, r.active);
}
registerConfigPart(afterProcesses(
  collection<Promotion>({
    tables: ['promotion_rules'], key: 'promotionRules', title: mark('Условия повышения'), one: mark('Повышение'), cap: 'motivation', needs: ['processes', 'kinds', 'grades', 'gradeLines', 'money'], watch: ['/motivation/promotions'], keyTable: 'promotion_rules',
    about: mark('Что нужно сделать, чтобы перейти на следующий уровень. Когда условия выполнены, система запускает процесс, в котором решает человек.'),
    item: promotion, objects: objects('promotion_rules'),
    async read(ctx) {
      const rows = await ctx.db`select id, name, from_id, to_id, active, match, period, items, process_id, wait_days from promotion_rules where archived_at is null`;
      if (!rows.length) return new Map();
      const refs = await Refs.open(ctx);
      return new Map(rows.map((r): [string, Promotion] => [r.id, {
        name: r.name, from: ctx.ref('grades', r.from_id) ?? '', to: ctx.ref('grades', r.to_id) ?? '', active: r.active, match: r.match, period: r.period,
        items: (r.items as PromotionItem[]).map((i) => ({ metric: i.metric, value: i.value, as: i.as, processes: i.processes.flatMap((p) => ctx.ref('processes', p) ?? []), kinds: i.kinds.flatMap((k) => ctx.ref('kinds', k) ?? []), of: i.of.map((f) => refs.ref(f, i)) })),
        process: ctx.ref('processes', r.process_id), waitDays: r.wait_days,
      }]));
    },
    async create(ctx, r) {
      const { id } = await ctx.call('POST', '/motivation/promotions', await promotionBody(ctx, r));
      await switchPromotion(ctx, id, r, false);
      return id;
    },
    async update(ctx, id, r) {
      const [now] = await ctx.tx<{ active: boolean }[]>`select active from promotion_rules where id = ${id}`;
      await ctx.call('PATCH', `/motivation/promotions/${id}`, await promotionBody(ctx, r));
      await switchPromotion(ctx, id, r, now.active);
    },
    archive: (ctx, id) => ctx.call('POST', `/motivation/promotions/${id}/archive`),
    restore: (ctx, id) => ctx.call('POST', `/motivation/promotions/${id}/restore`),
  }),
));
