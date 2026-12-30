// Наши компании и их реквизиты. Договор для процессов и документов: our.name и our.<id поля>, список полей у companyFields().
import type { FieldDef, RowData } from '@crm/shared/fields';
import type { ProcessDef } from '@crm/shared/process';
import { requestFields } from '@crm/shared/tree';
import { OUR_NAME } from '@crm/shared/values';
import type { Db } from '../db.ts';
import { missing } from './errors.ts';

export interface OurCompany {
  id: string;
  name: string;
  main: boolean;
  fields: FieldDef[];
  /** Значения реквизитов вместе с названием: data.name, data.<id поля>. */
  data: RowData;
}
/** Какие реквизиты ведёт компания. Поля настраивают в «Финансы», «Настройки», «Наши компании». */
export async function companyFields(db: Db): Promise<FieldDef[]> {
  const [r] = await db<{ value: FieldDef[] }[]>`select value from settings where key = 'company_fields'`;
  return r?.value ?? [];
}
/** Без id: основная компания. */
export async function ourCompany(db: Db, id?: string | null): Promise<OurCompany> {
  const [c] = await db<{ id: string; name: string; main: boolean; data: RowData }[]>`select id, name, main, data from companies where ${id ? db`id = ${id}` : db`main`}`;
  if (!c) throw missing('Такой компании нет');
  return { id: c.id, name: c.name, main: c.main, fields: [OUR_NAME, ...(await companyFields(db))], data: { ...c.data, name: c.name } };
}
/** От чьего имени идёт заявка: компания из первого поля «Наша компания» в её форме, а без такого поля основная. */
export function companyOfRequest(def: ProcessDef, data: RowData): string | null {
  for (const f of requestFields(def)) if (f.pick === 'company' && typeof data[f.id] === 'string') return data[f.id] as string;
  return null;
}
