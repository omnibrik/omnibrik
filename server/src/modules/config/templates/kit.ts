// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Общее для готовых шаблонов. Шаги процессов пишутся той же короткой записью, что и в начальном наполнении.
import { CONFIG_VERSION, type ConfigDoc, type Obj } from '@crm/shared/config/doc';
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, ProcessDef } from '@crm/shared/process';
import { FULL_BASE, FULL_PROCESS, NO_BASE, NO_PROCESS, type BaseGrant, type ProcessGrant } from '@crm/shared/rights';
import { SEED_BASES } from '../../../seed/index.ts';
import type { SampleReport, SampleSection } from '../../views/samples.ts';
import { mapDef } from '../def-map.ts';
import { slug } from '../names.ts';
import { trDeep } from '@crm/shared/translate';

/** Роли решения называются так, чтобы не совпасть с ролями чужой компании: его ставят и на работающую систему (проверяет accept-30.test.ts). */
export interface Builtin {
  id: string;
  icon: string;
  name: string;
  about: string;
  parts: () => Record<string, unknown>;
}
/** Шаблон на языке того, кто его смотрит или ставит. */
export const toDoc = (b: Builtin): ConfigDoc & { name: string; about: string } => trDeep({ version: CONFIG_VERSION, name: b.name, about: b.about, parts: b.parts() });

const tidy = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
/** Поля в записи баз → поля документа. */
export const fields = (list: FieldDef[]): Record<string, unknown> =>
  Object.fromEntries(list.map(({ id, linkBaseId, ...f }) => [id, tidy({ ...f, base: linkBaseId })]));
export const base = (name: string, icon: string, about: string, list: FieldDef[]) => ({ name, icon, about, title: list[0].id, fields: fields(list) });

export const role = (key: string, team: 'any' | 'request' = 'any'): Executor => ({ kind: 'role', roleId: `roles.${key}`, team });
/** bases: поля баз шаблона по адресам, чтобы суммы в условиях перевести в основные единицы. */
export function process(o: { name: string; about: string; icon: string; kind: string; def: ProcessDef }, bases: Record<string, FieldDef[]>) {
  const def = mapDef(o.def, {
    side: 'doc', object: (_, v) => v, field: (_, id) => id, action: () => undefined, accountCurrency: () => undefined,
    base: (ref) => bases[ref.slice('bases.'.length)],
  });
  return { ...o, kind: `kinds.${o.kind}`, published: true, def };
}

const seen = { view: true };
/** Отчёты и разделы шаблона. Ключ это название латиницей: такой же система даёт им сама. rights: что из них открыто роли. */
export function views({ reports, sections }: { reports: SampleReport[]; sections: SampleSection[] }) {
  const keyed = <T extends { name: string; roles: string[] }>(list: T[]) => Object.fromEntries(list.map(({ roles: _, ...x }) => [slug(x.name), x]));
  const open = (list: { name: string; roles: string[] }[], role: string, all: boolean) => Object.fromEntries([...(all ? [['*', seen]] : []), ...list.filter((x) => x.roles.includes(role)).map((x) => [slug(x.name), seen])]);
  return { reports: keyed(reports), sections: keyed(sections), rights: (role: string, all = false) => ({ reports: open(reports, role, all), sections: open(sections, role, all) }) };
}

export const staff = SEED_BASES.find((b) => b.key === 'staff')!;
/** Без этого не работают кадры, зарплаты и запись операций из процессов. */
export const CORE = {
  accounts: { osnovnoy: { name: 'Основной' } },
  categories: { salary: { name: 'Зарплата', kind: 'expense' }, prochie_dohody: { name: 'Прочие доходы', kind: 'income' }, prochie_rashody: { name: 'Прочие расходы', kind: 'expense' } },
  bases: { staff: base(staff.name, staff.icon, 'Карточки людей: по ним работают кадры и зарплаты', staff.fields) },
};
export const ACCOUNT = 'accounts.osnovnoy';

export const look: BaseGrant = { ...NO_BASE, view: 'all' };
export const work: BaseGrant = { ...NO_BASE, view: 'all', create: true, edit: 'all' };
export const keep: BaseGrant = { ...FULL_BASE };
export const own: BaseGrant = { ...NO_BASE, view: 'own', create: true, edit: 'own' };
export const run = (watch: ProcessGrant['watch']): ProcessGrant => ({ ...NO_PROCESS, start: true, watch });
export const lead: ProcessGrant = { ...FULL_PROCESS };
