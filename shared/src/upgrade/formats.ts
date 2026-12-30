// Форматы сохранённых документов. Документ, созданный любой прошлой версией CRM, обязан читаться всегда.
//
// Описание процесса, раздел меню и отчёт переводятся в нынешний формат в миг чтения из базы (types.json в db.ts), поэтому остальной код о прежних
// форматах не знает. Сами записи не переписываются: опубликованная версия процесса остаётся такой, какой её опубликовали.
//
// Как поменять формат:
//   1. Новое необязательное свойство или свойство с обычным значением номера не меняет.
//   2. Меняется смысл: увеличь now и напиши steps[прежний номер], функцию из прежнего формата в следующий. Вошедшую в выпуск функцию больше не меняют.
//   3. Тот же документ лежит внутри документа настройки, поэтому вместе с ним растёт CONFIG_VERSION, а в CONFIG_STEPS пишется inConfig(вид, номер).
//   4. То, что читает сам запрос к базе (start.kind, start.baseId, form у процессов), видит прежний формат: такие свойства не переименовывают.
import { isObj, type Obj } from '../config/doc.ts';
import { tr } from '../i18n.ts';

type Step = (doc: Obj) => Obj;
interface Format {
  now: number;
  /** Где в документе записан номер. Нет номера: первый формат. */
  mark: string;
  steps: Record<number, Step>;
  /** Как узнать документ среди других значений базы. */
  fits: (x: Obj) => boolean;
}
export type DocKind = 'process' | 'section' | 'report';
export const FORMATS: Record<DocKind, Format> = {
  process: { now: 1, mark: 'format', steps: {}, fits: (x) => Array.isArray(x.steps) && Array.isArray(x.form) && isObj(x.start) },
  section: { now: 1, mark: 'version', steps: {}, fits: (x) => Array.isArray(x.blocks) && typeof x.version === 'number' },
  report: { now: 1, mark: 'format', steps: {}, fits: (x) => Array.isArray(x.measures) && Array.isArray(x.groups) && typeof x.source === 'string' },
};
const KINDS = Object.keys(FORMATS) as DocKind[];

/** Документ новее самой программы: читать его наугад нельзя. */
export class FutureDoc extends Error {}
const formatOf = (doc: Obj, f: Format): number => (typeof doc[f.mark] === 'number' ? (doc[f.mark] as number) : 1);

/** Из любого прошлого формата в нынешний. Исходный документ не меняется. */
export function upgradeDocument(kind: DocKind, doc: Obj): Obj {
  const f = FORMATS[kind];
  const from = formatOf(doc, f);
  if (from > f.now) throw new FutureDoc(tr('Документ создан более новой версией системы (формат {from}, здесь {to}). Сначала обновите систему', { from, to: f.now }));
  if (from === f.now) return doc;
  let out = structuredClone(doc);
  for (let n = from; n < f.now; n++) {
    if (!f.steps[n]) throw new Error(`Нет перехода «${kind}» с формата ${n}`);
    out = f.steps[n](out);
  }
  return { ...out, [f.mark]: f.now };
}
const kindOf = (x: unknown): DocKind | undefined => (isObj(x) ? KINDS.find((k) => FORMATS[k].fits(x)) : undefined);
/** Значение из базы: документ прошлого формата становится нынешним, остальное возвращается как есть. */
export function fromBase<T>(x: T): T {
  const kind = kindOf(x);
  return kind ? (upgradeDocument(kind, x as Obj) as T) : x;
}
/** Значение для базы: номер формата ставится сам. У первого формата его нет. */
export function toBase<T>(x: T): T {
  const kind = kindOf(x);
  if (!kind) return x;
  const { now, mark } = FORMATS[kind];
  return now === 1 || formatOf(x as Obj, FORMATS[kind]) === now ? x : ({ ...(x as Obj), [mark]: now } as T);
}

/** Переходы документа настройки: CONFIG_STEPS[1] превращает документ формата 1 в формат 2. */
export const CONFIG_STEPS: Record<number, Step> = {};
/** Шаг документа настройки, который переводит лежащие внутри него документы одного вида. */
export const inConfig = (kind: DocKind, from: number): Step => {
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (!isObj(x)) return x;
    const inside = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
    return FORMATS[kind].fits(inside) ? FORMATS[kind].steps[from](inside) : inside;
  };
  return (doc) => walk(doc) as Obj;
};
