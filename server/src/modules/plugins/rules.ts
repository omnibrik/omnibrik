// Правила для модулей: чьи можно ставить, когда обновлять, что им видно и сколько можно. Общие для компании и свои у отдельного модуля.
import { z } from 'zod';
import { later, mark, tr } from '@crm/shared/i18n';
import { LIMIT_KEYS, PLUGIN_LIMITS, SEES_COVERED, SEES_PERSONAL, UPDATES, type LimitKey, type PluginRules } from '@crm/shared/plugin';
import type { Db } from '../../db.ts';

const keys = <T extends object>(x: T) => Object.keys(x) as [keyof T & string, ...(keyof T & string)[]];
const number = (k: LimitKey) => z.number().int().min(PLUGIN_LIMITS[k].min).max(PLUGIN_LIMITS[k].max);
const words = (k: LimitKey) => later(() => tr('{name}. От {min} до {max}. {about}', { name: tr(PLUGIN_LIMITS[k].name), min: String(PLUGIN_LIMITS[k].min), max: String(PLUGIN_LIMITS[k].max), about: tr(PLUGIN_LIMITS[k].about) }).trim());
const shape = <T extends z.ZodType>(make: (k: LimitKey) => T) => Object.fromEntries(LIMIT_KEYS.map((k) => [k, make(k)])) as Record<LimitKey, T>;

const [updates, personal, covered] = [z.enum(keys(UPDATES)), z.enum(keys(SEES_PERSONAL)), z.enum(keys(SEES_COVERED))];
const asAll = (what: string) => later(() => tr('{what}. null: как у всей компании', { what: tr(what) }));
export const ownSchema = z.object({
  updates: updates.nullable().default(null).describe(asAll(mark('Обновления'))), personal: personal.nullable().default(null).describe(asAll(mark('Личные поля'))), covered: covered.nullable().default(null).describe(asAll(mark('Секреты и скрытая часть'))),
  hide: z.array(z.string().max(200)).max(1000).default([]).describe('Скрытые поля. Этих полей модуль не видит совсем'), limits: z.object(shape((k) => number(k).optional().describe(words(k)))).prefault({}).describe('Свои пределы. Чего здесь нет, то как у всей компании'),
});
export const rulesSchema = z.object({
  catalog: z.string().trim().max(1000).nullable().default(null).describe('Адрес каталога. JSON с перечнем модулей. null: каталога нет, и наружу ничего не уходит'),

  known: z.array(z.object({ name: z.string().trim().min(1).max(100).describe('Автор'), key: z.string().trim().min(40).max(200).regex(/^[A-Za-z0-9+/=_-]+$/, 'Это не похоже на ключ автора').describe('Открытый ключ. Он есть в файле модуля: sign.key') })).max(200).default([]).describe('Доверенные авторы. Нужны, если в правилах компании moduleAuthors: known'),
  updates: updates.default('hand').describe('Обновления. hand: только вручную; offer: раз в сутки проверять адрес, с которого модуль поставлен, и предлагать; auto: ставить самим, если новых прав не просят'),
  personal: personal.default('asked').describe('Личные поля. asked: модуль видит их, если просил и администратор согласился; none: не видит никогда'),
  covered: covered.default('dots').describe('Секреты и скрытая часть. dots: модуль видит точки; open: может открыть целиком, с записью в журнал'),
  limits: z.object(shape((k) => number(k).default(PLUGIN_LIMITS[k].start).describe(words(k)))).prefault({}).describe('Пределы одного модуля'),

  own: z.record(z.string().max(60), ownSchema).default({}).describe('Свои правила отдельных модулей. Ключ это имя модуля: example.stock'),
});

/** Пределы, пока их никто не менял. */
export const STANDARD = Object.fromEntries(LIMIT_KEYS.map((k) => [k, PLUGIN_LIMITS[k].start])) as Record<LimitKey, number>;

/** Запись старой версии читается вместе с тем, что появилось позже: недостающее берётся по умолчанию, негодное тоже. */
export async function loadRules(db: Db): Promise<PluginRules> {
  const [s] = await db<{ value: Record<string, unknown> }[]>`select value from settings where key = 'modules'`;
  const whole = rulesSchema.safeParse(s?.value ?? {});
  if (whole.success) return whole.data;
  const bad = new Set(whole.error.issues.map((i) => String(i.path[0])));
  return rulesSchema.parse(Object.fromEntries(Object.entries(s.value).filter(([k]) => !bad.has(k))));
}
