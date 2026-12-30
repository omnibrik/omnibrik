// Названия, которые система дала сама. Пока их не трогали, они меняются вместе с языком компании.
import type { FieldDef } from '@crm/shared/fields';
import { LANGS, mark, trIn, type Lang } from '@crm/shared/i18n';
import type { Db } from '../db.ts';

const RATE_SETS = { main: mark('Основной'), buy: mark('Покупка⟨курс⟩'), sell: mark('Продажа⟨курс⟩') };
const ADMIN = mark('Администратор');
const ADMIN_ABOUT = mark('Полный доступ ко всему');
const COMPANY = mark('Моя компания');
/** Реквизиты, с которых начинает каждая система. */
const DETAILS: Record<string, string> = {
  full_name: mark('Полное название⟨компании⟩'), tax_id: mark('Налоговый номер'), address: mark('Адрес'), bank: mark('Банковские реквизиты'), head: mark('Руководитель⟨компании⟩'), phone: mark('Телефон'), email: mark('Почта'),
};

export async function nameDefaults(db: Db, to: Lang): Promise<void> {
  // Прежнее имя сравниваем со всеми языками: так видно, что его никто не менял.
  const every = (text: string) => (Object.keys(LANGS) as Lang[]).map((l) => trIn(l, text));
  await db`update roles set name = ${trIn(to, ADMIN)} where key = 'admin' and name = any(${every(ADMIN)})`;
  await db`update roles set about = ${trIn(to, ADMIN_ABOUT)} where key = 'admin' and about = any(${every(ADMIN_ABOUT)})`;
  await db`update users set name = ${trIn(to, ADMIN)} where login = 'admin' and name = any(${every(ADMIN)})`;
  await db`update companies set name = ${trIn(to, COMPANY)} where key = 'main' and name = any(${every(COMPANY)})`;
  for (const [key, name] of Object.entries(RATE_SETS)) await db`update rate_sets set name = ${trIn(to, name)} where key = ${key} and name = any(${every(name)})`;
  const [s] = await db<{ value: FieldDef[] }[]>`select value from settings where key = 'company_fields' for update`;
  const fields = s?.value.map((f) => (DETAILS[f.id] && every(DETAILS[f.id]).includes(f.name) ? { ...f, name: trIn(to, DETAILS[f.id]) } : f));
  if (fields) await db`update settings set value = ${db.json(fields as never)} where key = 'company_fields'`;
}
