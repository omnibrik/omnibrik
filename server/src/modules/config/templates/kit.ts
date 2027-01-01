// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Общее для готовых шаблонов. Шаги процессов пишутся той же короткой записью, что и в начальном наполнении.
import type { AskKind, BusinessGroup, Later, ProcessGroup } from '@crm/shared/config/catalog';
import { CONFIG_VERSION, type ConfigDoc, type Obj } from '@crm/shared/config/doc';
import type { FieldDef, Json } from '@crm/shared/fields';
import type { Executor, ProcessDef } from '@crm/shared/process';
import { FULL_BASE, FULL_PROCESS, NO_BASE, NO_PROCESS, type BaseGrant, type ProcessGrant } from '@crm/shared/rights';
import { SEED_BASES } from '../../../seed/index.ts';
import type { SampleReport, SampleSection } from '../../views/samples.ts';
import type { VisitPart } from '../recipes/visits.ts';
import { mapDef } from '../def-map.ts';
import { slug } from '../names.ts';
import { trDeep } from '@crm/shared/translate';

/** Как добавить шаблон, рассказывает docs/ru/develop/template.md. Общие базы, поля и роли берут из common.ts, общие процессы из ../recipes. */
export interface Builtin {
  id: string;
  icon: string;
  name: string;
  about: string;
  /** Группа в каталоге. */
  group: BusinessGroup;
  /** Обычные слова через пробел, по которым ищут такое дело: ногти, маникюр. Те, что есть в названии и в fits, повторять не нужно. */
  words: string;
  /** Кому ещё подойдёт: по строке на дело, так, как люди называют его сами. */
  fits?: string[];
  /** Узкое дело с общими словами в названии: в поиске стоит ниже обычных. Спрятанные шаблоны стоят ниже и без этого. */
  narrow?: boolean;
  /** Чего здесь нет. Честная строка: человек читает её до установки. */
  lacks: string;
  /** Что подключить потом. */
  later?: Later[];
  /** В каталоге не виден. Адрес базы или процесса, по которому узнаётся, что шаблон уже ставили: у таких компаний он остаётся в списке. */
  hidden?: string;
  /** Адреса, под которыми свои базы и роли называл этот шаблон раньше: ['bases.ws_clients']. По ним повторная установка узнаёт их первыми. */
  was?: string[];
  /** Примеры строк: { ключ базы: [{ ключ поля: значение }] }. Человек видит их до установки и может отказаться. Без цен и без людей. */
  examples?: Record<string, Record<string, Json>[]>;
  /** Своя доля в общих процессах записи: если рядом уже стоит салон или клиника, процесс соберётся на двоих. */
  visits?: VisitPart;
  parts: () => Record<string, unknown>;
}
/** Число или время, которое у каждого своё: каталог спросит его, когда создаёт процесс. Обычный ответ это то, что уже стоит в шагах. */
export interface Ask {
  /** Вопрос: «С какой суммы нужно согласие». В описании процесса само число не называют: его могли поменять. */
  name: string;
  hint?: string;
  /** Где оно стоит: 'start.shift.n', '<шаг>.due.n', '<поле формы>.default.value'. Первое слово это start, шаг или поле. Для порога и доли есть over и share. */
  at: string | string[];
  /** Нет значения: целое число. */
  kind?: AskKind;
  min?: number;
  max?: number;
}
/** Порог: число из первого условия первой ветки. */
export const over = (step: string): string => `${step}.branches.0.rule.items.0.value`;
/** Доля заявок, которая идёт в первую ветку, в процентах. */
export const share = (step: string): string => `${step}.branches.0.share.value`;
/** Свойства процесса для каталога. В документ настройки они не входят. */
export interface Shelf {
  /** Группа в каталоге процессов. null: в каталог не попадает, потому что без своего шаблона не нужен или там уже есть такой же. */
  group?: ProcessGroup | null;
  /** Одна фраза, чем он полезен. Без неё в каталоге стоит описание процесса. */
  gain?: string;
  /** Что спросить при создании, по ключам. */
  asks?: Record<string, Ask>;
  /** Какие базы роль правит руками: { packer: ['stock_counts'] }. */
  hands?: Record<string, string[]>;
  /** Слова, которыми о нём спросят: в названии и описании их нет. */
  words?: string;
  /** Кнопку нажимает любой сотрудник: каталог сразу предложит открыть процесс всем ролям. */
  every?: boolean;
  /** Что завести, чтобы процесс заработал, если по его шагам этого не видно: «Заведите уровни в разделе «Мотивация»». */
  first?: string;
  /** Кто нажимает кнопку вместо человека: «Запускается само, когда…». Тогда каталог не спрашивает, кому её открыть. */
  self?: string;
}
type Parts = Record<string, unknown>;
/** Документ без пометок для каталога. */
export const plain = (parts: Parts): Parts => ({
  ...parts, ...(parts.processes ? { processes: Object.fromEntries(Object.entries(parts.processes as Record<string, Obj>).map(([k, { group: _g, gain: _u, asks: _a, hands: _h, every: _e, first: _f, self: _s, words: _w, ...p }]) => [k, p])) } : {}),
});
/** Шаблон на языке того, кто его смотрит или ставит. */
export const toDoc = (b: Pick<Builtin, 'name' | 'about' | 'parts' | 'examples'>): ConfigDoc & { name: string; about: string } =>
  trDeep({ version: CONFIG_VERSION, name: b.name, about: b.about, parts: plain(b.parts()), ...(b.examples ? { examples: b.examples } : {}) });

const tidy = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
/** Поля в записи баз → поля документа. */
export const fields = (list: FieldDef[]): Record<string, unknown> =>
  Object.fromEntries(list.map(({ id, linkBaseId, ...f }) => [id, tidy({ ...f, base: linkBaseId })]));
export const base = (name: string, icon: string, about: string, list: FieldDef[]) => ({ name, icon, about, title: list[0].id, fields: fields(list) });

export const role = (key: string, team: 'any' | 'request' = 'any'): Executor => ({ kind: 'role', roleId: `roles.${key}`, team });
/** bases: поля баз шаблона по адресам, чтобы суммы в условиях перевести в основные единицы. */
export function process(o: { name: string; about: string; icon: string; kind: string; def: ProcessDef } & Shelf, bases: Record<string, FieldDef[]>) {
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
