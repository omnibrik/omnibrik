// Системные действия, которые модули отдают конструктору процессов.
// Например, модуль access регистрирует «Закрыть вход сотруднику», finance: «Собрать зарплатную ведомость».
import type { Json } from '@crm/shared/fields';
import type { ActionInfo, ActionStep, Operand } from '@crm/shared/process';
import type { Cap } from '@crm/shared/rights';
import type { Db } from '../db.ts';
import type { Run, Token } from '../modules/engine/run.ts';
import type { Values } from '../modules/engine/values.ts';
import { live, locale } from '@crm/shared/i18n';

export interface ActionContext {
  requestId: string;
  processId: string;
  stepId: string;
  /** Кто запустил заявку. */
  starterId: string | null;
  teamId: string | null;
  /** Как автор заполнил входы и что лежит за ссылками. Нужно действию, которое не всякое значение вправе отдать дальше: например, личное поле в чат. */
  given?: Record<string, Operand>;
  values?: Values;
}
export interface Action extends ActionInfo {
  /** Это право должно быть у того, кто публикует процесс с таким шагом: процесс не расширяет права автора. */
  cap: Cap;
  /** Чего сейчас не хватает, чтобы действие сработало: см. wants. */
  lack?: () => string | undefined;
  /**
   * Работает в транзакции движка. Значения уже приведены к типам входов.
   * Возвращает результаты для ссылок step.<id>.<имя>. AppError останавливает заявку с понятной причиной.
   */
  run: (tx: Db, inputs: Record<string, Json | undefined>, ctx: ActionContext) => Promise<Record<string, Json>>;
  /** Долгое действие: вместо run ставит работу в свою очередь (token.wait и run.timer), а результат запишет потом. Так сделаны шаги модулей. */
  later?: (run: Run, token: Token, step: ActionStep, inputs: Record<string, Json | undefined>) => Promise<void>;
}

const actions = new Map<string, Action>();
/** Название, описание и поля действия пишут по-русски: читая, каждый получает их на своём языке. */
export const registerAction = (a: Action): void => void actions.set(a.id, live(a));
export const removeAction = (id: string): void => void actions.delete(id);
/** Вместе с тем, чего ему сейчас не хватает: это меняется, пока система работает. */
export function getAction(id: string): Action | undefined {
  const a = actions.get(id);
  const wants = a?.lack?.();
  return a && wants ? Object.defineProperties({} as Action, { ...Object.getOwnPropertyDescriptors(a), wants: { value: wants, enumerable: true } }) : a;
}
export const listActions = (): ActionInfo[] =>
  [...actions.keys()].map((id) => getAction(id)!).map(({ id, name, about, inputs, template, outputs, off, wants, noPersonal }) => ({ id, name, about, inputs, ...(template ? { template } : {}), outputs, ...(off ? { off } : {}), ...(wants ? { wants } : {}), ...(noPersonal ? { noPersonal } : {}) })).sort((a, b) => a.name.localeCompare(b.name, locale()));
