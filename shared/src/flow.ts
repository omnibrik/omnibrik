// Куда заявка может дойти по схеме, не заглядывая в неё саму: пройдёт ли она мимо шага и чем закончится после отказа.
// Этим пользуются проверка перед публикацией и правила комиссий.
import { holds, isDyn, isGroup, type Condition, type FieldDef, type Filter, type Json } from './fields.ts';
import type { Branch, ProcessDef, Ref, Step } from './process.ts';
import { allSteps, branchesOf, closesAfter, locate } from './tree.ts';

/** Верно ли условие, когда известна только часть значений. null: сказать нельзя. */
export function foresee(filter: Filter, known: ReadonlyMap<Ref, Json>): boolean | null {
  const one = (x: Condition | Filter): boolean | null => (isGroup(x) ? foresee(x, known) : known.has(x.field) && !isDyn(x.value) ? holds(x.op, known.get(x.field), x.value as Json) : null);
  const all = filter.items.map(one);
  const sure = filter.match === 'any';
  return all.includes(sure) ? sure : all.includes(null) ? null : !sure || !all.length;
}

interface Walk {
  reached: Set<string>;
  /** Заявка может закончиться успешно. */
  done: boolean;
}
type Entry = { step: string } | { after: string } | { branch: Branch; of: Step };

/** Обходит все пути от начала entry. known: значения, которые уже известны. stop: дальше этого шага путь не идёт. */
export function explore(def: ProcessDef, entry: Entry | null, o: { known?: ReadonlyMap<Ref, Json>; stop?: (s: Step) => boolean } = {}): Walk {
  const out: Walk = { reached: new Set(), done: false };
  const known = o.known ?? new Map();
  const seen = new Set<string>();
  const queue: string[] = [];
  const go = (target: string | null) => {
    if (!target || seen.has(target)) return;
    seen.add(target);
    queue.push(target);
  };
  /** Проходит список до конца. false: из него не выйти. */
  const run = (list: Step[], from = 0): boolean => {
    for (const s of list.slice(from)) if (!pass(s)) return false;
    return true;
  };
  const any = (list: boolean[]) => list.includes(true);
  const pass = (s: Step): boolean => {
    out.reached.add(s.id);
    if (o.stop?.(s)) return false;
    switch (s.kind) {
      case 'goto':
        go(s.target);
        return false;
      case 'end':
        out.done ||= s.outcome === 'ok';
        return false;
      case 'approval': {
        const [yes, no] = s.branches ?? [];
        if (!no) go(s.reject);
        const [agreed, refused] = [yes ? run(yes.steps) : true, !!no && run(no.steps)];
        return agreed || (refused && !closesAfter(s, no.id));
      }
      case 'condition': {
        const open: Branch[] = [];
        for (const b of s.branches) {
          const fits = b.rule ? foresee(b.rule, known) : true;
          if (fits === false) continue;
          open.push(b);
          // Доля пропускает часть заявок к следующим веткам.
          if (fits && !b.share) break;
        }
        return !open.length || any(open.map((b) => run(b.steps)));
      }
      case 'parallel': {
        const ends = s.branches.map((b) => run(b.steps));
        return s.join === 'all' ? !ends.includes(false) : any(ends);
      }
      case 'each':
        s.branches.forEach((b) => run(b.steps));
        return true;
      default: {
        const inner = branchesOf(s);
        return !inner.length || any(inner.map((b) => run(b.steps)));
      }
    }
  };
  /** Список пройден до конца: заявка выходит к шагу-владельцу и идёт дальше. */
  const climb = (owner: Step | null, branch: string | null): void => {
    if (!owner) out.done = true;
    else if (owner.kind !== 'each' && !closesAfter(owner, branch)) after(owner.id);
  };
  const after = (id: string, skip = 1): void => {
    const at = locate(def.steps, id);
    if (at && run(at.list, at.index + skip)) climb(at.owner, at.branch);
  };
  if (!entry) {
    if (run(def.steps)) out.done = true;
  } else if ('step' in entry) after(entry.step, 0);
  else if ('after' in entry) after(entry.after);
  else if (run(entry.branch.steps)) climb(entry.of, entry.branch.id);
  for (let id = queue.pop(); id; id = queue.pop()) after(id, 0);
  return out;
}

/** Может ли заявка прийти на шаг at, ни разу не пройдя шаг id: он в другой ветке, стоит ниже или в него не всегда заходят. */
export const mayMiss = (def: ProcessDef, id: string, at: string): boolean => explore(def, null, { stop: (s) => s.id === id }).reached.has(at);

/** Может ли на шаге at не оказаться того, кто выполнил шаг id. «ИИ» при уверенном ответе обходится без человека. */
export function mayBeNobody(def: ProcessDef, id: string, at: string): boolean {
  const step = locate(def.steps, id)?.step;
  return (step?.kind === 'ai' && step.check === 'unsure') || mayMiss(def, id, at);
}

/** Отказ, после которого заявка всё же может закончиться успешно. */
export interface Refusal {
  stepId: string;
  /** decision: сотрудник отказал на подтверждении, consent: клиент не согласился с документом, answer: человек по ссылке ответил «Нет». */
  kind: 'decision' | 'consent' | 'answer';
  /** Что известно о заявке, которой отказали. */
  known: [Ref, Json][];
  /** Готовое условие: пропускает согласие и заявки, которые этот шаг не проходили. */
  ok: Condition | Filter;
}
/** Работа, ради которой заявку завели: после отказа её обычно нет. */
const WORKS: readonly Step['kind'][] = ['task', 'approval', 'calculator', 'issue', 'money'];

export function refusals(def: ProcessDef): Refusal[] {
  const steps = allSteps(def.steps);
  const out: Refusal[] = [];
  /** done: значение, которое есть у каждого, кто прошёл шаг. Да или нет без него не отличить от «шага не было». */
  const agreed = (yes: Ref, done: Ref): Pick<Refusal, 'known' | 'ok'> => ({
    known: [[yes, false], [done, '1']],
    ok: { match: 'any', items: [{ id: 'yes', field: yes, op: 'eq', value: true }, { id: 'none', field: done, op: 'empty' }] },
  });
  for (const s of steps) {
    if ((s.kind === 'approval' || (s.kind === 'paper' && s.consent)) && s.branches?.[1]) {
      const field = `step.${s.id}.decision`;
      const about: Pick<Refusal, 'known' | 'ok'> = s.kind === 'approval' ? { known: [[field, 'reject']], ok: { id: s.id, field, op: 'ne', value: 'reject' } } : agreed(`step.${s.id}.agreed`, `step.${s.id}.number`);
      // Заявка снова пришла на этот шаг: решение будет новым.
      if (explore(def, { branch: s.branches[1], of: s }, { known: new Map(about.known), stop: (x) => x.id === s.id }).done) out.push({ stepId: s.id, kind: s.kind === 'approval' ? 'decision' : 'consent', ...about });
    }
    if (s.kind !== 'task' || s.who?.kind !== 'external') continue;
    for (const f of s.form.filter((x: FieldDef) => x.type === 'bool')) {
      const field = `data.${f.id}`;
      const run = (value: boolean) => explore(def, { after: s.id }, { known: new Map([[field, value]]), stop: (x) => x.id === s.id });
      const works = (reached: Set<string>) => steps.some((x) => reached.has(x.id) && WORKS.includes(x.kind));
      const [yes, no] = [run(true), run(false)];
      // «Нужна доставка?» отказом не считается: после «Нет» работа идёт дальше.
      if (no.done && !works(no.reached) && works(yes.reached)) out.push({ stepId: s.id, kind: 'answer', ...agreed(field, `step.${s.id}.@at`) });
    }
  }
  return out;
}
/** Не пропускает ли условие такие заявки и без подсказки. */
export const minds = (filter: Filter, r: Pick<Refusal, 'known'>): boolean => foresee(filter, new Map(r.known)) === false;
/** То же условие вместе с готовым. */
export const minding = (filter: Filter, r: Pick<Refusal, 'ok'>): Filter =>
  filter.match === 'all' ? { ...filter, items: [...filter.items, r.ok] } : { match: 'all', items: [...(filter.items.length > 1 ? [filter] : filter.items), r.ok] };
