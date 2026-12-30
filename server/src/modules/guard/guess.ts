// Скрытое сравнивают только целиком, но у телефона неизвестны несколько цифр: тысячи сравнений подобрали бы и их.
import { createHash } from 'node:crypto';
import { tr } from '@crm/shared/i18n';
import { tooOftenHere } from '../../core/bus.ts';
import { AppError, bad } from '../../core/errors.ts';

const AT_ONCE = 50;
const PER_HOUR = 200;
const HOUR = 3_600_000;
/** Что человек уже искал за последний час: тот же список, открытый ещё раз, это не новая попытка. */
const asked = new Map<string, number>();

/** Засчитывает сравнения со скрытыми полями. values: «поле и значение целиком». */
export function countGuesses(userId: string, values: string[]): void {
  const now = Date.now();
  if (asked.size > 50_000) for (const [k, until] of asked) if (until < now) asked.delete(k);
  const fresh = [...new Set(values.map((v) => `${userId} ${v}`))].filter((k) => (asked.get(k) ?? 0) < now);
  if (fresh.length > AT_ONCE) throw bad(tr('Скрытых значений в одном условии не больше {n}', { n: AT_ONCE }));
  for (const k of fresh) {
    if (tooOftenHere(`guess:${userId}`, PER_HOUR, HOUR / 1000)) throw new AppError(429, 'limit', tr('Вы слишком часто ищете по скрытому полю. Попробуйте через час'));
    asked.set(k, now + HOUR);
  }
}
/**
 * То же для загруженного файла: сколько значений ни сверяй, ответ говорит только, сколько из них нашлось. Поэтому большой файл стоит столько же,
 * сколько полное условие в поиске, а маленький столько, сколько в нём значений. Тот же столбец, проверенный снова, это не новая попытка.
 */
export function countFile(userId: string, fieldId: string, values: string[]): void {
  const now = Date.now();
  const k = `${userId} ${fieldId} ${createHash('sha256').update(JSON.stringify([...values].sort())).digest('hex')}`;
  if ((asked.get(k) ?? 0) > now) return;
  for (let i = 0; i < Math.min(values.length, AT_ONCE); i++) if (tooOftenHere(`guess:${userId}`, PER_HOUR, HOUR / 1000)) throw new AppError(429, 'limit', tr('Вы слишком часто сверяете файлы со скрытым полем. Попробуйте через час'));
  asked.set(k, now + HOUR);
}
/** Сколько строк файла может пройти мимо, если по скрытому полю обновляют: дальше это уже подбор. */
export const MISSES = AT_ONCE;
