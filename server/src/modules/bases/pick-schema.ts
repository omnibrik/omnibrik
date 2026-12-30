// Кого можно выбрать и начальное значение в запросах: одни и те же для полей базы, форм процессов и документа настройки.
import { z } from 'zod';
import { INITIAL, type InitialRef } from '@crm/shared/choose';
import type { FieldDef, PeopleRule } from '@crm/shared/fields';

/** ref: как записаны роль и команда. В документе настройки это адреса, в остальных местах id. */
export const peopleShape = (ref: z.ZodString = z.string().max(120)) => ({
  roles: z.array(ref).max(100).optional().describe('Роли. Подходят люди любой из них; без них любые'),
  team: ref.optional().describe('Команда вместе с командами внутри неё. mine: команда того, кто заполняет. Вместе с roles: люди этих ролей из этой команды'),
});
export const peopleSchema: z.ZodType<PeopleRule> = z.strictObject(peopleShape());

export const initialSchema: z.ZodType<NonNullable<FieldDef['initial']>> = z.union([
  z.strictObject({ value: z.json() }),
  z.strictObject({ ref: z.enum(Object.keys(INITIAL) as [InitialRef, ...InitialRef[]]) }),
]) as z.ZodType<NonNullable<FieldDef['initial']>>;
