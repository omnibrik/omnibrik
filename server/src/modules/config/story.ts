// Рассказ о процессе для каталога: шаги словами, по одной строке на шаг. Вместо значений стоят названия полей: «согласует платёж на «Сумма»».
import type { CatalogStep } from '@crm/shared/config/catalog';
import type { FieldDef, Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Executor, ProcessDef, Step } from '@crm/shared/process';
import { allSteps, branchesOf, requestFields } from '@crm/shared/tree';
import { doerStep } from '@crm/shared/values';
import { startText, stepText } from './def-text.ts';

export interface StoryWorld {
  /** Адрес объекта → его название. */
  name: (address: string) => string;
  /** Поле базы по ключу. */
  field: (key: string) => FieldDef | undefined;
}
const big = (text: string) => text.trim().replace(/^./u, (c) => c.toUpperCase());

function teller(def: ProcessDef, w: StoryWorld) {
  const forms = new Map(requestFields(def).map((f) => [f.id, f.name]));
  const steps = new Map(allSteps(def.steps).map((s) => [s.id, s]));
  /** «data.po_sum» → «Сумма». Поле связи важнее того, что из него взяли: «Клиент», а не «Имя». */
  const label = (ref: string): string | null => {
    const [head, a, b] = ref.trim().split('.');
    if (head === 'req') return { no: tr('номер заявки'), starter: tr('автор заявки') }[a] ?? null;
    const one = head === 'data' ? forms.get(a) : head === 'row' ? w.field(a)?.name : undefined;
    const last = b ? w.field(b)?.name : undefined;
    return (head === 'data' && b ? one : (last ?? one)) ?? null;
  };
  const fill = (text: string) => text.replace(/[«“]?\{\{([^{}]+)\}\}[»”]?/g, (_, ref: string) => { const name = label(ref); return !name ? '…' : ref.trim().startsWith('req.') ? name : tr('«{name}»', { name }); });
  /** Кто делает: сотрудник из поля назван этим полем, исполнитель другого шага тем, кто его делает. */
  const who = (e: Executor | null, deep = 3): Executor | null => {
    if (e?.kind !== 'ref') return e;
    const other = steps.get(doerStep(e.ref) ?? '');
    if (other && 'who' in other && deep) return who(other.who, deep - 1);
    const name = label(e.ref);
    return name ? { kind: 'external', label: tr('Сотрудник из поля «{name}»', { name }) } : e;
  };
  const value = (f: FieldDef | undefined, v: Json): string | null => {
    const picked = (Array.isArray(v) ? v : [v]).map((x) => f?.options?.find((o) => o.id === x)?.label);
    return picked.every(Boolean) ? picked.join(', ') : null;
  };
  const span = ({ n, unit }: { n: number; unit: string }) => ({ min: tr('{n} {n|минуту|минуты|минут}', { n }), hour: tr('{n} {n|час|часа|часов}', { n }), day: tr('{n} {n|день|дня|дней}', { n }), workday: tr('{n} {n|рабочий день|рабочих дня|рабочих дней}', { n }) }[unit] ?? '');
  return (s: Step): string => {
    if (s.title) return big(fill(s.title));
    if ((s.kind === 'task' || s.kind === 'approval') && s.who?.kind === 'external') return big(`${s.who.label}: ${fill(s.action)}`);
    if (s.kind === 'task' || s.kind === 'approval') return big(stepText({ ...s, who: who(s.who), action: fill(s.action) }, w.name));
    if (s.kind === 'notify') return tr('Сообщить: {who}. {text}', { who: stepText({ id: '', kind: 'task', who: who(s.who), action: ' ', form: [], due: { n: 1, unit: 'day' }, late: 'remind', watchers: [] }, w.name).replace(tr('выполняет задачу'), '').trim(), text: fill(s.text) });
    if (s.kind === 'record' && s.op === 'update' && s.baseId && s.set.length) {
      const list = s.set.map((x) => { const f = w.field(x.fieldId); const v = x.value && 'value' in x.value && x.value.value !== null ? value(f, x.value.value) : null; return v ? tr('{field}: {value}', { field: f?.name ?? '', value: v }) : (f?.name ?? ''); }).filter(Boolean);
      return tr('Записать в базу {base}: {list}', { base: w.name(s.baseId), list: list.join('; ') });
    }
    if (s.kind === 'wait' && s.mode === 'time') return tr('Подождать {span}', { span: span(s.due) });
    if (s.kind === 'wait' && s.mode === 'date' && s.until) return tr('Дождаться дня из поля «{name}»', { name: label(s.until) ?? '…' });
    if (s.kind === 'goto') { const to = steps.get(s.target ?? ''); return to && to.kind !== 'goto' ? tr('Вернуться к шагу «{step}»', { step: teller(def, w)(to) }) : tr('Вернуть назад'); }
    return big(stepText(s, w.name));
  };
}

/** Шаги по порядку. Ветка названа перед своим первым шагом: «Отказ: …». Пустых веток не видно. */
export function story(def: ProcessDef, w: StoryWorld): CatalogStep[] {
  const tell = teller(def, w);
  const walk = (steps: Step[], level: number): CatalogStep[] => steps.flatMap((s) => [
    { text: tell(s), level },
    ...branchesOf(s).flatMap((b) => walk(b.steps, level + 1).map((x, i) => (i || !b.label || s.kind === 'each' ? x : { ...x, text: tr('{branch}. {step}', { branch: b.label, step: x.text }) }))),
  ]);
  return walk(def.steps, 0);
}
export const beginning = (def: ProcessDef, w: StoryWorld): string => startText(def.start, w.name);
/** Что в процессе делает эта роль. */
export function dutiesOf(def: ProcessDef, role: string, w: StoryWorld): string[] {
  const tell = teller(def, w);
  const has = (e: unknown): boolean => { const x = e as (Executor & { otherwise?: Executor }) | null | undefined; return !!x && ((x.kind === 'role' && x.roleId === role) || has(x.otherwise)); };
  return [...new Set(allSteps(def.steps).filter((s) => 'who' in s && has(s.who)).map(tell))];
}
