// Что меняется в настройке, когда человек выбирает, куда положить значение. Без экрана, поэтому проверяется отдельно.
import type { FieldDef } from '@crm/shared/fields';
import { fieldFor, inItem, suggestTakes, WHOLE, type HookLeaf } from '@crm/shared/hook';
import { tr } from '@crm/shared/i18n';
import { currencyOf, digitsOf } from '@crm/shared/money';
import type { FormField, HookStart, HookTake } from '@crm/shared/process';
import { newField } from '@crm/shared/steps';
import { HOOK_TYPES } from '@crm/shared/validate';

export type Way = Pick<HookTake, 'list' | 'as'>;
export interface Setup {
  start: HookStart;
  form: FormField[];
}
/** Поля, которые можно заполнить одним значением из сообщения. */
export const plainOf = <T extends FieldDef>(fields: T[]): T[] => fields.filter((f) => HOOK_TYPES.includes(f.type) && !f.pick);
export const isText = (f: FieldDef): boolean => f.type === 'text' || f.type === 'long';
/** Поле из формы удалили: значение, которое в него шло, больше никуда не идёт. */
export const withoutLost = (start: HookStart, form: FormField[]): HookStart => (start.take?.some((t) => !form.some((f) => f.id === t.field)) ? withTake(start, start.take.filter((t) => form.some((f) => f.id === t.field))) : start);
/** Пустые части не хранятся: без них процесс принимает простой JSON, как раньше. */
export function withTake(start: HookStart, take: HookTake[], more: Partial<HookStart> = {}): HookStart {
  const next: HookStart = { ...start, ...more, take };
  if (!take.length) delete next.take;
  if (!next.each) delete next.each;
  return next;
}

const own = (each: string): string => (each === WHOLE ? '*' : `${each}.*`);
/** Путь для одной заявки: элемент её списка уже известен, а у списка в списке известен и внешний. */
const inOne = (path: string, each?: string): string => (each ? inItem(path, each, { path: own(each).replace(/(^|\.)\*(?=\.|$)/g, '$10') }) : path);
/** Значений по этому пути бывает несколько. Внутри списка, по которому заводят заявки, у каждой заявки оно одно. */
export const isMany = (l: HookLeaf, each?: string): boolean => l.kind === 'list' || l.kind === 'rows' || inOne(l.path, each).includes('*');
/** «1,299» сейчас читается как тысячи. У суммы это так, пока не выбрали другое, у числа наоборот. */
export const thousands = (f: FieldDef, l: HookLeaf, way: Way): boolean => (way.as === 'point' || way.as === 'comma' ? (way.as === 'point') === (l.vague === ',') : f.type === 'money' && digitsOf(currencyOf(f)) !== 3);
/** Дата, в которой день и месяц не различить: 03/04/2026. */
export const isVague = (l: HookLeaf): boolean => /^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}/.test(l.text);

/** Человек выбрал, куда положить значение. to: none никуда, each по заявке на элемент, new новое поле, f:<id> поле формы. */
export function pick({ start, form }: Setup, l: HookLeaf, to: string): Setup {
  const rest = (start.take ?? []).filter((t) => t.rows || t.path !== l.path);
  const each = start.each === l.path ? undefined : start.each;
  const count: Way = l.kind === 'rows' ? { list: 'count' } : {};
  if (to === 'none') return { form, start: withTake(start, rest, { each }) };
  if (to === 'each') return { form, start: withTake(start, rest, { each: l.path }) };
  if (to === 'new') {
    const guess = fieldFor(l, form.map((f) => f.name));
    let name = l.kind === 'rows' ? tr('Количество') : guess.name;
    for (let n = 2; form.some((f) => f.name === name); n++) name = `${l.kind === 'rows' ? tr('Количество') : guess.name} ${n}`;
    const f = newField(guess.type, name);
    return { form: [...form, f], start: withTake(start, [...rest, { field: f.id, path: l.path, ...count }], { each }) };
  }
  const f = form.find((x) => x.id === to.slice(2));
  if (!f) return { form, start };
  // В текст складывается несколько значений: имя и фамилия. В остальных полях место одно.
  return { form, start: withTake(start, [...(isText(f) ? rest : rest.filter((t) => t.field !== f.id)), { field: f.id, path: l.path, ...count }], { each }) };
}

// ——— Строки базы ———

export interface Source {
  path: string;
  /** Один вложенный объект, а не список. */
  one: boolean;
}
/**
 * Откуда брать строки: списки объектов и просто вложенные объекты, например покупатель.
 * Когда на каждый элемент списка своя заявка, источником может быть и сам этот элемент.
 */
export function sourcesOf(leaves: HookLeaf[], each?: string): Source[] {
  /** Список внутри списка: у какого из внешних элементов его брать, сказать нельзя. */
  const clear = (path: string) => path !== each && !inOne(path, each).includes('*');
  const lists = leaves.filter((l) => l.kind === 'rows').map((l) => ({ path: l.path, one: false }));
  const objects = [...new Set(leaves.filter((l) => !l.path.startsWith('@') && l.path.includes('.')).map((l) => l.path.replace(/\.[^.]*$/, '')).filter((p) => !p.endsWith('\\') && !p.includes('[')))];
  return [...lists, ...objects.map((path) => ({ path, one: true }))].filter((s) => clear(s.path));
}
export const headOf = (src: string): string => (src === WHOLE ? '*.' : `${src}.*.`);
/** Значения одного элемента. У вложенного объекта путь записывается так же, как у списка из одного элемента. */
export const insideOf = (leaves: HookLeaf[], src: Source): HookLeaf[] => {
  const head = src.one ? `${src.path}.` : headOf(src.path);
  // Имя списка остаётся подсказкой: name внутри items это название товара, а внутри customer имя человека.
  const place = src.path.split('.').filter((x) => x !== '*' && x !== WHOLE).at(-1) ?? '';
  return leaves.filter((l) => l.path.startsWith(head)).map((l) => ({ ...l, path: headOf(src.path) + l.path.slice(head.length), place }));
};
/** Новое сопоставление для поля «Связь с базой»: похожие поля базы заполнены сразу. */
export const rowsFrom = (field: string, fields: FieldDef[], leaves: HookLeaf[], src: Source): HookTake => ({ field, path: src.path, rows: { set: suggestTakes(plainOf(fields) as FormField[], insideOf(leaves, src)) } });
