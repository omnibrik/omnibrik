// Похожие строки: в каком виде сравниваются значения и что при объединении считается расхождением.
import { isEmpty, type FieldDef, type FieldType, type Json } from './fields.ts';
import { phoneKey, type PhoneRule } from './phones.ts';

/** По полям этих типов можно искать похожие строки. */
export const MATCH_TYPES: FieldType[] = ['text', 'long', 'phone', 'email', 'url', 'number', 'money', 'date', 'datetime', 'list', 'user', 'team', 'currency'];
/** Поля, значения которых при объединении складываются в одно. */
export const JOIN_TYPES: FieldType[] = ['multi', 'link', 'file'];
/** Поля, по которым похожая строка ищется при добавлении, если в базе не выбрали другие. */
export const doubleFields = (fields: FieldDef[], chosen: string[] | null | undefined): FieldDef[] =>
  fields.filter((f) => MATCH_TYPES.includes(f.type) && (chosen ? chosen.includes(f.id) : f.type === 'phone' || f.type === 'email'));

/** Значение для сравнения. rule: страна для местных телефонов. То же самое в SQL делают match_key из 210_bases_more.sql и phone_key из 954_phone_key.sql. */
export function matchKey(type: FieldType, value: Json | undefined, rule: PhoneRule | null): string | null {
  if (isEmpty(value)) return null;
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  const key = (): string => {
    switch (type) {
      case 'phone': return phoneKey(s, rule);
      case 'email': return s.trim().toLowerCase();
      case 'url': return s.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
      case 'text':
      case 'long': return s.toLowerCase().replaceAll('ё', 'е').replace(/[ \t\r\n\f\v\u00a0\u202f]+/g, ' ').trim();
      default: return s;
    }
  };
  return key() || null;
}
