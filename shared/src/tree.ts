// Работа с деревом шагов: одинаковая в конструкторе и в движке.
import type { Branch, EachStep, Executor, FormField, ProcessDef, Step, StepKind } from './process.ts';

export interface InsertPoint {
  branch: string | null;
  index: number;
}
export const pointKey = (p: InsertPoint) => `${p.branch ?? 'root'}:${p.index}`;

/** База, строка которой доступна заявке как row.<поле>. */
export const startBaseId = (def: Pick<ProcessDef, 'start'>): string | null => ('baseId' in def.start ? def.start.baseId : null);

/** База, по полям которой написано условие шага. У «Ждать» это база строки, за которой он следит. */
export const filterBaseId = (def: Pick<ProcessDef, 'start'>, step: Step): string | null => (step.kind === 'wait' ? (step.baseId ?? startBaseId(def)) : 'baseId' in step ? (step.baseId ?? null) : startBaseId(def));

export const branchesOf = (step: Step): Branch[] => ('branches' in step && step.branches) || [];
/** Кого выбирает шаг: кто его делает и кто станет отвечать за строку. */
export const peopleOf = (step: Step): Executor[] => [...('who' in step && step.who ? [step.who] : []), ...(step.kind === 'record' && step.owner ? [step.owner] : [])];

/** Тот же шаг с изменёнными ветками. Шаг без веток возвращается как есть. */
export const withBranches = <T extends Step>(step: T, fn: (b: Branch) => Branch): T =>
  'branches' in step && step.branches ? { ...step, branches: step.branches.map(fn) } : step;

export function editList(steps: Step[], branch: string | null, fn: (list: Step[]) => Step[], own: string | null = null): Step[] {
  if (own === branch) return fn(steps);
  return steps.map((s) => withBranches(s, (b) => ({ ...b, steps: editList(b.steps, branch, fn, b.id) })));
}
export function editStep(steps: Step[], id: string, fn: (s: Step) => Step): Step[] {
  return steps.map((s) => (s.id === id ? fn(s) : withBranches(s, (b) => ({ ...b, steps: editStep(b.steps, id, fn) }))));
}
export function removeStep(steps: Step[], id: string): Step[] {
  return steps.filter((s) => s.id !== id).map((s) => withBranches(s, (b) => ({ ...b, steps: removeStep(b.steps, id) })));
}

export interface Place {
  step: Step;
  list: Step[];
  index: number;
  branch: string | null;
  owner: Step | null;
}
/** Путь от корня процесса до шага. */
export function trail(steps: Step[], id: string, branch: string | null = null, owner: Step | null = null): Place[] | null {
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const here: Place = { step, list: steps, index, branch, owner };
    if (step.id === id) return [here];
    for (const b of branchesOf(step)) {
      const deeper = trail(b.steps, id, b.id, step);
      if (deeper) return [here, ...deeper];
    }
  }
  return null;
}
export const locate = (steps: Step[], id: string): Place | null => trail(steps, id)?.at(-1) ?? null;

export function walk(steps: Step[], visit: (step: Step, branch: string | null) => void, branch: string | null = null): void {
  for (const s of steps) {
    visit(s, branch);
    for (const b of branchesOf(s)) walk(b.steps, visit, b.id);
  }
}
export function allSteps(steps: Step[]): Step[] {
  const out: Step[] = [];
  walk(steps, (s) => out.push(s));
  return out;
}
export const hasBranch = (step: Step, branch: string): boolean =>
  branchesOf(step).some((b) => b.id === branch || b.steps.some((s) => hasBranch(s, branch)));

export const isSamePlace = (from: Place, to: InsertPoint) => to.branch === from.branch && (to.index === from.index || to.index === from.index + 1);

export const insertStep = (steps: Step[], step: Step, at: InsertPoint): Step[] =>
  editList(steps, at.branch, (l) => [...l.slice(0, at.index), step, ...l.slice(at.index)]);

export function moveStep(steps: Step[], id: string, to: InsertPoint): Step[] {
  const from = locate(steps, id);
  if (!from || isSamePlace(from, to)) return steps;
  if (to.branch && hasBranch(from.step, to.branch)) return steps;
  const index = to.branch === from.branch && to.index > from.index ? to.index - 1 : to.index;
  return insertStep(removeStep(steps, id), from.step, { branch: to.branch, index });
}

/** Чего нельзя внутри «Для каждой строки»: ждать людей и времени, расходиться на параллельные ветки и уходить на другие шаги. */
export const NOT_IN_LOOP: readonly StepKind[] = ['task', 'approval', 'calculator', 'wait', 'answer', 'parallel', 'each', 'goto', 'end'];
/** Шаг «Для каждой строки», внутри которого стоит этот шаг. */
export const loopOf = (steps: Step[], id: string): EachStep | null => {
  const owner = trail(steps, id)?.findLast((p) => p.owner?.kind === 'each')?.owner;
  return owner?.kind === 'each' ? owner : null;
};

/** Из этой ветки заявка дальше не идёт, а закрывается: ветка «Отказ» у «Подтверждения», если автор не выбрал «Продолжить дальше». */
export const closesAfter = (owner: Step | null | undefined, branch: string | null | undefined): boolean =>
  owner?.kind === 'approval' && !!owner.branches && owner.afterReject !== 'next' && owner.branches[1]?.id === branch;

/** После такого шага заявка дальше вниз не идёт. */
export const endsHere = (step: Step): boolean => {
  if (step.kind === 'goto' || step.kind === 'end') return true;
  if (step.kind === 'each') return false;
  const inner = branchesOf(step).filter((b) => !closesAfter(step, b.id));
  return inner.length > 0 && inner.every((b) => b.steps.some(endsHere));
};

/** Форма, которую на этом шаге заполняет человек. */
export function formOf(step: Step | null | undefined): FormField[] {
  if (step?.kind === 'task' || step?.kind === 'approval') return step.form;
  if (step?.kind === 'calculator') return step.inputs.flatMap((x) => ('field' in x ? [x.field] : []));
  // Поля заполняет ИИ, а форму видит тот, кто проверяет его ответ.
  if (step?.kind === 'ai') return step.fill;
  return [];
}
/** Поле формы запуска, в которое встаёт строка, с которой запускают: первая связь с её базой. У «Ремонта» это «Клиент». */
export const rowField = (form: FormField[], baseId: string): FormField | undefined => form.find((f) => f.type === 'link' && f.linkBaseId === baseId);
/** Поля, которые шаг добавляет в заявку. */
export function fieldsOfStep(step: Step): FormField[] {
  if (step.kind === 'task' || step.kind === 'approval') return step.form;
  if (step.kind === 'code') return step.outputs.map((x) => x.field);
  if (step.kind === 'calculator') return [...formOf(step), ...step.outputs.map((x) => x.field)];
  if (step.kind === 'calc') return [step.field];
  if (step.kind === 'convert') return step.rateField ? [step.field, step.rateField] : [step.field];
  if (step.kind === 'http' || step.kind === 'answer' || step.kind === 'tool') return step.save.map((s) => s.field);
  if (step.kind === 'ai') return step.fill;
  if (step.kind === 'total') return [step.field];
  if (step.kind === 'message') return step.wait && step.reply ? [step.reply] : [];
  if (step.kind === 'paper') return step.field ? [step.field] : [];
  return [];
}
/** Поля форм, которые может заполнять человек без входа в CRM: форма запуска, она бывает и в кабинете клиента, и шаги внешних участников. */
export const outsideFields = (def: Pick<ProcessDef, 'form' | 'steps'>): FormField[] => [...def.form, ...allSteps(def.steps).flatMap((s) => ('who' in s && s.who?.kind === 'external' ? formOf(s) : []))];
/** Все поля заявки: форма запуска и поля шагов, без повторов по id. */
export function requestFields(def: ProcessDef): FormField[] {
  const out = new Map(def.form.map((f) => [f.id, f]));
  for (const s of allSteps(def.steps)) for (const f of fieldsOfStep(s)) if (f.id && !out.has(f.id)) out.set(f.id, f);
  return [...out.values()];
}
