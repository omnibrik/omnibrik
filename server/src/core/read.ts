import { FutureDoc } from '@crm/shared/upgrade/formats';
import { z, ZodError } from 'zod';
import { type Lang, LANGS, listOr, mark, tr, trIn } from '@crm/shared/i18n';
import { AppError } from './errors.ts';

// ——— Что не так с тем, что ввели ———
// Слова для всех проверок лежат здесь, а не в zod: так их знает любой язык системы, и говорят они о значении, а не о типах.

const KINDS: Record<string, string> = { string: mark('текст'), number: mark('число'), int: mark('целое число'), boolean: mark('true или false'), array: mark('список'), object: mark('объект'), record: mark('объект'), date: mark('дата') };
const FORMATS: Record<string, string> = {
  email: mark('Проверьте адрес почты'), url: mark('Нужен адрес целиком, например https://example.com'), guid: mark('Нужен id, например 0199f1c0-0000-7000-8000-000000000000'), uuid: mark('Нужен id, например 0199f1c0-0000-7000-8000-000000000000'),
  date: mark('Нужна дата вида 2026-12-31'), time: mark('Нужно время вида 09:00'), datetime: mark('Нужны дата и время вида 2026-12-31T09:00:00Z'), base64: mark('Нужны данные в base64'), json_string: mark('Нужен текст JSON'),
};
const said = (x: unknown): string => (typeof x === 'string' ? x : String(x));
function size(i: { code: string; origin?: string; minimum?: unknown; maximum?: unknown; inclusive?: boolean; exact?: boolean }): string {
  const least = i.code === 'too_small';
  const n = Number(least ? i.minimum : i.maximum);
  if (i.origin === 'string') {
    if (least && n === 1) return tr('Заполните это поле');
    if (i.exact) return tr('Нужно ровно {n} {n|знак|знака|знаков}', { n });
    return least ? tr('Не короче {n} {n|знака|знаков|знаков}', { n }) : tr('Не длиннее {n} {n|знака|знаков|знаков}', { n });
  }
  if (i.origin === 'array' || i.origin === 'set' || i.origin === 'map' || i.origin === 'object') {
    if (least && n === 1) return tr('Нужно хотя бы одно значение');
    if (i.exact) return tr('Нужно ровно {n} {n|значение|значения|значений}', { n });
    return least ? tr('Нужно не меньше {n} {n|значения|значений|значений}', { n }) : tr('Можно не больше {n} {n|значения|значений|значений}', { n });
  }
  if (i.origin === 'date') return least ? tr('Дата слишком ранняя') : tr('Дата слишком поздняя');
  if (i.inclusive === false) return least ? tr('Нужно больше {n}', { n }) : tr('Нужно меньше {n}', { n });
  return least ? tr('Не меньше {n}', { n }) : tr('Не больше {n}', { n });
}
const explain = (empty: string): z.core.$ZodErrorMap => (i) => {
  if ((i.code === 'invalid_type' || i.code === 'invalid_union' || i.code === 'invalid_value') && i.input === undefined) return tr(empty);
  switch (i.code) {
    case 'invalid_type': return KINDS[i.expected] ? tr('Здесь нужно другое значение: {what}', { what: tr(KINDS[i.expected]) }) : tr('Значение не подходит');
    case 'invalid_value': return i.values.length === 1 ? tr('Здесь подходит только {value}', { value: said(i.values[0]) }) : tr('Подходит одно из значений: {list}', { list: i.values.length > 40 ? `${i.values.slice(0, 40).map(said).join(', ')}…` : listOr(i.values.map(said)) });
    case 'too_small': case 'too_big': return size(i);
    case 'invalid_format': {
      const f = i as { format: string; prefix?: string; suffix?: string; includes?: string };
      if (f.prefix) return tr('Должно начинаться с {text}', { text: f.prefix });
      if (f.suffix) return tr('Должно заканчиваться на {text}', { text: f.suffix });
      if (f.includes) return tr('Внутри должно быть {text}', { text: f.includes });
      return tr(FORMATS[f.format] ?? 'Проверьте, как это записано');
    }
    case 'not_multiple_of': return tr('Число должно делиться на {n}', { n: Number(i.divisor) });
    case 'unrecognized_keys': return tr('Лишнее: {list}', { list: i.keys.join(', ') });
    // Вид, которого нет: называем те, что есть.
    case 'invalid_union': return Array.isArray(i.options) && i.options.length ? tr('Подходит одно из значений: {list}', { list: listOr(i.options.map(said)) }) : tr('Значение не подходит');
    case 'invalid_key': return i.issues[0]?.message ? tr('Ключ не подходит: {why}', { why: tr(i.issues[0].message) }) : tr('Значение не подходит');
    default: return tr('Значение не подходит');
  }
};
const missing = explain(mark('Нужно передать'));
/** Для операций и настройки: там незаполненное значит, что его не передали. Выбор из известных значений сразу их называет. */
export const inputError: z.core.$ZodErrorMap = (i) => (i.code === 'invalid_value' && i.input === undefined && i.values.length > 1 && i.values.length <= 40 ? tr('Нужно передать одно из: {list}', { list: i.values.map(said).join(', ') }) : missing(i));
z.config({ localeError: explain(mark('Заполните это поле')) });

/** Ответ собирают уже после разбора, и язык к тому времени может быть другим. */
const vague = (message: string) => (Object.keys(LANGS) as Lang[]).some((l) => message === trIn(l, 'Значение не подходит'));
/** Подходит одно из нескольких простых значений: слово, дата, число. Называем все, а не первое: «now», «draft» или время. undefined: виды сложнее, их разбирает precise. */
function everyWay(errors: z.core.$ZodIssue[][]): string | undefined {
  const ways = errors.map((list) => (list.length === 1 && !list[0].path.length ? precise(list)[0] : undefined));
  if (ways.length < 2 || ways.some((x) => !x || x.path.length)) return undefined;
  const list = (ways as z.core.$ZodIssue[]).filter((x) => !vague(x.message));
  const words = list.flatMap((x) => (x.code === 'invalid_value' ? x.values.map(said).filter(Boolean) : []));
  const rest = list.filter((x) => x.code !== 'invalid_value');
  // Тип подошёл, а само значение нет: об остальных типах говорить незачем.
  const near = rest.filter((x) => x.code !== 'invalid_type' || !KINDS[x.expected]);
  const kinds = rest.flatMap((x) => (x.code === 'invalid_type' && KINDS[x.expected] ? [tr(KINDS[x.expected])] : []));
  const others = near.length || words.length ? near.map((x) => x.message) : kinds.length ? [tr('Здесь нужно другое значение: {what}', { what: listOr([...new Set(kinds)]) })] : [];
  const all = [...new Set([...(words.length > 1 ? [tr('Подходит одно из значений: {list}', { list: listOr([...new Set(words)]) })] : words.length ? [tr('Здесь подходит только {value}', { value: words[0] })] : []), ...others])];
  return all.length ? all.reduce((one, two) => tr('{one}. Или так: {two}', { one, two })) : undefined;
}
/** «Значение не подходит» о значении из нескольких видов ничего не говорит. Берём тот вид, на который оно похоже больше всего, и его ошибки. */
export function precise(issues: z.core.$ZodIssue[], path: PropertyKey[] = []): z.core.$ZodIssue[] {
  return issues.flatMap((i): z.core.$ZodIssue[] => {
    const at = [...path, ...i.path];
    if (i.code !== 'invalid_union' || !i.errors.length || !vague(i.message)) return [{ ...i, path: at }];
    const ways = everyWay(i.errors);
    if (ways) return [{ ...i, message: ways, path: at }];
    const wrongKind = (list: z.core.$ZodIssue[]) => list.some((x) => x.path.at(-1) === 'kind' && x.code === 'invalid_value');
    const [best] = [...i.errors].sort((a, b) => Number(wrongKind(a)) - Number(wrongKind(b)) || a.length - b.length);
    return precise(best, at);
  });
}

const MAX_NESTED = 200;
/** Проверки ниже обходят тело рекурсивно: на тысячах вложенных скобок у них кончается стек. */
export function tooNested(body: unknown): boolean {
  let level = [body];
  for (let depth = 0; level.length; depth++) {
    if (depth > MAX_NESTED) return true;
    const next: unknown[] = [];
    for (const x of level) if (typeof x === 'object' && x !== null && !ArrayBuffer.isView(x)) for (const v of Object.values(x)) if (typeof v === 'object') next.push(v);
    level = next;
  }
  return false;
}

/** Разбирает тело или параметры запроса. Ошибки уходят в ответ по полям. */
export const read = <T extends z.ZodType>(schema: T, value: unknown): z.infer<T> => schema.parse(value ?? {});

/** Число или дата, которых база не вместит. Обычно их ловит проверка полей, а это последняя защита: человек узнаёт, что исправить, а не «сломалось». */
export function tooFar(e: unknown): AppError | null {
  // «Invalid time value»: до базы такая дата не дошла, следующий день после 31.12.9999 не сосчитать.
  const far = e instanceof RangeError ? e.message === 'Invalid time value' : ['22003', '22007', '22008', '22009', '22021', '22P05'].includes((e as { code?: string } | null)?.code ?? '');
  return far ? new AppError(400, 'bad', 'Число слишком большое или такой даты нет. Проверьте значения') : null;
}

/** Ошибка для ответа. null: сломалось что-то неожиданное, подробности только в журнале сервера. */
export function describe(e: unknown): AppError | null {
  if (e instanceof AppError) return e;
  if (e instanceof FutureDoc) return new AppError(409, 'future', e.message);
  if (e instanceof ZodError) {
    // Ошибка остаётся у того поля, которое есть на экране, а что не так внутри него, говорит текст.
    const fields = Object.fromEntries(e.issues.map((i) => {
      const [x] = precise([i]);
      const inside = x.path.slice(i.path.length).join('.');
      return [i.path.join('.') || '_', inside ? `${inside}: ${tr(x.message)}` : x.message];
    }));
    return new AppError(400, 'bad', 'Проверьте заполнение', fields);
  }
  const { code, statusCode } = e as { code?: string; statusCode?: number };
  if (code === '23505') return new AppError(409, 'duplicate', 'Такое название или значение уже есть');
  if (code === '23503') return new AppError(409, 'used', 'Это используется в другом месте');
  if (code === '40001' || code === '40P01') return new AppError(409, 'clash', 'Это же сейчас меняет кто-то ещё. Повторите');
  // Последняя защита самой базы: два запроса одновременно заняли одно место.
  if (code === '23P01') return new AppError(400, 'taken', 'Это время только что заняли. Выберите другое');
  if (code === '22P02') return new AppError(404, 'missing', 'Не найдено');
  const far = tooFar(e);
  if (far) return far;
  if (code === 'FST_REQ_FILE_TOO_LARGE') return new AppError(413, 'large', 'Файл слишком большой');
  if (statusCode && statusCode >= 400 && statusCode < 500) return new AppError(statusCode, 'bad', 'Неверный запрос');
  return null;
}
