// Кого и какие строки можно выбрать, начальное значение поля базы и что складывать в итогах.
// Правила одни для сервера, форм на экране и пробного запуска. Решает всегда сервер: server/src/core/choose.ts.
import type { Found } from './cast.ts';
import { coverValue, isComputed, isCovered, isDyn, isEmpty, isGroup, kindOf, parseValue, type FieldDef, type FieldType, type Filter, type Json, type PeopleRule, type RowData } from './fields.ts';
import { live, tr } from './i18n.ts';

/** Команда того, кто заполняет поле. */
export const MINE = 'mine';

// ——— Какие строки ———

/** У поля «Связь с базой» выбирать можно не всё. */
export const picks = (f: Pick<FieldDef, 'type' | 'where' | 'picky'>): boolean => f.type === 'link' && (!!f.picky || !!f.where?.items.length);
/** Поля для браузера: само условие остаётся на сервере, наружу уходит только то, что оно есть. Иначе в нём прочли бы названия и значения скрытых полей. */
export const veiled = <T extends FieldDef>(fields: T[]): T[] => fields.map((f) => {
  if (f.type !== 'link' || !f.where) return f;
  const { where: _, ...rest } = f;
  return { ...rest, picky: true } as unknown as T;
});
/** Ссылки, с которыми сравнивает условие. */
export const refsIn = (filter: Filter | null | undefined): string[] => (filter?.items ?? []).flatMap((x) => (isGroup(x) ? refsIn(x) : isDyn(x.value) && x.value.ref ? [x.value.ref] : []));
/** То же условие, где ссылки названы иначе. */
export const renameRefs = (filter: Filter, name: (ref: string) => string): Filter => ({
  ...filter, items: filter.items.map((x) => (isGroup(x) ? renameRefs(x, name) : isDyn(x.value) ? { ...x, value: { ref: name(x.value.ref) } } : x)),
});
/** Соседние поля, от которых зависит выбор. own: корень ссылки на соседнее поле, у строки базы это row, у формы data. */
export const siblingsIn = (filter: Filter | null | undefined, own: 'row' | 'data'): string[] => [...new Set(refsIn(filter).flatMap((r) => { const [root, id] = r.split('.'); return root === own && id ? [id] : []; }))];

/** Значения, с которыми может сравнить условие поля базы: соседние поля и поля строк, на которые они ссылаются. */
export function rowRefs(fields: FieldDef[], own: FieldDef | undefined, base: (id: string) => FieldDef[] | undefined): FieldDef[] {
  const near = fields.filter((f) => f.id !== own?.id && f.type !== 'secret' && f.type !== 'file');
  const list = [
    ...near.map((f) => ({ ...f, id: `row.${f.id}` })),
    ...near.filter((f) => f.type === 'link' && f.linkBaseId).flatMap((f) => (base(f.linkBaseId!) ?? []).filter((x) => x.type !== 'secret' && x.type !== 'file').map((x) => ({ ...x, id: `row.${f.id}.${x.id}`, name: `${f.name}: ${x.name}` }))),
  ];
  return [...list, ...live([{ id: 'me', name: 'Тот, кто заполняет', type: 'user' }, { id: 'my.team', name: 'Команда того, кто заполняет', type: 'team' }, { id: 'today', name: 'Сегодня', type: 'date' }, { id: 'now', name: 'Сейчас', type: 'datetime' }] as FieldDef[])];
}
/** Поля, которые ещё не заполнены, а без них условию не с чем сравнить. */
export const waitsFor = (filter: Filter | null | undefined, own: 'row' | 'data', fields: FieldDef[], data: RowData): FieldDef[] =>
  siblingsIn(filter, own).flatMap((id) => (isEmpty(data[id]) ? (fields.find((f) => f.id === id) ?? []) : []));

/** Что уже набрано в форме, в том виде, в каком это сохранится. Недописанное значение пока считается пустым. */
export function typedSoFar(fields: FieldDef[], typed: RowData, saved: RowData = {}): RowData {
  const out = { ...saved };
  for (const f of fields.toSorted((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
    if (!(f.id in typed) || isComputed(f)) continue;
    // Форма вернула значение таким, каким показала: под точками прежнее.
    if (isCovered(f) && !isEmpty(saved[f.id]) && JSON.stringify(typed[f.id]) === JSON.stringify(coverValue(f, saved[f.id]))) continue;
    const r = parseValue(f, typed[f.id], out);
    out[f.id] = r.ok ? (r.value ?? null) : null;
  }
  return out;
}

/** Поле без правил выбора: в условиях и постоянных значениях подбирают любое, а решает место, куда его запишут. */
export const unlimited = <T extends FieldDef>(f: T): T => ({ ...f, where: undefined, picky: undefined, people: undefined, onlyYes: undefined });

// ——— Строки базы для человека без входа ———

/** Автор процесса разрешил показать строки этой базы снаружи. */
export const isOpenLink = (f: Pick<FieldDef, 'type' | 'outside' | 'linkBaseId'>): boolean => f.type === 'link' && !!f.outside && !!f.linkBaseId;
const OUTER_TYPES: FieldType[] = ['text', 'long', 'number', 'money', 'currency', 'date', 'datetime', 'list', 'multi', 'bool', 'phone', 'email', 'url'];
/** Можно ли показать снаружи значение этого поля строки. Личное, закрытое, файлы и внутренние списки не уходят, даже если автор их отметил. */
export const mayShowOutside = (f: FieldDef): boolean => !f.personal && !isCovered(f) && !f.pick && OUTER_TYPES.includes(kindOf(f));
/** Поле, которым называют строку снаружи. Нет: вместо названия стоит её номер. */
export const outerTitle = (fields: FieldDef[], titleId: string | null | undefined): FieldDef | undefined => {
  const f = fields.find((x) => x.id === titleId) ?? fields[0];
  return f && mayShowOutside(f) ? f : undefined;
};

/**
 * Личное и закрытое, о котором рассказал бы сам список строк. typed: его сравнивают с ответом посетителя, и тот, меняя ответ, узнал бы значение точно.
 * set: с тем, что вписал автор или решила система, тогда посетитель узнаёт только, что строки под условие подходят. form: поля, которые заполняют люди без входа.
 */
export function leaksOutside(f: Pick<FieldDef, 'where' | 'linkBaseId'>, form: FieldDef[], base: (id: string) => FieldDef[] | undefined): { typed: FieldDef[]; set: FieldDef[] } {
  const out = { typed: new Set<FieldDef>(), set: new Set<FieldDef>() };
  const closed = (x: FieldDef | undefined) => (x && (x.personal || isCovered(x)) ? x : undefined);
  const walk = (filter: Filter | undefined) => {
    for (const x of filter?.items ?? []) {
      if (isGroup(x)) {
        walk(x);
        continue;
      }
      const [root, id, sub] = isDyn(x.value) ? x.value.ref.split('.') : [];
      const asked = root === 'data' ? form.find((y) => y.id === id) : undefined;
      const typed = !!asked && (isOpenLink(asked) || !(['user', 'team', 'link'].includes(asked.type) || asked.pick));
      const own = closed(base(f.linkBaseId ?? '')?.find((y) => y.id === x.field));
      if (own) out[typed ? 'typed' : 'set'].add(own);
      // Строку выбирает сам посетитель, и список рядом показал бы, что в ней записано.
      const near = typed && sub && isOpenLink(asked) ? closed(base(asked.linkBaseId!)?.find((y) => y.id === sub)) : undefined;
      if (near) out.typed.add(near);
    }
  };
  walk(f.where);
  return { typed: [...out.typed], set: [...out.set].filter((x) => !out.typed.has(x)) };
}
/** Базы, поля которых нужны для этой проверки: своя и те, из которых посетитель выбирает строку рядом. */
export const leakBases = (f: Pick<FieldDef, 'where' | 'linkBaseId'>, form: FieldDef[]): string[] =>
  [...new Set([f.linkBaseId!, ...siblingsIn(f.where, 'data').flatMap((id) => form.find((x) => x.id === id && isOpenLink(x))?.linkBaseId ?? [])])];

// ——— Кого ———

export const limitsPeople = (rule: PeopleRule | null | undefined): rule is PeopleRule => !!rule && (!!rule.roles?.length || !!rule.team);
interface Worker {
  teamId: string | null;
  roleIds: string[];
}
/** mine: команды того, кто заполняет, своя и те, которыми он руководит. null: поле заполняет не человек, и команды у него нет. up: команда и все отделы над ней. */
export function fitsPeople(rule: PeopleRule, p: Worker, mine: string[] | null, up: (teamId: string | null) => string[]): boolean {
  if (rule.roles?.length && !rule.roles.some((r) => p.roleIds.includes(r))) return false;
  if (!rule.team || (rule.team === MINE && !mine)) return true;
  const wanted = rule.team === MINE ? mine! : [rule.team];
  return up(p.teamId).some((t) => wanted.includes(t));
}
/** Команда и всё, что над ней. Случайный круг в структуре не зациклит. */
export function upTeams(teams: { id: string; parentId: string | null }[]): (teamId: string | null) => string[] {
  const parents = new Map(teams.map((t) => [t.id, t.parentId]));
  return (teamId) => {
    const out: string[] = [];
    for (let id = teamId; id && !out.includes(id); id = parents.get(id) ?? null) out.push(id);
    return out;
  };
}
/** «Кого можно выбрать» словами. */
export function peopleText(rule: PeopleRule | null | undefined, names: { role: (id: string) => string | undefined; team: (id: string) => string | undefined }): string {
  if (!limitsPeople(rule)) return tr('Всех');
  const roles = (rule.roles ?? []).map((r) => names.role(r) ?? tr('удалённая роль')).join(', ');
  const team = rule.team && rule.team !== MINE ? (names.team(rule.team) ?? tr('удалённая команда')) : '';
  if (roles && rule.team === MINE) return tr('Роли {roles} из команды того, кто заполняет', { roles });
  if (roles && team) return tr('Роли {roles} из команды «{team}»', { roles, team });
  return roles ? tr('Роли: {roles}', { roles }) : team ? tr('Команда «{team}»', { team }) : tr('Команда того, кто заполняет');
}

// ——— Начальное значение поля базы ———

/** Начальные значения, которые узнают в момент создания строки. */
export const INITIAL = live({ today: 'Сегодня', now: 'Сейчас', me: 'Кто создаёт', 'my.team': 'Команда того, кто создаёт' } as const);
export type InitialRef = keyof typeof INITIAL;
const INITIAL_FOR: Partial<Record<FieldType, InitialRef>> = { date: 'today', datetime: 'now', user: 'me', team: 'my.team' };
/** Что ещё, кроме постоянного значения, может стоять в новой строке. */
export const initialRef = (type: FieldType): InitialRef | undefined => INITIAL_FOR[type];
/** Строку, файл и секрет заранее не ставят, а посчитанное считается само. Время записи выбирают из свободного. */
export const mayInitial = (f: Pick<FieldDef, 'type' | 'slot' | 'stay' | 'pick'>): boolean => !['link', 'file', 'secret', 'formula', 'rollup', 'lookup'].includes(f.type) && !f.slot && !f.stay;
/** Начальное значение словами. */
export const initialText = (f: FieldDef, name: (v: Json) => string): string => (!f.initial ? '' : 'ref' in f.initial ? INITIAL[f.initial.ref as InitialRef] ?? '' : name(f.initial.value));

// ——— Итоги ———

const NUMBERED = /(^|\s)(номер|код|артикул|индекс)(?=$|[\s.,:;(])|(^|\s)№|^год(?=$|\s)|(^|\s)(number|code|id|sku)$|(^|\s)(no|nr)\.?$|^#|^year(?=$|\s)/i; /* без перевода: так называют поля */
/** Складывать ли значения поля в итогах таблицы. Поле, названное как номер, по умолчанию не складывается: сумма номеров ничего не значит. */
export function inTotals(f: FieldDef): boolean {
  const kind = kindOf(f);
  if (kind !== 'number' && kind !== 'money') return false;
  return f.total ?? (kind === 'money' || !NUMBERED.test(f.name.trim()));
}

// ——— Согласие ———

/** Обязательное поле заполнено так, как просил автор. */
export const answered = (f: Pick<FieldDef, 'type' | 'onlyYes'>, v: Json | undefined): boolean => !isEmpty(v) && !(f.type === 'bool' && f.onlyYes && v !== true);
/** Что сказать, когда обязательное поле не заполнено или на согласие ответили «Нет». */
export const unansweredText = (f: Pick<FieldDef, 'type' | 'onlyYes'>, v: Json | undefined): string => (isEmpty(v) || answered(f, v) ? tr('Заполните поле') : tr('Подходит только «Да»'));

/** Правая часть условия, о которой ничего не известно. */
export const NOTHING: Found = { value: undefined };
