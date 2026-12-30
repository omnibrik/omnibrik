// Ответы компании на вопросы из shared/src/choices.ts. Читаются из базы каждый раз: на нескольких серверах ответ один и тот же, а внутри
// транзакции он не меняется на полпути.
import { choicesOf, mayChoose, type ChoiceId, type Choices } from '@crm/shared/choices';
import { tr } from '@crm/shared/i18n';
import type { Access } from '@crm/shared/rights';
import type { Db } from '../db.ts';
import { forbidden, type AppError } from './errors.ts';

export async function loadChoices(db: Db): Promise<Choices> {
  const [s] = await db<{ value: Record<string, unknown> }[]>`select value from settings where key = 'choices'`;
  return choicesOf(s?.value);
}
export const choiceOf = async <K extends ChoiceId>(db: Db, id: K): Promise<Choices[K]> => (await loadChoices(db))[id];

/** Где меняют правило: вторая фраза отказа для того, кто может его поменять. Остальным она ни к чему. */
export const ruleHint = (a: Access, id: ChoiceId): string => (mayChoose(a, id) ? `. ${tr('Это правило меняют в «Настройках», «Правила»')}` : '');
/** Отказ по правилу компании. */
export const ruleSays = (a: Access, id: ChoiceId, text: string): AppError => forbidden(mayChoose(a, id) ? tr(text) + ruleHint(a, id) : text);

type Change = (tx: Db, now: unknown, before: unknown, userId: string) => Promise<void>;
const watchers = new Map<ChoiceId, Change>();
/** Что сделать в той же транзакции, когда ответ поменяли. Нужно, если важно не только «сейчас», но и «с какого времени». */
export const onChoice = <K extends ChoiceId>(id: K, change: (tx: Db, now: Choices[K], before: Choices[K], userId: string) => Promise<void>): void => void watchers.set(id, change as Change);
export const choiceChanged = async (tx: Db, id: ChoiceId, now: unknown, before: unknown, userId: string): Promise<void> => watchers.get(id)?.(tx, now, before, userId);
