import { cleanFilter, kindOf, parseNumber, type FieldDef } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { emptyCommission, rateless, type CommissionDef, type MotivationNames, type RuleOptions } from '@crm/shared/motivation';
import { can, ledFor, type Access } from '@crm/shared/rights';
import { useMe } from '../../app/session';

export const MOT = ['/motivation'];
/** Уровни стоят и в общих списках: по ним выбирают уровень в формах процессов. */
export const LEVELS = ['/motivation', '/directory'];

const rightsIn = (access: Access) => ({ manage: can(access, 'motivation'), leads: ledFor(access, 'growth').length > 0 });
export const useRights = () => rightsIn(useMe().access);
export const useTabs = () => motivationTabs(useMe().access);
/** Вкладки раздела. По ним же ищет быстрый поиск. */
export function motivationTabs(access: Access) {
  const { manage, leads } = rightsIn(access);
  return [
    { path: '/motivation', name: tr('Мой рост'), show: true },
    { path: '/motivation/team', name: tr('Команда'), show: leads },
    { path: '/motivation/all', name: tr('Все сотрудники'), show: manage },
    { path: '/motivation/levels', name: tr('Уровни'), show: manage },
    { path: '/motivation/promotions', name: tr('Повышения'), show: manage },
    { path: '/motivation/commissions', name: tr('Правила комиссий'), show: manage },
    { path: '/motivation/accrued', name: tr('Начислено'), show: manage },
  ];
}

/** Число, как его печатает человек: без пробелов между тысячами. */
export const typed = (n: number | null | undefined) => (n === null || n === undefined ? '' : n.toLocaleString(locale(), { maximumFractionDigits: 8, useGrouping: false }));
export const num = (s: string) => parseNumber(s) ?? 0;
export const dayOf = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '');
export const afterDays = (today: string, days: number) => dayOf(`${new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)}T12:00:00`);

// ——— Из чего собирают правило ———

interface Over {
  processes: string[];
  kinds: string[];
}
export const processesOf = (o: RuleOptions, x: Over) => o.processes.filter((p) => x.processes.includes(p.id) || x.kinds.includes(p.kindId));
/** Поля выбранных процессов. Одинаковые названия различаем процессом. */
export function fieldsOf(o: RuleOptions, x: Over, all = false): FieldDef[] {
  const list = processesOf(o, x);
  const out = new Map<string, FieldDef & { process: string }>();
  for (const p of list.length || !all ? list : o.processes) for (const f of p.fields) if (!out.has(f.id)) out.set(f.id, { ...f, process: p.name });
  const found = [...out.values()];
  return found.map(({ process, ...f }) => (found.some((x) => x.id !== f.id && x.name === f.name) ? { ...f, name: `${f.name} (${process})` } : f));
}
export const isMoney = (f: FieldDef) => kindOf(f) === 'money';
export const stepsOf = (o: RuleOptions, x: Over) => processesOf(o, x).flatMap((p) => p.steps.map((s) => ({ value: s.id, label: s.name, hint: p.name })));

export function namesOf(o: RuleOptions, grades: { id: string; name: string }[]): MotivationNames {
  const gone = tr('уже удалено');
  const fields = new Map(o.processes.flatMap((p) => p.fields.map((f) => [f.id, f])));
  const steps = new Map(o.processes.flatMap((p) => p.steps.map((s) => [s.id, s.name])));
  const name = (list: { id: string; name: string }[]) => (id: string) => list.find((x) => x.id === id)?.name ?? gone;
  return { process: name(o.processes), kind: name(o.kinds), grade: name(grades), field: (id) => fields.get(id)?.name ?? gone, about: (id) => fields.get(id), step: (id) => steps.get(id) ?? gone };
}

/** Правило, пока его набирают: числа ещё строки. */
export type RuleDraft = Omit<CommissionDef, 'rate' | 'rates' | 'limit'> & { name: string; active: boolean; rate: string; rates: Record<string, string>; limit: string };
export const draftOf = (r?: { name: string; active: boolean; def: CommissionDef }): RuleDraft => {
  const def = r?.def ?? emptyCommission();
  return { ...def, name: r?.name ?? '', active: r?.active ?? false, rate: r && !rateless(def) ? typed(def.rate) : '', rates: Object.fromEntries(Object.entries(def.rates).map(([k, v]) => [k, typed(v)])), limit: typed(def.limit) };
};
export function defOf(d: RuleDraft, o: RuleOptions): CommissionDef {
  const { name: _, active: __, ...def } = d;
  return {
    ...def, rate: num(d.rate), rates: Object.fromEntries(Object.entries(d.rates).filter(([, v]) => v.trim()).map(([k, v]) => [k, num(v)])), limit: d.limit.trim() ? num(d.limit) : null, filter: cleanFilter(d.filter, fieldsOf(o, d)),
  };
}
