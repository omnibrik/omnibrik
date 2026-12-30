// Шаг «Код»: что считается изменением кода и чем отличаются два текста.
import type { CodeStep, ProcessDef } from './process.ts';
import { allSteps } from './tree.ts';

/** Всё, от чего зависит работа кода. Подпись шага и названия полей сюда не входят: их меняют и без права на код. */
export const codeMark = (s: CodeStep): string => JSON.stringify([s.code, s.inputs.map((x) => [x.name, x.value]), s.outputs.map((x) => [x.key, x.field.id, x.field.type])]);
export const codeSteps = (def: ProcessDef | null | undefined): CodeStep[] => (def ? allSteps(def.steps).filter((s) => s.kind === 'code') : []);

/** Построчная разница: строки с «-» исчезли, с «+» появились. Одинаковые куски свёрнуты. */
export function lineDiff(before: string, after: string): string {
  const [a, b] = [before ? before.split('\n') : [], after ? after.split('\n') : []];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const out: string[] = [];
  const near = 2;
  if (start) out.push(...(start > near ? ['…'] : []), ...a.slice(Math.max(0, start - near), start).map((l) => `  ${l}`));
  if (x.length * y.length > 1_000_000) out.push(...x.map((l) => `- ${l}`), ...y.map((l) => `+ ${l}`));
  else {
    // common[i][j]: длина самой длинной общей части хвостов x[i…] и y[j…].
    const common = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) common[i][j] = x[i] === y[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    let [i, j] = [0, 0];
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) out.push(`  ${x[i++]}`), j++;
      else if (j >= y.length || (i < x.length && common[i + 1][j] >= common[i][j + 1])) out.push(`- ${x[i++]}`);
      else out.push(`+ ${y[j++]}`);
    }
  }
  if (end) out.push(...a.slice(a.length - end, a.length - end + near).map((l) => `  ${l}`), ...(end > near ? ['…'] : []));
  return out.join('\n');
}
