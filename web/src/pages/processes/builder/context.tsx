import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { ProcessItem } from '@crm/shared/builder';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { allSteps, trail } from '@crm/shared/tree';
import type { Issue } from '@crm/shared/validate';
import type { ValueInfo } from '@crm/shared/values';
import { useGet } from '../../../app/api';
import { makeStep, matchInputs } from '../model/edit';
import { makeCtx, useLookups, type Ctx } from '../model/context';
import { useStore } from '../store';

interface Value {
  ctx: Ctx;
  issues: Issue[];
  /** Можно ли сейчас менять схему. */
  editable: boolean;
  /** Мои и чужие опубликованные блоки, которые мне можно вставить. */
  blocks: ProcessItem[];
  makeBlock: (block: ProcessItem) => Step;
  /** Значение появится только после выбранного шага. */
  later: (v: ValueInfo) => boolean;
  /** Значения, которые можно взять в выбранном шаге: поля строки видны только внутри её прохода, а его итоги только снаружи. */
  usable: ValueInfo[];
}
const Context = createContext<Value | null>(null);
export const useCtx = () => useContext(Context)!;

const EMPTY: ProcessDef = emptyDef();

export function BuilderContext({ children }: { children: ReactNode }) {
  const item = useStore((s) => s.item)!;
  const draft = useStore((s) => s.doc?.def ?? EMPTY);
  const viewing = useStore((s) => s.viewing);
  const live = useStore((s) => s.mode === 'live' && !!s.item?.published && s.item.grant.edit && (s.item.changed || s.doc !== s.stored));
  // Заявки идут по работающей версии, поэтому «Контроль» рисует её, а не черновик.
  const working = useGet<{ def: ProcessDef }>(live ? `/processes/${item.id}/versions/${item.published}` : null).data?.def;
  const def = viewing?.def ?? (live ? working : undefined) ?? draft;
  const refused = useStore((s) => s.refused);
  const selected = useStore((s) => s.selected);
  const lookups = useLookups(item.id, def, item.published === null);
  const ctx = useMemo(() => makeCtx(lookups, def), [lookups, def]);
  const owns = item.grant.edit && !item.archived;
  const editable = owns && !viewing;
  const issues = useMemo(() => {
    if (!owns) return [];
    const own = checkDef(draft, lookups.world).issues;
    // Сервер знает то, чего не видит браузер, например право на системное действие.
    const extra = refused?.def === draft ? refused.issues.filter((i) => !own.some((x) => x.stepId === i.stepId && x.text === i.text)) : [];
    return [...own, ...extra];
  }, [draft, lookups, owns, refused]);
  const value = useMemo((): Value => {
    const order = allSteps(def.steps).map((s) => s.id);
    const at = selected ? order.indexOf(selected) : -1;
    const loops = new Set((selected ? trail(def.steps, selected) : null)?.flatMap((p) => (p.owner?.kind === 'each' ? [p.owner.id] : [])));
    const blocks = lookups.items.filter((p) => p.isBlock && p.published && p.id !== item.id && (p.grant.start || p.grant.edit));
    const usable = ctx.values.filter((v) => (v.inside ? loops.has(v.inside) : !v.stepId || !loops.has(v.stepId)));
    return {
      ctx, issues, editable, blocks, usable,
      makeBlock: (block) => {
        const form = lookups.d.process(block.id)?.form ?? [];
        return { ...makeStep('subprocess'), processId: block.id, inputs: matchInputs(form, usable) } as Step;
      },
      later: (v) => v.stepId !== null && (selected === 'start' || (at >= 0 && order.indexOf(v.stepId) >= at)),
    };
  }, [ctx, issues, editable, lookups, def, selected, item.id]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
