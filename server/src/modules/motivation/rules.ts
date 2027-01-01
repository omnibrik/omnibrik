// Правила комиссий: из чего их собирают, что в них может быть не так и какая версия действует для заявки.
import { z } from 'zod';
import { exprError, exprRefs } from '@crm/shared/expr';
import { conditionReady, filterFields, isDyn, isGroup, kindOf, OPS, parseNumber, type FieldDef, type Filter } from '@crm/shared/fields';
import { refusals } from '@crm/shared/flow';
import { tr } from '@crm/shared/i18n';
import { digitsOf, isCurrency, mainCurrency, toMajor, toMinor } from '@crm/shared/money';
import { alreadyPaid, HOW, payTrace, RATE_REF, rateless, twiceText, WHO, type CommissionDef, type How, type MotivationNames, type RuleOptions, type Who } from '@crm/shared/motivation';
import type { ProcessDef } from '@crm/shared/process';
import { can } from '@crm/shared/rights';
import { allSteps, locate } from '@crm/shared/tree';
import { processValues } from '@crm/shared/values';
import { getAction } from '../../core/actions.ts';
import type { SessionUser } from '../../core/access.ts';
import { bad } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import { toField } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { stepName } from '../engine/steps.ts';

export const keys = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as [T, ...T[]];
/** Число как его набирает человек: «1,5». */
export const number = z.union([z.number(), z.string().max(40)]).transform((v, ctx) => {
  const n = typeof v === 'number' ? v : parseNumber(v);
  if (n !== null && Number.isFinite(n) && Math.abs(n) < 1e13) return n;
  ctx.addIssue({ code: 'custom', message: 'Напишите число, например 1,5' });
  return z.NEVER;
});
export const code = z.string().trim().toUpperCase().refine(isCurrency, 'Такой валюты нет в списке');
export const title = (max: number) => z.string().trim().min(1, 'Напишите название').max(max, 'Слишком длинное название');
export const id = z.guid('Не найдено');
export const one = z.object({ id });

const condition = z.object({ id: z.string().max(60).default(''), field: z.string().max(200), op: z.enum(keys(OPS)), value: z.union([z.strictObject({ ref: z.string().max(200) }), z.json()]).optional() });
export const filter = z.lazy(() => z.object({ match: z.enum(['all', 'any']), items: z.array(z.union([filter, condition])).max(50) })) as unknown as z.ZodType<Filter>;
const day = z.iso.date('Укажите дату').nullable().default(null);

export const commissionBody = z.object({
  processes: z.array(id).max(200).default([]), kinds: z.array(id).max(50).default([]), filter: filter.default({ match: 'all', items: [] }),
  who: z.enum(keys<Who>(WHO)).default('doers'), steps: z.array(z.string().max(60)).max(50).default([]),
  how: z.enum(keys<How>(HOW)).default('percent'), of: z.array(z.string().max(200)).max(50).default([]), expr: z.string().max(5000).default(''),
  rate: number.default(0), lineId: id.nullable().default(null), rates: z.record(id, number).default({}), currency: code.nullable().default(null),
  limit: number.nullable().default(null), limitCurrency: code.nullable().default(null), from: day, to: day,
});

/** Экраны мотивации перечитают данные. directory: поменялись и названия уровней в общих списках. */
export async function changed(tx: Db, directory = false): Promise<void> {
  await emit(tx, 'push', { userIds: 'all', topic: 'motivation' });
  if (directory) await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
}

/** Какие поля формы заполнить в процессе повышения. Владелец может собрать свой: поля узнаются по типу, а в готовом ещё и по ключу. null: сотрудника или уровня в форме нет. */
export function promotionFields({ form }: Pick<ProcessDef, 'form'>): { user: string; from: string | null; to: string; facts: string | null } | null {
  const user = form.find((f) => f.id === 'pm_user') ?? form.find((f) => f.type === 'user');
  const grades = form.filter((f) => f.pick === 'grade');
  const to = grades.find((f) => f.id === 'pm_to') ?? grades[1] ?? grades[0];
  if (!user || !to) return null;
  const facts = form.find((f) => f.id === 'pm_facts') ?? form.find((f) => f.type === 'long' && !f.pick);
  return { user: user.id, from: grades.find((f) => f !== to)?.id ?? null, to: to.id, facts: facts?.id ?? null };
}

// ——— Из чего собирают правило ———

/** Процессы, их поля и шаги. Личные поля без права на личные данные не предлагаются. */
export async function loadOptions(db: Db, personal: boolean): Promise<RuleOptions> {
  const [kinds, processes, bases, fields] = await Promise.all([
    db`select id, name from process_kinds where archived_at is null order by position, name`,
    db`select p.id, p.key, p.name, p.kind_id, p.published, coalesce(v.def, p.draft) as def from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and not p.is_block order by p.name`,
    db`select id, name from bases`,
    db`select * from fields where archived_at is null order by position, created_at`,
  ]);
  const byBase = Map.groupBy(fields, (f) => f.base_id as string);
  const trace = (p: Record<string, any>) => payTrace({ id: p.id, name: p.name, kindId: p.kind_id, def: p.def });
  const paying = processes.filter((p) => p.published !== null).map(trace).filter((p) => p.accrues);
  const world = { base: (x: string) => byBase.get(x)?.map(toField), baseName: (x: string) => bases.find((b) => b.id === x)?.name as string | undefined, action: getAction, stepName };
  return {
    canAddProcess: false,
    kinds: kinds.map((k) => ({ id: k.id, name: k.name })),
    processes: processes.map((p) => {
      const def = p.def as ProcessDef;
      const refused = refusals(def);
      // Условие «не платить за отказ» смотрит на решение и на то, проходила ли заявка этот шаг.
      const about = new Set([...refused.flatMap((r) => filterFields({ match: 'all', items: [r.ok] })), ...allSteps(def.steps).filter((s) => s.kind === 'approval' && s.branches).map((s) => `step.${s.id}.decision`)]);
      const values = processValues(def, world).filter((v) => (['data', 'row', 'req'].includes(v.group) || about.has(v.ref)) && !v.inside && v.ref.includes('.') && v.field.type !== 'file' && (personal || !v.field.personal));
      const paid = paying.length ? alreadyPaid(trace(p), paying).map((x) => x.name) : [];
      const promotes = !!promotionFields(def) && allSteps(def.steps).some((s) => s.kind === 'action' && s.action === 'grade.set');
      return {
        id: p.id, key: p.key, name: p.name, kindId: p.kind_id, fields: values.map((v) => v.field),
        steps: allSteps(def.steps).filter((s) => s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator').map((s) => ({ id: s.id, name: stepName(s) })),
        ...(refused.length ? { refusals: refused.map(({ stepId, ...r }) => ({ ...r, step: stepName(locate(def.steps, stepId)!.step) })) } : {}),
        ...(paid.length ? { paid } : {}),
        promotes: p.published !== null && promotes, ...(p.published === null && promotes ? { promotesLater: true as const } : {}),
      };
    }),
  };
}
export const isMoney = (f: FieldDef): boolean => kindOf(f) === 'money';
/** Процессы, на которые правило действует прямо сейчас. */
export const processesOf = (o: RuleOptions, x: { processes: string[]; kinds: string[] }) => o.processes.filter((p) => x.processes.includes(p.id) || x.kinds.includes(p.kindId));

/** Что начислит за то же самое второй раз, словами. */
export const twice = (def: Pick<CommissionDef, 'processes' | 'kinds'>, o: RuleOptions): string[] => [...new Set(processesOf(o, def).flatMap((p) => p.paid ?? []))].map(twiceText);

export interface Grades {
  lines: { id: string; name: string }[];
  grades: { id: string; name: string; lineId: string }[];
}
export async function loadGrades(db: Db): Promise<Grades> {
  const [lines, grades] = await Promise.all([
    db<Grades['lines']>`select id, name from grade_lines where archived_at is null order by position, created_at`,
    db`select g.id, g.name, g.line_id from grades g join grade_lines l on l.id = g.line_id where g.archived_at is null and l.archived_at is null order by l.position, l.created_at, g.position, g.created_at`,
  ]);
  return { lines: [...lines], grades: grades.map((g) => ({ id: g.id, name: g.name, lineId: g.line_id })) };
}
export function namesOf(o: RuleOptions, g: Grades): MotivationNames {
  const gone = tr('уже удалено');
  const fields = new Map(o.processes.flatMap((p) => p.fields.map((f) => [f.id, f])));
  const steps = new Map(o.processes.flatMap((p) => p.steps.map((s) => [s.id, s.name])));
  return {
    process: (x) => o.processes.find((p) => p.id === x)?.name ?? gone, kind: (x) => o.kinds.find((k) => k.id === x)?.name ?? gone,
    field: (x) => fields.get(x)?.name ?? gone, about: (x) => fields.get(x), step: (x) => steps.get(x) ?? gone, grade: (x) => g.grades.find((y) => y.id === x)?.name ?? gone,
  };
}

// ——— Проверка ———

const conditions = (f: Filter): { field: string; ready: boolean; ref: string | null }[] =>
  f.items.flatMap((x) => (isGroup(x) ? conditions(x) : [{ field: x.field, ready: conditionReady(x), ref: isDyn(x.value) ? x.value.ref : null }]));
const NOW = ['today', 'now'];

/** Что в правиле не так: { поле: понятный текст }. Пусто: правило можно включать. ready = false: его только готовят, и ставки пока может не быть. */
export function troubles(def: CommissionDef, o: RuleOptions, g: Grades, ready = true): Record<string, string> {
  const out: Record<string, string> = {};
  const list = processesOf(o, def);
  const known = new Map(list.flatMap((p) => p.fields.map((f) => [f.id, f])));
  const lost = def.processes.some((x) => !o.processes.some((p) => p.id === x)) || def.kinds.some((x) => !o.kinds.some((k) => k.id === x));
  if (!def.processes.length && !def.kinds.length) out.processes = tr('Выберите, за какие процессы платить');
  else if (lost) out.processes = tr('Одного из выбранных процессов или видов больше нет');
  for (const c of conditions(def.filter)) {
    if (!known.has(c.field)) out.filter = c.field ? tr('В условии поле, которого нет в выбранных процессах') : tr('Допишите условие или уберите его');
    else if (!c.ready) out.filter ??= tr('Допишите условие или уберите его');
    else if (c.ref && !NOW.includes(c.ref) && !known.has(c.ref)) out.filter ??= tr('В условии поле, которого нет в выбранных процессах');
  }
  if (def.who === 'step') {
    const steps = new Set(list.flatMap((p) => p.steps.map((s) => s.id)));
    if (!def.steps.length) out.steps = tr('Выберите шаг');
    else if (def.steps.some((s) => !steps.has(s))) out.steps = tr('Выбранного шага в процессе больше нет');
  }
  const rates = [def.rate, ...Object.values(def.rates)];
  if (rates.some((r) => r < 0)) out.rate = tr('Ставка не может быть меньше нуля');
  if (def.how === 'percent') {
    if (!def.of.length) out.of = tr('Выберите, от какой суммы считать процент');
    else if (def.of.some((x) => !known.has(x))) out.of = tr('Поля с суммой нет в выбранных процессах');
    else if (def.of.some((x) => !isMoney(known.get(x)!))) out.of = tr('Процент считают от поля «Деньги»');
    if (rates.some((r) => r > 100)) out.rate = tr('Процент не бывает больше 100');
  }
  if (def.how === 'fixed') {
    const cur = def.currency ?? mainCurrency();
    if (rates.some((r) => Math.abs(toMajor(toMinor(r, cur), cur) - r) > 1e-9)) out.rate = tr('У этой валюты {n} {n|знак|знака|знаков} после запятой', { n: digitsOf(cur) });
  }
  if (def.how === 'formula') {
    const wrong = def.expr.trim() ? exprError(def.expr) : tr('Напишите формулу');
    const strange = wrong ? null : exprRefs(def.expr).find((x) => x !== RATE_REF && !known.has(x));
    if (wrong) out.expr = wrong;
    else if (strange) out.expr = tr('Поля «{name}» нет в выбранных процессах', { name: strange });
  } else if (ready && !out.rate && rateless(def)) out.rate = tr('Напишите ставку');
  if (def.lineId && !g.lines.some((l) => l.id === def.lineId)) out.lineId = tr('Этой линейки уровней больше нет');
  if (def.limit !== null && def.limit <= 0) out.limit = tr('Предел должен быть больше нуля');
  if (def.from && def.to && def.from > def.to) out.to = tr('Правило заканчивается раньше, чем начинается');
  return out;
}
/** Убирает то, что к выбранному виду расчёта не относится: иначе старый выбор всплыл бы при следующей правке. */
export function tidy(def: CommissionDef, g: Grades): CommissionDef {
  const own = new Set(g.grades.filter((x) => x.lineId === def.lineId).map((x) => x.id));
  return {
    ...def, processes: [...new Set(def.processes)], kinds: [...new Set(def.kinds)], steps: def.who === 'step' ? [...new Set(def.steps)] : [], of: def.how === 'percent' ? [...new Set(def.of)] : [], expr: def.how === 'formula' ? def.expr.trim() : '',
    rates: Object.fromEntries(Object.entries(def.rates).filter(([x]) => own.has(x))), limitCurrency: def.limit === null ? null : def.limitCurrency,
  };
}
export async function checkRule(db: Db, user: SessionUser, raw: CommissionDef, ready = true): Promise<CommissionDef> {
  const g = await loadGrades(db);
  const def = tidy(raw, g);
  const wrong = troubles(def, await loadOptions(db, can(user.access, 'personal')), g, ready);
  if (Object.keys(wrong).length) throw bad(tr('Проверьте правило: {text}', { text: Object.values(wrong)[0] }), wrong);
  return def;
}

// ——— Версии ———

export interface ActiveRule {
  id: string;
  name: string;
  version: number;
  def: CommissionDef;
  /** Которое по порядку в списке правил. */
  place: number;
}
/** Правила, действовавшие для этой заявки: включённые к её закрытию, в той версии, что стояла, когда заявку начали. */
export async function rulesFor(db: Db, r: { createdAt: Date; finishedAt: Date }): Promise<ActiveRule[]> {
  return db<ActiveRule[]>`select r.id, r.name, v.version, v.def, (row_number() over (order by r.position, r.created_at, r.id))::int as place from commission_rules r
    join lateral (select version, def from commission_rule_versions v where v.rule_id = r.id and (v.version = r.base_version or (v.version > r.base_version and v.since <= ${r.createdAt})) order by version desc limit 1) v on true
    where r.active and r.archived_at is null and r.enabled_at <= ${r.finishedAt} order by r.id`;
}
export async function versionOf(db: Db, ruleId: string, version: number): Promise<CommissionDef> {
  const [v] = await db<{ def: CommissionDef }[]>`select def from commission_rule_versions where rule_id = ${ruleId} and version = ${version}`;
  return v.def;
}
