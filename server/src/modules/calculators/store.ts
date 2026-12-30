// Чтение калькуляторов и расчёт на сервере. Им пользуются маршруты, движок процессов и проверка перед публикацией.
import { calculate, type CalcResult, type CalculatorDef } from '@crm/shared/calculator';
import type { RowData } from '@crm/shared/fields';
import { exprEnv } from '../../core/rates.ts';
import type { Db } from '../../db.ts';
import { runCode } from '../engine/code/sandbox.ts';

// Версия не меняется никогда, поэтому её можно держать в памяти.
const cache = new Map<string, CalculatorDef>();
export async function calculatorDef(db: Db, id: string, version: number): Promise<CalculatorDef | null> {
  const key = `${id}:${version}`;
  let def = cache.get(key);
  if (!def) {
    [{ def } = { def: undefined }] = await db<{ def: CalculatorDef }[]>`select def from calculator_versions where calculator_id = ${id} and version = ${version}`;
    if (!def) return null;
    if (cache.size >= 200) cache.delete(cache.keys().next().value!);
    cache.set(key, def);
  }
  return def;
}

/** Описание без текстов кода: их видит только тот, кто собирает калькуляторы. */
export const withoutCode = (def: CalculatorDef): CalculatorDef => ({ ...def, lines: def.lines.map((l) => (l.code ? { ...l, code: { inputs: l.code.inputs, text: '' } } : l)) });

export interface Calculated extends CalcResult {
  log: string[];
  ms: number;
}
/** Полный расчёт: формулы здесь же, код в песочнице. Вызывать вне транзакции, если в калькуляторе есть код. */
export async function calculateAll(def: CalculatorDef, data: RowData, at: { now: number; seed: number }, owner?: string): Promise<Calculated> {
  const steps = calculate(def, data, exprEnv, new Date(at.now));
  const log: string[] = [];
  let ms = 0;
  let step = steps.next();
  while (!step.done) {
    const r = await runCode(step.value.code, step.value.input, at, owner);
    log.push(...r.log);
    ms += r.ms;
    step = steps.next(r.error === null ? { value: r.value } : { error: r.error });
  }
  return { ...step.value, log, ms };
}
