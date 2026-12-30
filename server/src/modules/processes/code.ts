// Код в процессах: проверка перед публикацией, журнал изменений и кнопка «Попробовать».
import { z } from 'zod';
import { codeProblem } from '@crm/shared/calculator';
import { codeMark, codeSteps, lineDiff } from '@crm/shared/code';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { ProcessDef, Step } from '@crm/shared/process';
import { withBranches } from '@crm/shared/tree';
import type { Issue } from '@crm/shared/validate';
import { read } from '../../core/read.ts';
import type { SessionUser } from '../../core/access.ts';
import { AppError, bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { fresh, runCode, syntaxError, type CodeResult } from '../engine/code/sandbox.ts';
import { readCodeStep } from './schema.ts';

/** Работающий процесс считает по той версии калькулятора, которая была при публикации. */
export async function pinCalculators(db: Db, def: ProcessDef): Promise<ProcessDef> {
  const list = new Map((await db<{ id: string; version: number }[]>`select id, version from calculators where archived_at is null`).map((c) => [c.id, c.version]));
  const pin = (steps: Step[]): Step[] => steps.map((s) => {
    if (s.kind === 'calculator' && s.calculatorId && !s.version && list.has(s.calculatorId)) return { ...s, version: list.get(s.calculatorId) };
    return withBranches(s, (b) => ({ ...b, steps: pin(b.steps) }));
  });
  return { ...def, steps: pin(def.steps) };
}

/** Ошибки записи в новом и изменённом коде. Сам код при этом не выполняется. */
export async function codeIssues(def: ProcessDef, live: ProcessDef | null): Promise<Issue[]> {
  const same = new Set(codeSteps(live).map((s) => s.code));
  const out: Issue[] = [];
  for (const s of codeSteps(def)) {
    if (same.has(s.code) || codeProblem(s.code, [])) continue;
    const text = await syntaxError(s.code);
    if (text) out.push({ stepId: s.id, text });
  }
  return out;
}

export interface CodeChange {
  step: string;
  stepId: string;
  diff: string;
  /** Поменялись входы или выходы. */
  wiring?: true;
}
export function codeChanges(before: ProcessDef | null, after: ProcessDef): CodeChange[] {
  const [was, now] = [new Map(codeSteps(before).map((s) => [s.id, s])), new Map(codeSteps(after).map((s) => [s.id, s]))];
  return [...new Set([...was.keys(), ...now.keys()])].flatMap((id): CodeChange[] => {
    const [a, b] = [was.get(id), now.get(id)];
    if (a && b && codeMark(a) === codeMark(b)) return [];
    const wiring = !!a && !!b && codeMark({ ...a, code: '' }) !== codeMark({ ...b, code: '' });
    return [{ step: (b ?? a)!.title || tr('Код'), stepId: id, diff: lineDiff(a?.code ?? '', b?.code ?? ''), ...(wiring ? { wiring } : {}) }];
  });
}

// ——— Попробовать ———

const body = z.object({ step: z.unknown(), input: z.record(z.string().max(60), z.json()) });
const busy = new Map<string, number>();
/** Один сотрудник не займёт песочницу целиком: одновременно не больше двух проб. */
export async function alone<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const n = busy.get(userId) ?? 0;
  if (n >= 2) throw new AppError(429, 'wait', 'Прошлый запуск ещё не закончился. Подождите секунду');
  busy.set(userId, n + 1);
  try {
    return await work();
  } finally {
    if (busy.get(userId) === 1) busy.delete(userId);
    else busy.set(userId, busy.get(userId)! - 1);
  }
}
/** Выполняет код на вымышленных значениях, без заявки. Результат возвращается как есть, в поля его переводит интерфейс. */
export async function tryCode(u: SessionUser, raw: unknown): Promise<CodeResult & { at: string }> {
  const b = read(body, raw);
  const step = readCodeStep(b.step);
  const wrong = codeProblem(step.code, step.inputs.map((x) => x.name));
  if (wrong) throw bad(wrong);
  const at = fresh();
  const input = Object.fromEntries(step.inputs.map((x): [string, Json] => [x.name, Object.hasOwn(b.input, x.name) ? b.input[x.name] : null]));
  return { ...(await alone(u.id, () => runCode(step.code, input, at, `user:${u.id}`))), at: new Date(at.now).toISOString() };
}
