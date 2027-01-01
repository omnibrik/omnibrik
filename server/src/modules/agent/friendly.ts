// Агент пишет названиями и пропускает очевидное. Здесь это превращается в документ настройки: адреса, ключи полей, значения по умолчанию.
// Чего не нашли, то становится ошибкой с похожими вариантами: по ней агент исправляется сам.
import { z } from 'zod';
import { INITIAL, MINE, mayInitial } from '@crm/shared/choose';
import { HIDDEN, isObj, type Obj } from '@crm/shared/config/doc';
import { FIELD_TYPES, type FieldType, OPS, SYSTEM_FIELDS, type FieldDef } from '@crm/shared/fields';
import { tr, under } from '@crm/shared/i18n';
import type { ProcessDef, StepKind } from '@crm/shared/process';
import { sameSlot } from '@crm/shared/slots';
import { KIND_NAME, makeStep } from '@crm/shared/steps';
import { getAction } from '../../core/actions.ts';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { near } from '../api/names.ts';
import { openNames } from '../config/engine.ts';
import { KEY, slug, type Names } from '../config/names.ts';
import { defWorld } from '../config/parts/processes.ts';
import { getPart } from '../config/registry.ts';
import { def as defSchema } from '../processes/schema.ts';

const low = (s: string) => s.trim().toLowerCase().replaceAll('ё', 'е');
interface Thing {
  id?: string;
  key: string;
  name: string;
}
const listed = (list: Thing[], prefix = '') => list.map((x) => `${prefix}${x.key}${x.name && x.name !== x.key ? tr(' («{name}»)', { name: x.name }) : ''}`).join(', ');
/** Варианты для ошибки: похожие, а если их нет и список короткий, то все. */
export function hint(wanted: string, list: Thing[], prefix = ''): string {
  const like = near(wanted, list.map((x) => ({ ...x, id: x.key }))).slice(0, 6);
  if (like.length) return tr('Похожие: {list}', { list: listed(like, prefix) });
  return list.length ? tr('Есть: {list}', { list: `${listed(list.slice(0, 15), prefix)}${list.length > 15 ? tr(' и ещё {n}', { n: list.length - 15 }) : ''}` }) : tr('Пока нет ни одного');
}

export class Trouble {
  fields: Record<string, string> = {};
  add(path: string, text: string): void {
    this.fields[path] ??= text;
  }
  /** Все ошибки сразу: иначе агент чинил бы их по одной. */
  end(title: string): void {
    const list = Object.entries(this.fields);
    if (list.length) throw new AppError(400, 'bad', title, Object.fromEntries(list.slice(0, 25)));
  }
}

/** Настройки каждого вида шага из самой схемы: руководство и проверка не отстанут от кода. */
export interface StepShape {
  props: Record<string, Obj>;
  /** Без чего не обойтись. Остальное подставится само. */
  required?: string[];
}
let shapes: Map<StepKind, StepShape> | undefined;
let own: string[] = [];
let starts = new Map<string, StepShape>();
let field: Record<string, Obj> = {};
/** Свойства самого описания процесса. */
export const processProps = (): string[] => (stepShapes(), own);
/** Свойства каждого вида запуска. */
export const startShapes = (): Map<string, StepShape> => (stepShapes(), starts);
/** Свойства поля формы. */
export const fieldProps = (): Record<string, Obj> => (stepShapes(), field);
export function stepShapes(): Map<StepKind, StepShape> {
  if (shapes) return shapes;
  const json = z.toJSONSchema(defSchema, { io: 'input', unrepresentable: 'any' }) as { properties?: Obj; $defs?: Record<string, { oneOf?: { properties?: Record<string, Obj> }[] }> };
  own = Object.keys(json.properties ?? {});
  starts = new Map(((json.properties?.start as { oneOf: { properties: Record<string, Obj>; required?: string[] }[] }).oneOf).map((s) => [String(s.properties.kind.const), { props: s.properties, required: s.required?.filter((k) => k !== 'filter' && !(k === 'on' && s.properties.kind.const === 'row')) }]));
  field = ((json.properties?.form as Obj).items as Obj).properties as Record<string, Obj>;
  const steps = Object.values(json.$defs ?? {}).find((d) => d.oneOf?.some((x) => x.properties?.kind?.const === 'task'))?.oneOf ?? [];
  return (shapes = new Map(steps.map((s) => [s.properties!.kind.const as StepKind, { props: s.properties! }])));
}

/** Тип поля можно назвать и по-русски: «Деньги». */
const typeOf = (text: string): string | undefined => (Object.hasOwn(FIELD_TYPES, text) ? text : Object.keys(FIELD_TYPES).find((t) => [FIELD_TYPES[t as FieldType], under('ru', () => FIELD_TYPES[t as FieldType])].some((label) => low(label) === low(text))));
const PARTS: Record<string, string> = { baseId: 'bases', roleId: 'roles', processId: 'processes', categoryId: 'categories', accountId: 'accounts', rateSetId: 'rateSets', setId: 'rateSets', calculatorId: 'calculators', connectionId: 'connections', linkBaseId: 'bases', mailboxId: 'mailboxes', paperId: 'papers' };
const FILTER = { match: 'all', items: [] };

/** Разные названия латиницей бывают одинаковы: «Счёт +» и «Счёт -». Второе получает номер, иначе один объект молча затёр бы другой. */
const freeKey = (wish: string, taken: Set<string>): string => {
  let key = wish;
  for (let n = 2; taken.has(key); n++) key = `${wish}_${n}`;
  taken.add(key);
  return key;
};
/** Варианты списка словами. Прежний вариант узнаём по подписи: его id остаётся, а с ним и всё, что уже записано в строках. */
function optionsOf(list: unknown[], was: NonNullable<FieldDef['options']> = []): unknown[] {
  const given = list.flatMap((o) => (isObj(o) && o.id ? [String(o.id)] : []));
  const rest = was.filter((x) => !given.includes(x.id));
  const taken = new Set([...given, ...was.map((x) => x.id)]);
  return list.map((o) => {
    if (typeof o !== 'string' && !isObj(o)) return o;
    const own: Obj = typeof o === 'string' ? { label: o } : o;
    if (own.id) return { ...own, label: own.label ?? own.id };
    const label = String(own.label ?? '');
    const old = rest.find((x) => low(x.label) === low(label)) ?? rest.find((x) => x.id === label);
    return old ? { ...old, ...own, label: old.id === label ? old.label : label } : { ...own, id: freeKey(slug(label), taken), label };
  });
}

export class Friendly {
  names: Names;
  trouble = new Trouble();
  private fieldsOf: (base: string) => FieldDef[] | undefined;
  /** Объекты, которые создаёт этот же документ. */
  private fresh: Record<string, Thing[]>;
  /** Поля баз, которые создаёт или дополняет этот же документ. */
  private freshFields: Record<string, FieldDef[]>;
  /** Какие ключи получили названия из этого документа: «bases|Счёт +» и «bases.scht|Цена €». */
  private keys: Map<string, string>;

  private constructor(names: Names, fieldsOf: Friendly['fieldsOf'], fresh: Friendly['fresh'], freshFields: Friendly['freshFields'], keys: Friendly['keys']) {
    this.names = names;
    this.fieldsOf = fieldsOf;
    this.fresh = fresh;
    this.freshFields = freshFields;
    this.keys = keys;
  }
  static async open(db: Db, doc?: Obj): Promise<Friendly> {
    const names = await openNames(db);
    const world = await defWorld(db, names, 'system', (ref) => {
      const [part, key] = ref.split('.');
      return names.byKey(part, key ?? '')?.id ?? null;
    });
    const fresh: Record<string, Thing[]> = {};
    const freshFields: Record<string, FieldDef[]> = {};
    const keys = new Map<string, string>();
    const given = (items: Obj) => Object.keys(items).filter((k) => KEY.test(k));
    for (const [part, items] of Object.entries(isObj(doc?.parts) ? doc.parts : {})) {
      if (!isObj(items) || getPart(part)?.single || part === 'rights') continue;
      const live = names.live(part);
      const taken = new Set([...live.map((x) => x.key), ...given(items)]);
      fresh[part] = [];
      for (const [raw, x] of Object.entries(items)) {
        const old = live.find((y) => y.key === raw || y.id === raw || low(y.name) === low(raw));
        const key = old?.key ?? (part === 'currencies' || KEY.test(raw) ? raw : freeKey(slug(raw), taken));
        keys.set(`${part}|${raw}`, key);
        if (!old) fresh[part].push({ key, name: isObj(x) && typeof x.name === 'string' ? x.name : raw });
        if (part !== 'bases' || !isObj(x) || !isObj(x.fields)) continue;
        const known = world.base(`bases.${key}`) ?? [];
        const busy = new Set([...known.map((f) => f.id), ...given(x.fields)]);
        freshFields[`bases.${key}`] = Object.entries(x.fields).map(([id, f]) => {
          const same = known.find((y) => y.id === id || low(y.name) === low(id));
          const own = same?.id ?? (KEY.test(id) ? id : freeKey(slug(id), busy));
          keys.set(`bases.${key}|${id}`, own);
          // Варианты с теми же ключами, что получит само поле: по ним узнаются значения в условиях и начальное значение.
          return { ...same, ...(isObj(f) ? f : {}), ...(isObj(f) && Array.isArray(f.options) ? { options: optionsOf(f.options, same?.options) } : {}), id: own, name: isObj(f) && typeof f.name === 'string' ? f.name : (same?.name ?? id) } as FieldDef;
        });
      }
    }
    return new Friendly(names, world.base, fresh, freshFields, keys);
  }

  things = (part: string): Thing[] => {
    const list = this.names.live(part).map(({ id, key, name }) => ({ id, key, name }));
    return [...list, ...(this.fresh[part] ?? []).filter((x) => !list.some((y) => y.key === x.key))];
  };
  /** Адрес объекта по адресу, ключу, id или названию. Неоднозначное и незнакомое становится ошибкой. */
  find(part: string, wanted: unknown, path: string): string {
    if (wanted === HIDDEN) return HIDDEN;
    const text = String(wanted ?? '').trim();
    const list = this.things(part);
    const key = text.startsWith(`${part}.`) ? text.slice(part.length + 1) : text;
    const exact = list.find((x) => x.key === key || x.id === key);
    if (exact) return `${part}.${exact.key}`;
    const same = list.filter((x) => low(x.name) === low(key));
    if (same.length === 1) return `${part}.${same[0].key}`;
    const title = getPart(part)?.title ?? part;
    this.trouble.add(path, same.length ? tr('Название «{name}» подходит нескольким: {list}. Укажите адрес', { name: key, list: listed(same, `${part}.`) }) : tr('В разделе «{part}» нет «{name}». {hint}', { part: tr(title), name: key.slice(0, 100), hint: hint(key, list, `${part}.`) }));
    return text;
  }
  /** Статьи в инструкции тоже зовут названием. */
  guide(raw: Obj, path: string): Obj {
    return { ...raw, ...(Array.isArray(raw.blocks) ? { blocks: raw.blocks.map((b, i) => (isObj(b) && b.kind === 'article' && b.articleId ? { ...b, articleId: this.find('articles', b.articleId, `${path}.blocks[${i}].articleId`) } : b)) } : {}) };
  }
  fields(base: unknown): FieldDef[] {
    if (typeof base !== 'string' || !base) return [];
    const known = this.fieldsOf(base) ?? [];
    const added = this.freshFields[base] ?? [];
    return [...known.filter((f) => !added.some((x) => x.id === f.id)), ...added];
  }
  /** Ключ поля базы по ключу или названию. */
  field(base: unknown, wanted: unknown, path: string): string {
    const text = String(wanted ?? '').trim();
    const list = this.fields(base);
    if (!list.length || text.startsWith('@') || list.some((f) => f.id === text)) return text;
    const system = SYSTEM_FIELDS.find((f) => low(f.name) === low(text));
    const same = list.filter((f) => low(f.name) === low(text));
    if (same.length === 1) return same[0].id;
    if (!same.length && system) return system.id;
    this.trouble.add(path, tr('Поля «{name}» в базе {base} нет. {hint}', { name: text.slice(0, 100), base: String(base), hint: hint(text, list.map((f) => ({ key: f.id, name: f.name }))) }));
    return text;
  }

  // ——— Описание процесса ———

  /** old: нынешнее описание, чтобы id шагов и веток не повторялись. */
  process(raw: unknown, at = 'def'): ProcessDef {
    if (!isObj(raw)) {
      this.trouble.add(at, tr('Нужен объект с описанием процесса: { start, form, title, steps }'));
      return raw as never;
    }
    const known = processProps();
    for (const k of Object.keys(raw)) if (!known.includes(k)) this.trouble.add(`${at}.${k}`, tr('Такого свойства у процесса нет. Есть: {list}', { list: known.join(', ') }));
    const taken = new Set<string>(['start', 'finish']);
    const scan = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(scan);
      if (!isObj(v)) return;
      if (typeof v.id === 'string' && ('kind' in v || 'steps' in v)) taken.add(v.id);
      Object.values(v).forEach(scan);
    };
    scan(raw.steps);
    const unique = (wish: string): string => {
      const root = slug(wish).slice(0, 40);
      let id = root;
      for (let n = 2; taken.has(id); n++) id = `${root}_${n}`;
      taken.add(id);
      return id;
    };
    const start = this.start(raw.start, `${at}.start`);
    const startBase = isObj(start) && typeof start.baseId === 'string' ? start.baseId : null;

    // Сначала поля: на них ссылаются шаги, стоящие раньше и позже.
    const form = this.form(raw.form, `${at}.form`);
    const all: FieldDef[] = [...form];
    const records = new Map<string, string>();
    const collect = (list: unknown, path: string): unknown[] => (Array.isArray(list) ? list : []).map((s, i) => {
      if (!isObj(s)) return s;
      const here = `${path}[${i}]`;
      const out: Obj = { ...s };
      const own = <T>(v: T, p: string): T => {
        const [f] = this.form([v], p, true);
        if (f) all.push(f);
        return (f ?? v) as T;
      };
      for (const key of ['form', 'fill']) if (key in s) all.push(...((out[key] = this.form(s[key], `${here}.${key}`)) as FieldDef[]));
      if (s.field && typeof s.field === 'object') out.field = own(s.field, `${here}.field`);
      if (s.rateField) out.rateField = own(s.rateField, `${here}.rateField`);
      if (s.reply) out.reply = own(s.reply, `${here}.reply`);
      for (const key of ['save', 'outputs', 'inputs']) if (Array.isArray(s[key])) out[key] = (s[key] as unknown[]).map((x, j) => (isObj(x) && isObj(x.field) ? { ...x, field: own(x.field, `${here}.${key}[${j}].field`) } : x));
      if (Array.isArray(s.branches)) out.branches = s.branches.map((b, j) => (isObj(b) ? { ...b, steps: collect(b.steps, `${here}.branches[${j}].steps`) } : b));
      return out;
    });
    const steps = collect(raw.steps, `${at}.steps`);
    const bases = (list: unknown[]): void => list.forEach((s) => {
      if (!isObj(s)) return;
      if (['record', 'each', 'issue'].includes(String(s.kind)) && typeof s.id === 'string' && s.baseId) records.set(s.id, String(s.baseId));
      if (Array.isArray(s.branches)) s.branches.forEach((b) => isObj(b) && Array.isArray(b.steps) && bases(b.steps));
    });
    bases(steps);

    const ref = (text: string, path: string): string => {
      const dot = text.indexOf('.');
      if (dot < 0) return text;
      const [head, rest] = [text.slice(0, dot), text.slice(dot + 1)];
      const inner = (base: unknown, tail: string) => this.field(base, tail, path);
      if (head === 'data') {
        const hit = (name: string) => all.find((f) => f.id === name) ?? all.find((f) => low(f.name) === low(name));
        const whole = hit(rest);
        if (whole) return `data.${whole.id}`;
        const cut = rest.indexOf('.');
        const first = cut > 0 ? hit(rest.slice(0, cut)) : undefined;
        if (first) return `data.${first.id}.${inner(first.linkBaseId, rest.slice(cut + 1))}`;
        this.trouble.add(path, tr('Поля заявки «{name}» нет ни в форме, ни в шагах. {hint}', { name: rest.slice(0, 100), hint: hint(rest, all.map((f) => ({ key: f.id, name: f.name })), 'data.') }));
        return text;
      }
      if (head === 'row' && startBase) {
        const list = this.fields(startBase);
        const direct = list.find((f) => f.id === rest) ?? list.find((f) => low(f.name) === low(rest));
        if (direct) return `row.${direct.id}`;
        const cut = rest.indexOf('.');
        const first = cut > 0 ? list.find((f) => f.id === rest.slice(0, cut) || low(f.name) === low(rest.slice(0, cut))) : undefined;
        return first ? `row.${first.id}.${inner(first.linkBaseId, rest.slice(cut + 1))}` : `row.${inner(startBase, rest)}`;
      }
      if (head === 'step') {
        const cut = rest.indexOf('.');
        const base = cut > 0 ? records.get(rest.slice(0, cut)) : undefined;
        const tail = rest.slice(cut + 1);
        return base && !tail.startsWith('@') && !['rowId', 'rowIds', 'count'].includes(tail) ? `step.${rest.slice(0, cut)}.${this.field(base, tail, path)}` : text;
      }
      return text;
    };
    const text = (t: unknown, path: string) => (typeof t === 'string' ? t.replace(/\{\{([^{}]+)\}\}/g, (_, r: string) => `{{${ref(r.trim(), path)}}}`) : t);
    const expr = (t: unknown, path: string) => (typeof t === 'string' ? t.replace(/\{([^{}]+)\}/g, (_, r: string) => `{${ref(r.trim(), path)}}`) : t);
    /** Просто число или слово это постоянное значение. */
    const operand = (v: unknown, path: string, f?: FieldDef): unknown => {
      if (v === null || v === undefined) return v ?? null;
      if (!isObj(v) || !('ref' in v || 'expr' in v || 'value' in v)) return { value: this.option(f, v, path) };
      if (typeof v.ref === 'string') return { ref: ref(v.ref, `${path}.ref`) };
      if (typeof v.expr === 'string') return { expr: expr(v.expr, `${path}.expr`) };
      return { value: this.option(f, v.value, `${path}.value`) };
    };
    /** base задана: поля условия это поля базы, иначе ссылки на значения заявки. */
    const filter = (v: unknown, path: string, base?: unknown): unknown => {
      if (v === null || v === undefined) return { ...FILTER };
      const group = Array.isArray(v) ? { match: 'all', items: v } : isObj(v) && 'items' in v ? v : { match: 'all', items: [v] };
      return {
        match: group.match ?? 'all',
        items: (Array.isArray(group.items) ? group.items : []).map((c: unknown, i: number) => {
          const here = `${path}.items[${i}]`;
          if (!isObj(c)) return c;
          if ('items' in c) return filter(c, here, base);
          if (typeof c.op === 'string' && !(c.op in OPS)) this.trouble.add(`${here}.op`, tr('Действия «{name}» нет. Есть: {list}', { name: c.op, list: Object.entries(OPS).map(([k, x]) => `${k} (${x})`).join(', ') }));
          const field = base === undefined ? ref(String(c.field ?? ''), `${here}.field`) : this.field(base, c.field, `${here}.field`);
          const about = base === undefined ? (field.startsWith('data.') ? all.find((f) => `data.${f.id}` === field) : field.startsWith('row.') ? this.fields(startBase).find((f) => `row.${f.id}` === field) : undefined) : this.fields(base).find((f) => f.id === field);
          const value = isObj(c.value) && typeof c.value.ref === 'string' ? { ref: ref(c.value.ref, `${here}.value`) } : this.option(about, c.value, `${here}.value`);
          return { id: `c${i + 1}`, op: 'eq', ...c, field, ...(c.value === undefined ? {} : { value }) };
        }),
      };
    };
    const who = (v: unknown, path: string): unknown => {
      if (v === null || v === undefined) return null;
      // Просто слово: роль или один из особых исполнителей.
      if (typeof v === 'string') {
        if (v === 'starter' || v === 'lead') return { kind: v };
        // Тот же вид записи, что в see: участник «step:osmotr» это тот, кто выполнил шаг.
        if (/^step:[^\s.]+$/.test(v)) return { kind: 'ref', ref: `step.${v.slice(5)}.@by` };
        if (/^(data|row|step)\./.test(v)) return { kind: 'ref', ref: ref(v, path) };
        return { kind: 'role', roleId: this.find('roles', v, path), team: 'request' };
      }
      if (!isObj(v)) return v;
      if (v.kind === 'role') return { ...v, roleId: this.find('roles', v.roleId, `${path}.roleId`), team: v.team === undefined || v.team === 'request' || v.team === 'any' ? (v.team ?? 'request') : this.find('teams', v.team, `${path}.team`) };
      if (v.kind === 'lead' && v.of) return { ...v, of: ref(String(v.of), `${path}.of`) };
      if (v.kind === 'ref') return { ...v, ref: ref(String(v.ref ?? ''), `${path}.ref`), ...(v.otherwise ? { otherwise: who(v.otherwise, `${path}.otherwise`) } : {}) };
      if (v.kind === 'user' && v.userId !== HIDDEN) this.trouble.add(path, tr('Сотрудника по имени в процесс не ставят: он уволится, а процесс останется. Укажите роль или { kind: "ref", ref: "data.<поле типа user>" }'));
      return v;
    };

    const step = (s: unknown, path: string): unknown => {
      if (!isObj(s)) {
        this.trouble.add(path, tr('Шаг это объект со свойством kind'));
        return s;
      }
      const kind = s.kind as StepKind;
      const shape = stepShapes().get(kind);
      if (!shape) {
        this.trouble.add(`${path}.kind`, tr('Вида шага «{name}» нет. Есть: {list}', { name: String(s.kind), list: Object.entries(KIND_NAME).map(([k, n]) => `${k} (${tr(n)})`).join(', ') }));
        return s;
      }
      for (const k of Object.keys(s)) if (!(k in shape.props)) this.trouble.add(`${path}.${k}`, tr('У шага {kind} нет свойства «{name}». Есть: {list}', { kind, name: k, list: Object.keys(shape.props).join(', ') }));
      const { id: _i, branches: _b, field: _f, ...usual } = makeStep(kind) as unknown as Obj;
      const out: Obj = { ...usual, ...s };
      out.id = typeof s.id === 'string' && s.id ? s.id : unique(typeof s.title === 'string' && s.title ? s.title : kind);
      this.latin(out.id, `${path}.id`);
      for (const [prop, part] of Object.entries(PARTS)) if (typeof out[prop] === 'string' && prop in shape.props) out[prop] = this.find(part, out[prop], `${path}.${prop}`);
      if ('who' in shape.props) out.who = who(out.who, `${path}.who`);
      if (Array.isArray(out.watchers)) out.watchers = out.watchers.map((r, i) => this.find('roles', r, `${path}.watchers[${i}]`));
      for (const k of ['text', 'comment', 'url', 'body', 'task', 'subject']) if (k in shape.props) out[k] = text(out[k], `${path}.${k}`);
      if (kind !== 'action' && 'action' in shape.props) out.action = text(out.action, `${path}.action`);
      if ('expr' in shape.props) out.expr = expr(out.expr, `${path}.expr`);
      if (kind === 'wait' && typeof out.target === 'string') {
        if (out.target.startsWith('ref:')) out.target = `ref:${ref(out.target.slice(4), `${path}.target`)}`;
        // База видна по самой строке: из шага, который её создал, или из поля, в котором её выбрали.
        const target = String(out.target);
        const from = out.baseId ? null : target.startsWith('step:') ? records.get(target.slice(5)) : all.find((f) => target === `ref:data.${f.id}`)?.linkBaseId;
        if (from) out.baseId = this.find('bases', from, `${path}.baseId`);
      }
      if ('filter' in shape.props) out.filter = filter(out.filter, `${path}.filter`, kind === 'wait' ? (out.baseId ?? startBase) : out.baseId);
      if (kind === 'message' && out.to) out.to = ref(String(isObj(out.to) ? (out.to.ref ?? '') : out.to), `${path}.to`);
      if (kind === 'message' && isObj(out.template) && Array.isArray(out.template.values)) out.template = { ...out.template, values: out.template.values.map((x, i) => text(x, `${path}.template.values[${i}]`)) };
      for (const k of ['amount', 'currency', 'from', 'to']) if (k in shape.props && out[k] !== undefined && kind !== 'message') out[k] = operand(out[k], `${path}.${k}`);
      if (isObj(out.due) && typeof out.due.ref === 'string') out.due = { ref: ref(out.due.ref, `${path}.due`) };
      if (typeof out.until === 'string') out.until = ref(out.until, `${path}.until`);
      if (kind === 'convert' && isObj(out.rate)) out.rate = out.rate.kind === 'value' ? { ...out.rate, value: operand(out.rate.value, `${path}.rate.value`) } : { ...out.rate, setId: out.rate.setId ? this.find('rateSets', out.rate.setId, `${path}.rate.setId`) : null };
      if (kind === 'record') {
        // { «Поле»: значение } короче, чем список пар. Действие пишут там же: { «Остаток»: { op: 'sub', value: 1 }, «У кого»: { op: 'clear' } }.
        const pairs = isObj(out.set) ? Object.entries(out.set).map(([fieldId, value]) => (isObj(value) && typeof value.op === 'string' ? { ...value, fieldId } : { fieldId, value })) : Array.isArray(out.set) ? out.set : [];
        out.set = pairs.map((x, i) => {
          if (!isObj(x)) return x;
          const fieldId = this.field(out.baseId, x.fieldId, `${path}.set[${i}]`);
          const f = this.fields(out.baseId).find((y) => y.id === fieldId);
          if (x.op === 'clear') return { fieldId, op: 'clear', value: { value: null } };
          return { ...x, fieldId, value: operand(x.value, `${path}.set[${i}].value`, f), ...(x.min === undefined ? {} : { min: operand(x.min, `${path}.set[${i}].min`, f) }) };
        });
        if (typeof out.target === 'string' && out.target.startsWith('ref:')) out.target = `ref:${ref(out.target.slice(4), `${path}.target`)}`;
        if (out.owner) out.owner = who(out.owner, `${path}.owner`);
      }
      if (kind === 'issue') {
        if (Array.isArray(out.editable)) out.editable = out.editable.map((f, i) => this.field(out.baseId, f, `${path}.editable[${i}]`));
        if (Array.isArray(out.scope)) out.scope = out.scope.map((x, i) => (typeof x === 'string' && x.includes('.') ? ref(x, `${path}.scope[${i}]`) : x));
      }
      if (typeof out.order === 'string' && 'order' in shape.props && !['new', 'old', 'random'].includes(out.order)) out.order = this.field(out.baseId, out.order, `${path}.order`);
      if (typeof out.of === 'string' && 'of' in shape.props) out.of = this.field(out.baseId, out.of, `${path}.of`);
      if (typeof out.sum === 'string' && 'sum' in shape.props) out.sum = ref(out.sum, `${path}.sum`);
      if (isObj(out.rates) && out.rates.setId) out.rates = { ...out.rates, setId: this.find('rateSets', out.rates.setId, `${path}.rates.setId`) };
      if (isObj(out.guide)) out.guide = this.guide(out.guide, `${path}.guide`);
      if (Array.isArray(out.reveal)) out.reveal = out.reveal.map((x, i) => (typeof x === 'string' ? ref(x, `${path}.reveal[${i}]`) : x));
      if ((kind === 'message' || kind === 'mail') && Array.isArray(out.files)) out.files = out.files.map((x, i) => (typeof x === 'string' ? ref(x, `${path}.files[${i}]`) : x));
      if (kind === 'paper') {
        if (typeof out.row === 'string') out.row = ref(out.row, `${path}.row`);
        if (isObj(out.consent)) out.consent = { ...out.consent, to: out.consent.to ? operand(out.consent.to, `${path}.consent.to`) : null };
      }
      if (kind === 'subprocess' && Array.isArray(out.inputs)) out.inputs = out.inputs.map((x, i) => (isObj(x) ? { ...x, value: operand(x.value, `${path}.inputs[${i}].value`) } : x));
      if (kind === 'ai' && Array.isArray(out.give)) out.give = out.give.map((x, i) => (typeof x === 'string' ? ref(x, `${path}.give[${i}]`) : x));
      if (kind === 'tool' && Array.isArray(out.inputs)) out.inputs = out.inputs.map((x, i) => (!isObj(x) ? x : 'text' in x ? { ...x, text: text(x.text, `${path}.inputs[${i}].text`) } : { ...x, value: operand(x.value, `${path}.inputs[${i}].value`) }));
      if (kind === 'action' && isObj(out.inputs)) {
        const template = getAction(String(out.action))?.template;
        out.inputs = Object.fromEntries(Object.entries(out.inputs).map(([k, v]) => {
          const at = `${path}.inputs.${k}`;
          const said = k !== template ? null : typeof v === 'string' ? v : isObj(v) && typeof v.value === 'string' ? v.value : null;
          return [k, said === null ? operand(v, at) : { value: text(said, at) }];
        }));
      }
      if ((kind === 'code' || kind === 'calculator') && Array.isArray(out.inputs)) out.inputs = out.inputs.map((x, i) => (isObj(x) && 'value' in x ? { ...x, value: operand(x.value, `${path}.inputs[${i}].value`) } : x));
      if (Array.isArray(out.branches) || kind === 'condition' || kind === 'parallel') {
        out.branches = (Array.isArray(out.branches) ? out.branches : []).map((b, i) => {
          if (!isObj(b)) return b;
          const here = `${path}.branches[${i}]`;
          const label = typeof b.label === 'string' && b.label ? b.label : kind === 'message' || kind === 'mail' ? (i ? tr('Не вышло') : tr('Отправлено')) : tr('Ветка {n}', { n: i + 1 });
          this.latin(b.id, `${here}.id`);
          return { ...b, id: typeof b.id === 'string' && b.id ? b.id : unique(`${String(out.id)}_${label}`), label, rule: b.rule ? filter(b.rule, `${here}.rule`) : null, ...(b.share === undefined ? {} : { share: operand(b.share, `${here}.share`) }), steps: (Array.isArray(b.steps) ? b.steps : []).map((x, j) => step(x, `${here}.steps[${j}]`)) };
        });
        if (!(out.branches as unknown[]).length) this.trouble.add(`${path}.branches`, tr('Нужна хотя бы одна ветка: { label, rule, steps }'));
        if (kind === 'condition' && (out.branches as Obj[]).length && (out.branches as Obj[]).at(-1)!.rule) this.trouble.add(`${path}.branches`, tr('Последняя ветка условия это «во всех остальных случаях»: у неё rule: null'));
      }
      return out;
    };
    const defaults = (list: FieldDef[]) => list.map((f) => {
      const x = f as FieldDef & { default?: unknown };
      return {
        ...x, ...(x.default === undefined ? {} : { default: operand(x.default, `${at}.form.${x.id}.default`, x) }), ...(x.expr ? { expr: expr(x.expr, `${at}.form.${x.id}.expr`) } : {}),
        // Какие строки можно выбрать: поля условия из связанной базы, а сравнить можно со значением заявки.
        ...(x.where && x.linkBaseId ? { where: filter(x.where, `${at}.form.${x.id}.where`, x.linkBaseId) } : {}),
      };
    });
    const forms = (v: unknown): unknown => (Array.isArray(v) ? v.map(forms) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, (k === 'form' || k === 'fill') && Array.isArray(x) ? defaults(x as FieldDef[]) : forms(x)])) : v);
    return {
      start, form: defaults(form), title: text(raw.title ?? '', `${at}.title`), steps: forms(steps.map((s, i) => step(s, `${at}.steps[${i}]`))),
      teams: Array.isArray(raw.teams) ? raw.teams.map((t, i) => this.find('teams', t, `${at}.teams[${i}]`)) : null, ...(raw.guide ? { guide: isObj(raw.guide) ? this.guide(raw.guide, `${at}.guide`) : raw.guide } : {}),
    } as unknown as ProcessDef;
  }

  private start(raw: unknown, path: string): Obj {
    const v: Obj = typeof raw === 'string' ? { kind: raw } : isObj(raw) ? { ...raw } : { kind: 'button' };
    const byRows = v.kind === 'row' || v.kind === 'date';
    const shape = startShapes().get(String(v.kind));
    if (!shape) this.trouble.add(`${path}.kind`, tr('Вида запуска «{name}» нет. Есть: {list}', { name: String(v.kind), list: [...startShapes().keys()].join(', ') }));
    else this.known(v, shape.props, path, (name, list) => tr('У запуска {kind} нет свойства «{name}». Есть: {list}', { kind: String(v.kind), name, list }));
    if (typeof v.baseId === 'string') v.baseId = this.find('bases', v.baseId, `${path}.baseId`);
    if (v.kind === 'date' && typeof v.field === 'string') v.field = this.field(v.baseId, v.field, `${path}.field`);
    if (v.kind === 'row') v.on ??= 'create';
    if (v.kind === 'mail') {
      if (typeof v.mailboxId === 'string') v.mailboxId = this.find('mailboxes', v.mailboxId, `${path}.mailboxId`);
      const list = Array.isArray(v.filter) ? { match: 'all', items: v.filter } : (v.filter ?? { ...FILTER });
      // «subject» вместо «client.subject» понятно и так.
      v.filter = isObj(list) && Array.isArray(list.items) ? { match: list.match ?? 'all', items: list.items.map((c, i) => (!isObj(c) || 'items' in c ? c : { id: `c${i + 1}`, op: 'eq', ...c, field: String(c.field ?? '').includes('.') ? c.field : `client.${c.field}` })) } : list;
    }
    if (byRows) {
      const list = Array.isArray(v.filter) ? { match: 'all', items: v.filter } : (v.filter ?? { ...FILTER });
      v.filter = isObj(list) && Array.isArray(list.items)
        ? { match: list.match ?? 'all', items: list.items.map((c, i) => {
            if (!isObj(c) || 'items' in c) return c;
            const field = this.field(v.baseId, c.field, `${path}.filter.items[${i}]`);
            return { id: `c${i + 1}`, op: 'eq', ...c, field, ...(c.value === undefined ? {} : { value: isObj(c.value) ? c.value : this.option(this.fields(v.baseId).find((f) => f.id === field), c.value, `${path}.filter.items[${i}].value`) }) };
          }) }
        : list;
    }
    return v;
  }
  /** Одну кириллическую букву в ключе глазами не увидеть. */
  private latin(id: unknown, path: string): void {
    if (typeof id === 'string' && id && !/^[\w-]{1,60}$/.test(id)) this.trouble.add(path, tr('id «{name}» не подходит: латинские буквы, цифры, «_» и «-», не длиннее 60 знаков', { name: id.slice(0, 100) }));
  }
  /** Лишнее свойство схема молча отбросила бы, и агент не узнал бы, что его правило не действует. */
  private known(v: Obj, props: Record<string, unknown>, path: string, text: (name: string, list: string) => string): void {
    for (const k of Object.keys(v)) if (!(k in props)) this.trouble.add(`${path}.${k}`, text(k, Object.keys(props).join(', ')));
  }
  /** single: одно поле, куда шаг пишет результат. */
  private form(raw: unknown, path: string, single = false): FieldDef[] {
    const taken = new Set<string>();
    return this.near((Array.isArray(raw) ? raw : []).map((x, i): FieldDef => {
      const here = single ? path : `${path}[${i}]`;
      const f: Obj = typeof x === 'string' ? { name: x } : isObj(x) ? { ...x } : {};
      if (typeof f.name !== 'string' || !f.name.trim()) this.trouble.add(`${here}.name`, tr('У поля нет названия'));
      f.name ??= '';
      if (typeof f.id !== 'string' || !f.id) {
        const root = slug(String(f.name));
        let id = root;
        for (let n = 2; taken.has(id); n++) id = `${root}_${n}`;
        f.id = id;
      }
      taken.add(String(f.id));
      this.latin(f.id, `${here}.id`);
      f.type ??= 'text';
      if (!Object.hasOwn(FIELD_TYPES, String(f.type))) {
        const named = typeOf(String(f.type));
        if (named) f.type = named;
        else this.trouble.add(`${here}.type`, tr('Типа поля «{name}» нет. Есть: {list}', { name: String(f.type), list: Object.entries(FIELD_TYPES).map(([k, n]) => `${k} (${n})`).join(', ') }));
      }
      if (Array.isArray(f.options)) f.options = optionsOf(f.options);
      // В документе настройки та же связь называется base.
      for (const k of ['base', 'baseId']) if (k in f && f.linkBaseId === undefined) {
        f.linkBaseId = f[k];
        delete f[k];
      }
      this.known(f, fieldProps(), here, (name, list) => tr('У поля формы нет свойства «{name}». Есть: {list}', { name, list }));
      if (typeof f.linkBaseId === 'string') f.linkBaseId = this.find('bases', f.linkBaseId, `${here}.linkBaseId`);
      if (f.people) f.people = this.people(f.people, `${here}.people`);
      if (typeof f.currencyField === 'string') f.currencyField = (raw as unknown[]).map((y) => (isObj(y) ? y : {})).find((y) => y.id === f.currencyField || low(String(y.name ?? '')) === low(String(f.currencyField)))?.id as string ?? slug(String(f.currencyField));
      const near = (raw as unknown[] ?? []).map((y) => (isObj(y) ? y : {}));
      /** Соседнее поле, названное словами. */
      const beside = (v: string) => near.find((y) => y.id === v || low(String(y.name ?? '')) === low(v));
      const besideId = (v: string) => (beside(v)?.id as string | undefined) ?? slug(v);
      const source = (o: Obj, at: string) => {
        if (typeof o.same !== 'string' || !o.same.includes('.')) return;
        const { baseId, fieldId } = sameSlot(o.same);
        const base = this.find('bases', baseId, `${at}.same`);
        if (base) o.same = `${base}.${this.field(base, fieldId, `${at}.same`)}`;
      };
      // «Время для записи» и «Бронь по дням»: соседнее поле и поле базы можно назвать словами.
      if (isObj(f.stay)) {
        const stay: Obj = { ...f.stay };
        this.known(stay, fieldProps().stay.properties as Obj, `${here}.stay`, (name, list) => tr('У поля формы нет свойства «{name}». Есть: {list}', { name: `stay.${name}`, list }));
        for (const k of ['until', 'by'] as const) if (typeof stay[k] === 'string') stay[k] = besideId(stay[k]);
        source(stay, `${here}.stay`);
        f.stay = stay;
      }
      if (f.outside !== undefined && f.outside !== null) {
        const wide: Obj = f.outside === true ? {} : isObj(f.outside) ? { ...f.outside } : { show: [f.outside].flat() };
        this.known(wide, fieldProps().outside.properties as Obj, `${here}.outside`, (name, list) => tr('У поля формы нет свойства «{name}». Есть: {list}', { name: `outside.${name}`, list }));
        f.outside = f.outside === false ? undefined : { ...wide, show: (Array.isArray(wide.show) ? wide.show : []).map((x, k) => this.field(f.linkBaseId, x, `${here}.outside.show[${k}]`)) };
        if (!f.outside) delete f.outside;
      }
      if (isObj(f.slot)) {
        const slot: Obj = { ...f.slot };
        this.known(slot, fieldProps().slot.properties as Obj, `${here}.slot`, (name, list) => tr('У поля формы нет свойства «{name}». Есть: {list}', { name: `slot.${name}`, list }));
        if (typeof slot.by === 'string') slot.by = besideId(slot.by);
        if (typeof slot.service === 'string') {
          const offer = beside(slot.service);
          const named = offer?.linkBaseId ?? offer?.base ?? offer?.baseId;
          const base = typeof named === 'string' && (slot.serviceMinutes || slot.serviceWho) ? this.find('bases', named, `${here}.slot.service`) : null;
          slot.service = besideId(slot.service);
          if (base && slot.serviceMinutes) slot.serviceMinutes = this.field(base, slot.serviceMinutes, `${here}.slot.serviceMinutes`);
          if (base && slot.serviceWho) slot.serviceWho = [slot.serviceWho].flat().map((x, k) => this.field(base, x, `${here}.slot.serviceWho[${k}]`));
        }
        source(slot, `${here}.slot`);
        if (Array.isArray(slot.roles)) slot.roles = slot.roles.map((r, k) => this.find('roles', r, `${here}.slot.roles[${k}]`));
        if (typeof slot.team === 'string') slot.team = this.find('teams', slot.team, `${here}.slot.team`);
        f.slot = slot;
      }
      return f as unknown as FieldDef;
    }), path);
  }
  /** Кого можно выбрать: «Мастер» это роль, mine команда того, кто заполняет. */
  private people(raw: unknown, path: string): unknown {
    const v: unknown = raw === MINE ? { team: MINE } : typeof raw === 'string' ? { roles: [raw] } : Array.isArray(raw) ? { roles: raw } : raw;
    if (!isObj(v)) return v;
    this.known(v, { roles: 1, team: 1 }, path, (name, list) => tr('У поля формы нет свойства «{name}». Есть: {list}', { name: `people.${name}`, list }));
    return {
      ...v, ...(v.roles ? { roles: [v.roles].flat().map((r, i) => this.find('roles', r, `${path}.roles[${i}]`)) } : {}),
      ...(typeof v.team === 'string' && v.team !== MINE ? { team: this.find('teams', v.team, `${path}.team`) } : {}),
    };
  }
  /** Условие выбора у поля базы: поля из связанной базы, справа бывает соседнее поле или поле выбранной в нём строки. */
  private choice(raw: unknown, path: string, linked: string, own: FieldDef[]): unknown {
    const ref = (text: string): string => {
      const m = /^row\.([^.]+)(?:\.(.+))?$/.exec(text);
      if (!m || m[1].startsWith('@')) return text;
      const f = own.find((x) => x.id === m[1]) ?? own.find((x) => low(x.name) === low(m[1]));
      if (!f) {
        this.trouble.add(path, tr('Соседнего поля «{name}» нет. {hint}', { name: m[1].slice(0, 100), hint: hint(m[1], own.map((x) => ({ key: x.id, name: x.name }))) }));
        return text;
      }
      const named = (f as unknown as Obj).base;
      const base = typeof named === 'string' && named ? this.find('bases', named, path) : f.linkBaseId;
      return `row.${f.id}${m[2] ? `.${this.field(base, m[2], path)}` : ''}`;
    };
    const one = (v: unknown): unknown => {
      const group = Array.isArray(v) ? { match: 'all', items: v } : isObj(v) && 'items' in v ? v : { match: 'all', items: [v] };
      return { match: group.match ?? 'all', items: (Array.isArray(group.items) ? group.items : []).map((c: unknown, i: number) => {
        if (!isObj(c)) return c;
        if ('items' in c) return one(c);
        const field = this.field(linked, c.field, path);
        const about = this.fields(linked).find((f) => f.id === field);
        return { id: `c${i + 1}`, op: 'eq', ...c, field, ...(c.value === undefined ? {} : { value: isObj(c.value) ? (typeof c.value.ref === 'string' ? { ref: ref(c.value.ref) } : c.value) : this.option(about, c.value, path) }) };
      }) };
    };
    return one(raw);
  }
  /** «Показывать, когда…» и «обязательно, когда…»: поля условия это соседи по форме. */
  private near(list: FieldDef[], path: string): FieldDef[] {
    const one = (v: unknown, at: string): unknown => {
      if (!isObj(v) && !Array.isArray(v)) return v;
      const group = Array.isArray(v) ? { match: 'all', items: v } : 'items' in v ? v : { match: 'all', items: [v] };
      return { match: group.match ?? 'all', items: (Array.isArray(group.items) ? group.items : []).map((c: unknown, i: number) => {
        if (!isObj(c)) return c;
        if ('items' in c) return one(c, at);
        const name = String(c.field ?? '').replace(/^data\./, '');
        const f = list.find((x) => x.id === name) ?? list.find((x) => low(x.name) === low(name));
        if (!f && !name.startsWith('@')) this.trouble.add(at, tr('Соседнего поля «{name}» нет. {hint}', { name: name.slice(0, 100), hint: hint(name, list.map((x) => ({ key: x.id, name: x.name }))) }));
        return { id: `c${i + 1}`, op: 'eq', ...c, field: f?.id ?? name, ...(c.value === undefined ? {} : { value: isObj(c.value) ? c.value : this.option(f, c.value, at) }) };
      }) };
    };
    return list.map((f) => ({ ...f, ...(f.showWhen ? { showWhen: one(f.showWhen, `${path}.${f.id}.showWhen`) } : {}), ...(f.requiredWhen ? { requiredWhen: one(f.requiredWhen, `${path}.${f.id}.requiredWhen`) } : {}) }) as FieldDef);
  }
  /** Вариант списка можно назвать подписью. */
  private option(f: FieldDef | undefined, v: unknown, path: string): unknown {
    if (!f?.options || (f.type !== 'list' && f.type !== 'multi') || v === null || v === undefined) return v;
    const one = (x: unknown): unknown => {
      const hit = f.options!.find((o) => o.id === x) ?? f.options!.find((o) => low(o.label) === low(String(x)));
      if (!hit) this.trouble.add(path, tr('У поля «{field}» нет варианта «{name}». Есть: {list}', { field: f.name, name: String(x).slice(0, 100), list: f.options!.map((o) => tr('{id} («{label}»)', { id: o.id, label: o.label })).join(', ') }));
      return hit?.id ?? x;
    };
    return Array.isArray(v) ? v.map(one) : one(v);
  }

  // ——— Документ настройки ———

  /** Примеры строк: базу и поля называют словами, как и везде. */
  private examples(raw: unknown): unknown {
    if (!isObj(raw)) return raw;
    return Object.fromEntries(Object.entries(raw).map(([base, rows]) => {
      const at = this.find('bases', base, `examples.${base}`);
      return [at.replace(/^bases\./, ''), Array.isArray(rows) ? rows.map((row, i) => (isObj(row) ? Object.fromEntries(Object.entries(row).map(([f, v]) => [this.field(at, f, `examples.${base}[${i}]`), v])) : row)) : rows];
    }));
  }
  /** Ключи объектов по названиям, ссылки «раздел.Название» в адреса, описания процессов как в process(). */
  doc(raw: unknown): Obj {
    if (!isObj(raw)) {
      this.trouble.add('doc', tr('Нужен объект { parts: { раздел: { ключ: объект } } }'));
      return {};
    }
    const parts: Obj = {};
    for (const [part, items] of Object.entries(isObj(raw.parts) ? raw.parts : {})) {
      const info = getPart(part);
      if (!info || info.single || !isObj(items)) {
        parts[part] = this.refs(items, part);
        continue;
      }
      if (part === 'currencies') {
        parts[part] = Object.fromEntries(Object.entries(items).map(([code, x]) => [code.trim().toUpperCase(), x ?? {}]));
        continue;
      }
      if (part === 'rights') {
        parts[part] = this.rights(items);
        continue;
      }
      const out: Obj = {};
      for (const [key, item] of Object.entries(items)) {
        const known = this.things(part).find((x) => x.key === key) ?? this.names.live(part).find((x) => x.id === key || low(x.name) === low(key));
        const own = known?.key ?? key;
        const real = KEY.test(own) ? own : (this.keys.get(`${part}|${key}`) ?? slug(own));
        const value = isObj(item) && !known?.id && real !== key && !('name' in item) ? { name: key, ...item } : item;
        if (part === 'bases' && isObj(value)) this.baseFields(value, real);
        const rest = part === 'processes' && isObj(value) && 'def' in value ? { ...value, def: undefined } : value;
        const mapped = this.refs(rest, `${part}.${real}`) as Obj;
        out[real] = part === 'processes' && isObj(value) && 'def' in value ? { ...mapped, def: this.process(value.def, `processes.${real}.def`) } : mapped;
      }
      parts[part] = out;
    }
    const remove = Array.isArray(raw.remove) ? raw.remove.map((r) => String(r)) : undefined;
    return { version: 1, ...(typeof raw.name === 'string' ? { name: raw.name } : {}), parts, ...(remove?.length ? { remove } : {}), ...(raw.examples === undefined ? {} : { examples: this.examples(raw.examples) }) };
  }
  /** Права пишут по названиям роли и того, на что она их получает. */
  private rights(items: Obj): Obj {
    const keyOf = (part: string, name: string, path: string) => (name === '*' ? '*' : this.find(part, name, path).slice(part.length + 1));
    return Object.fromEntries(Object.entries(items).map(([role, own]) => {
      const at = `rights.${role}`;
      if (!isObj(own)) return [role, own];
      return [this.find('roles', role, at).slice('roles.'.length), Object.fromEntries(Object.entries(own).map(([part, list]) => {
        if (!isObj(list) || !getPart(part)) return [part, list];
        return [part, Object.fromEntries(Object.entries(list).map(([name, x]) => {
          const key = keyOf(part, name, `${at}.${part}`);
          if (part !== 'bases' || !isObj(x)) return [key, x];
          const mapped = (v: unknown) => (Array.isArray(v) ? v.map((f) => this.field(`bases.${key}`, f, `${at}.bases.${key}`)) : v);
          return [key, { ...x, ...(x.hidden ? { hidden: mapped(x.hidden) } : {}), ...(x.readonly ? { readonly: mapped(x.readonly) } : {}) }];
        }))];
      }))];
    }));
  }
  /** Поля базы по названиям: { «Цена»: { type: "money" } }. Меняет value на месте. */
  private baseFields(value: Obj, base: string): void {
    if (!isObj(value.fields)) return;
    const known = this.fieldsOf(`bases.${base}`) ?? [];
    const keys = new Map<string, string>();
    value.fields = Object.fromEntries(Object.entries(value.fields).map(([name, f]) => {
      const old = known.find((x) => x.id === name) ?? known.find((x) => low(x.name) === low(name));
      const key = old?.id ?? (KEY.test(name) ? name : (this.keys.get(`bases.${base}|${name}`) ?? slug(name)));
      keys.set(low(name), key);
      if (isObj(f) && typeof f.name === 'string') keys.set(low(f.name), key);
      if (!isObj(f)) return [key, f];
      const options = Array.isArray(f.options) ? { options: optionsOf(f.options, old?.options) } : {};
      const near = Object.fromEntries((['currencyField', 'urlField'] as const).flatMap((k) => (typeof f[k] === 'string' && f[k] ? [[k, low(f[k])]] : [])));
      const type = typeof f.type === 'string' ? { type: typeOf(f.type) ?? f.type } : {};
      const at = `bases.${base}.fields.${key}`;
      const kind = (type.type ?? old?.type) as FieldType | undefined;
      const to = typeof f.base === 'string' && f.base ? { base: this.find('bases', f.base, `${at}.base`) } : {};
      const linked = kind === 'link' && f.where ? (to.base ?? old?.linkBaseId) : undefined;
      const people = f.people ? { people: this.people(f.people, `${at}.people`) } : {};
      // В форме процесса то же самое называется default.
      const { default: usual, ...rest } = f as Obj;
      const given = f.initial ?? (kind && mayInitial({ type: kind }) ? usual : undefined);
      const about = { ...old, ...options, name: f.name ?? name, type: kind } as FieldDef;
      const initial = given === undefined ? (usual === undefined ? {} : { default: usual }) : { initial: this.initial(given, about, `${at}.initial`) };
      return [key, { ...(old || f.name || key === name ? {} : { name }), ...rest, ...type, ...to, ...options, ...near, ...people, ...initial, ...(linked ? { where: this.choice(f.where, `${at}.where`, linked, this.fields(`bases.${base}`)) } : {}) }];
    }));
    const pick = (name: unknown) => (typeof name === 'string' ? (keys.get(low(name)) ?? known.find((x) => x.id === name || low(x.name) === low(name))?.id ?? name) : name);
    for (const f of Object.values(value.fields as Obj)) for (const k of ['currencyField', 'urlField']) if (isObj(f) && f[k]) f[k] = pick(f[k]);
    if (value.title) value.title = pick(value.title);
  }
  /** Начальное значение: today, now, me и my.team узнаются по слову, остальное постоянное. */
  private initial(v: unknown, f: FieldDef, path: string): unknown {
    if (v === null || (isObj(v) && 'ref' in v)) return v;
    if (typeof v === 'string' && Object.hasOwn(INITIAL, v) && ['date', 'datetime', 'user', 'team'].includes(f.type)) return { ref: v };
    return { value: this.option(f, isObj(v) && 'value' in v ? v.value : v, path) };
  }
  private refs(v: unknown, path: string): unknown {
    if (Array.isArray(v)) return v.map((x, i) => this.refs(x, `${path}[${i}]`));
    if (isObj(v)) return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, this.refs(x, `${path}.${k}`)]));
    if (typeof v !== 'string') return v;
    const m = /^([a-zA-Z]+)\.([^.\s{}][^.{}]{0,80})$/.exec(v);
    if (!m || !getPart(m[1]) || getPart(m[1])!.single) return v;
    const list = this.things(m[1]);
    return list.some((x) => x.key === m[2]) ? v : this.find(m[1], v, path);
  }
}
