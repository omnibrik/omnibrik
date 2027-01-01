// Процессы записи, когда в одной системе два бизнеса: салон и клиника, частный специалист и студия. Каждый шаблон называет свою долю (Builtin.visits), здесь из них собирается один процесс на всех.
import type { FieldDef } from '@crm/shared/fields';
import type { Obj } from '@crm/shared/config/doc';
import { trDeep } from '@crm/shared/translate';
import { tuned } from './recipes/book.ts';
import { besideVisits, visitRecipes, type VisitPart } from './recipes/visits.ts';
import { BUILTIN } from './templates/index.ts';
import { plain } from './templates/kit.ts';

/** Процессы записи на этот набор бизнесов. */
export interface Blend {
  parts: VisitPart[];
  /** Процесс по ключу, как в документе шаблона. */
  flow: (key: string) => Obj;
}
/** undefined: на этот набор один процесс не собрать. */
export function blend(parts: VisitPart[]): Blend | undefined {
  // Порядок всегда один: что ставили раньше, на процесс не влияет.
  const list = shares(() => true).filter((p) => parts.includes(p));
  const options = besideVisits(list);
  if (!options) return undefined;
  const bases: Record<string, FieldDef[]> = {};
  for (const p of list) for (const [key, fields] of Object.entries(p.bases)) bases[key] = [...new Map([...(bases[key] ?? []), ...fields].map((f) => [f.id, f])).values()];
  const flows = visitRecipes(options);
  return { parts: list, flow: (key) => trDeep((plain({ processes: tuned(flows, bases, key) }).processes as Record<string, Obj>)[key]) };
}
const shares = (here: (p: VisitPart) => boolean): VisitPart[] => BUILTIN.flatMap((b) => (b.visits && here(b.visits) ? [b.visits] : []));
/** Все наборы, от одного бизнеса до самых больших. here: стоит ли такой в системе. */
export function* blends(here: (p: VisitPart) => boolean): Generator<Blend> {
  let sets: VisitPart[][] = [[]];
  for (const p of shares(here)) sets = [...sets, ...sets.map((x) => [...x, p])];
  for (const set of sets.filter((x) => x.length).sort((a, b) => a.length - b.length)) { const b = blend(set); if (b) yield b; }
}
