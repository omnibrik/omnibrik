// Код в пробном запуске выполняет сервер, в той же песочнице, что и в настоящей заявке.
import { hasCode } from '@crm/shared/calculator';
import { ExprError } from '@crm/shared/expr';
import type { Json, RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { CodeStep, Step } from '@crm/shared/process';
import { api } from '../../../../app/api';
import type { Answer } from '../../../calculators/calc';
import { calculatorData, calculatorOf, codeInput, type Choice, type RunWorld } from '../../model/run';

export interface CodeReply {
  value: Json;
  error: string | null;
  line: number | null;
  log: string[];
  ms: number;
}
export const tryStep = (step: CodeStep, input: Record<string, Json>) => api.post<CodeReply>('/processes/code-test', { step, input });

/** Нужен ли этому шагу ответ сервера. */
export const isRemote = (w: RunWorld, step: Step | null): boolean => {
  if (step?.kind === 'code') return true;
  const def = step?.kind === 'calculator' ? calculatorOf(w, step) : null;
  return !!def && hasCode(def);
};
export async function runRemote(w: RunWorld, step: Step, values: RowData, may: boolean): Promise<Choice> {
  if (step.kind === 'calculator') {
    const def = calculatorOf(w, step)!;
    const data = calculatorData(w, values, step, def);
    return { calc: await api.post<Answer>(`/calculators/${step.calculatorId}/run`, { data, ...(step.version ? { version: step.version } : {}) }) };
  }
  if (step.kind !== 'code') return {};
  if (!may) return { code: { skipped: tr('Код пропущен: чтобы выполнять его в пробном запуске, нужно право «Добавлять код в процессы»') } };
  if (!step.code.trim()) return { code: { skipped: tr('Код ещё не написан') } };
  try {
    return { code: await tryStep(step, codeInput(w, values, step)) };
  } catch (e) {
    if (e instanceof ExprError) return { code: { value: null, error: e.message, log: [] } };
    throw e;
  }
}
