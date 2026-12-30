// Формулы баз: человек пишет названия полей, в базе хранятся id.
import { tr } from './i18n.ts';
import { calc, exprCalls, exprError, ExprError, exprRefs, type ExprEnv } from './expr.ts';
import { toHuman, type FieldDef, type Json, type RowData } from './fields.ts';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const swap = (text: string, fn: (ref: string) => string) => text.replace(/\{([^{}]+)\}/g, (_, ref: string) => `{${fn(ref.trim())}}`);

/** «{Сумма} * 2%» → «{ord_amount} * 2%». Незнакомые названия остаются как есть, их найдёт formulaProblem. */
export const formulaToIds = (text: string, fields: FieldDef[]) => swap(text, (n) => fields.find((f) => same(f.name, n))?.id ?? n);
export const formulaToNames = (text: string, fields: FieldDef[]) => swap(text, (id) => fields.find((f) => f.id === id)?.name ?? id);

/** Все поля, от которых зависит формула, включая поля внутри других формул. */
export function formulaDeps(expr: string, fields: FieldDef[], seen = new Set<string>()): Set<string> {
  for (const id of exprRefs(expr)) {
    if (seen.has(id)) continue;
    seen.add(id);
    const f = fields.find((x) => x.id === id);
    if (f?.type === 'formula') formulaDeps(f.expr ?? '', fields, seen);
  }
  return seen;
}

/** Берёт ли формула курс сама. Только у такой есть смысл спрашивать, следить ли за ним. */
export const usesRate = (expr: string): boolean => exprCalls(expr, ['курс', 'конвертация']); // без перевода: слова формул
/** Эти поля и формулы, которые берут их значения. */
export const withUsers = (fields: FieldDef[], ids: Iterable<string>): Set<string> => {
  const own = new Set(ids);
  return new Set([...own, ...fields.filter((f) => f.type === 'formula' && [...formulaDeps(f.expr ?? '', fields)].some((id) => own.has(id))).map((f) => f.id)]);
};
/** Формулы, которые за сутки устаревают сами: с «сегодня» и с курсом, за которым просили следить. Вместе с теми, что берут их значения. */
export const movingFormulas = (fields: FieldDef[]): Set<string> =>
  withUsers(fields, fields.filter((f) => f.type === 'formula' && (exprCalls(f.expr ?? '', ['сегодня']) || (f.daily && usesRate(f.expr ?? '')))).map((f) => f.id)); // без перевода: слово формул

/** null, если формулу (с id полей) можно сохранить; иначе понятная ошибка. selfId: поле, которому она принадлежит. */
export function formulaProblem(expr: string, fields: FieldDef[], selfId?: string): string | null {
  if (!expr.trim()) return tr('Напишите формулу');
  const wrong = exprError(expr);
  if (wrong) return wrong;
  const unknown = exprRefs(expr).find((id) => !fields.some((f) => f.id === id));
  if (unknown) return tr('Нет поля «{unknown}»', { unknown });
  if (selfId && formulaDeps(expr, fields).has(selfId)) return tr('Формула ссылается сама на себя');
  return null;
}

/** Результат на примере строки: чтобы показать его рядом с формулой. */
export function formulaSample(expr: string, fields: FieldDef[], data: RowData, env?: ExprEnv): { value: Json } | { error: string } {
  try {
    return { value: calc(expr, (id) => toHuman(fields.find((f) => f.id === id), data[id], data), undefined, env) };
  } catch (e) {
    if (e instanceof ExprError) return { error: e.message };
    throw e;
  }
}
