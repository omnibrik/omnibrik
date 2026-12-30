// Настройка входа в базе. Отдельно от маршрутов: её читают и отправка SMS, и сеансы, и сами настройки.
import { NO_RULE, SIGNIN_DEFAULT, type SigninSettings } from '@crm/shared/signin';
import type { Db } from '../../db.ts';

/** Запись старой версии читается всегда: чего в ней нет, берётся по умолчанию. */
export function parseSettings(value: unknown): SigninSettings {
  const v = (value ?? {}) as Partial<SigninSettings>;
  return { ...SIGNIN_DEFAULT, ...v, rules: Object.fromEntries(Object.entries(v.rules ?? {}).map(([id, r]) => [id, { ...NO_RULE, ...r }])) };
}
export async function loadSettings(db: Db): Promise<SigninSettings> {
  const [s] = await db<{ value: unknown }[]>`select value from settings where key = 'signin'`;
  return parseSettings(s?.value);
}
