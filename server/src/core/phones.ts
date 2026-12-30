// Телефоны компании: какую страну подразумевает номер без плюса. Сам разбор в shared/src/phones.ts.
import { phoneRule, type PhoneRule } from '@crm/shared/phones';
import type { Db, Fragment } from '../db.ts';
import { choiceOf } from './choices.ts';

export const loadPhoneRule = async (db: Db): Promise<PhoneRule | null> => phoneRule(await choiceOf(db, 'phoneCountry'));
/** То же, что phoneKey, но внутри запроса. value: текст номера. */
export const phoneKeySql = (db: Db, value: Fragment, rule: PhoneRule | null) => db`phone_key(${value}, ${rule?.code ?? null}::text, ${rule?.trunk ?? ''}::text, ${rule?.sizes ?? []}::int[])`;
