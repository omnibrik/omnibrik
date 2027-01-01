// Описание процесса ↔ документ: id объектов становятся адресами, id полей баз ключами, суммы пишутся в основных единицах.
// Людей, строк баз, файлов и ключей доступа в документе нет: на их месте стоит HIDDEN, при применении туда вернётся то, что уже есть в системе.
import { AsyncLocalStorage } from 'node:async_hooks';
import { HIDDEN, isObj, type Obj } from '@crm/shared/config/doc';
import { MINE } from '@crm/shared/choose';
import { isGroup, kindOf, type Condition, type FieldDef, type Filter, type Json, type PeopleRule } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { mainCurrency, toMajor, toMinor } from '@crm/shared/money';
import { secretKey } from '@crm/shared/hook';
import { type Executor, type FormField, type Guide, type HookStart, type Operand, type ProcessDef, type Step } from '@crm/shared/process';
import { sameSlot, type SlotRules, type StayRules } from '@crm/shared/slots';
import type { FieldSight, Viewer } from '@crm/shared/sight';
import { allSteps, filterBaseId, requestFields, startBaseId, withBranches } from '@crm/shared/tree';
import { ROLE_OF } from '@crm/shared/values';

/** В какую сторону переводим. */
export type Side = 'doc' | 'system';

export interface DefWorld {
  side: Side;
  /** id ↔ адрес. null: такого объекта нет. */
  object: (part: string, value: string) => string | null;
  /** Поля базы, как они называются на той стороне, откуда переводим. */
  base: (value: string) => FieldDef[] | undefined;
  /** id поля ↔ ключ. */
  field: (base: string, id: string) => string;
  /** Входы и результаты системного действия. */
  action: (id: string) => { inputs: FieldDef[]; template?: string } | undefined;
  accountCurrency: (value: string) => string | undefined;
  /** Вариант списка на другой стороне. Нужен каталогу процессов: у компании свой список с такими же подписями, но другими ключами. */
  option?: (field: FieldDef, value: Json) => Json;
}

/**
 * Между рабочей системой и её пробной копией сотрудники переносятся: в обеих у них одни номера. Внутри keepPeople они остаются в документе адресами вида users.u0195….
 * В остальных документах людей нет.
 */
const people = new AsyncLocalStorage<boolean>();
export const keepPeople = <T>(fn: () => Promise<T>): Promise<T> => people.run(true, fn);
export const PERSON = /\busers\.u([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})\b/g;
/** Документ с сотрудниками сравнивают тоже с сотрудниками, иначе каждый показался бы изменением. */
export const samePeople = <T>(doc: unknown, fn: () => Promise<T>): Promise<T> => (JSON.stringify(doc)?.search(PERSON) >= 0 ? keepPeople(fn) : fn());
export function person(value: string, side: Side): string {
  if (side === 'system') return value.replace(PERSON, '$1-$2-$3-$4-$5') === value ? HIDDEN : value.replace(PERSON, '$1-$2-$3-$4-$5');
  return people.getStore() && UUID.test(value) ? `users.u${value.replaceAll('-', '')}` : HIDDEN;
}

/** Куда ведёт значение текстового поля, которое выбирают из справочника. */
const PICK: Record<string, string> = { role: 'roles', account: 'accounts', category: 'categories', project: 'projects', rateSet: 'rateSets', kind: 'kinds', base: 'bases', process: 'processes', company: 'companies', grade: 'grades', chat: 'telegramGroups' };

/** Постоянное значение поля. */
export function typed(field: FieldDef, value: Json, side: Side, object: DefWorld['object']): Json {
  if (value === null || value === '' || value === HIDDEN) return value;
  if (Array.isArray(value) && field.type !== 'link' && field.type !== 'file') return value.map((v) => typed(field, v, side, object));
  const type = kindOf(field);
  if (type === 'money' && typeof value === 'number') {
    const code = field.currency ?? mainCurrency();
    return side === 'doc' ? toMajor(value, code) : toMinor(value, code);
  }
  if (type === 'user' && typeof value === 'string') return person(value, side);
  if (type === 'user' || type === 'link' || type === 'file') return HIDDEN;
  if (type === 'team' && typeof value === 'string') return object('teams', value) ?? HIDDEN;
  if (field.pick && typeof value === 'string') return object(PICK[field.pick], value) ?? HIDDEN;
  return value;
}

export function mapDef(def: ProcessDef, w: DefWorld): ProcessDef {
  const forms = new Map(requestFields(def).map((f) => [f.id, f]));
  const steps = new Map(allSteps(def.steps).map((s) => [s.id, s]));
  const startBase = startBaseId(def);
  const inBase = (base: string | null | undefined, id: string) => (base ? w.base(base)?.find((f) => f.id === id) : undefined);

  /** Поле, на которое указывает ссылка, и её перевод. Глубже одной связи ссылки не бывают. */
  const follow = (ref: string): { ref: string; field?: FieldDef } => {
    const [head, a, b, ...rest] = ref.split('.');
    if (rest.length) return { ref };
    if (head === 'data') {
      const f = forms.get(a);
      return b && f?.linkBaseId ? { ref: `data.${a}.${w.field(f.linkBaseId, b)}`, field: inBase(f.linkBaseId, b) } : { ref, field: b === ROLE_OF.id ? ROLE_OF : b ? undefined : f };
    }
    if (head === 'row' && startBase && a) {
      const f = inBase(startBase, a);
      const own = `row.${w.field(startBase, a)}`;
      return b && f?.linkBaseId ? { ref: `${own}.${w.field(f.linkBaseId, b)}`, field: inBase(f.linkBaseId, b) } : { ref: b ? `${own}.${b}` : own, field: b === ROLE_OF.id ? ROLE_OF : b ? undefined : f };
    }
    if (head === 'step' && b) {
      const s = steps.get(a);
      if ((s?.kind === 'record' || s?.kind === 'each' || s?.kind === 'issue') && s.baseId) return { ref: `step.${a}.${w.field(s.baseId, b)}`, field: inBase(s.baseId, b) };
    }
    return { ref };
  };
  const ref = (r: string) => follow(r).ref;
  const expr = (t: string) => t.replace(/\{([^{}]+)\}/g, (_, r: string) => `{${ref(r.trim())}}`);
  const text = (t: string) => t.replace(/\{\{([^{}]+)\}\}/g, (_, r: string) => `{{${ref(r.trim())}}}`);
  const object = <T extends string | null | undefined>(part: string, v: T): T | string => (v && v !== HIDDEN ? (w.object(part, v) ?? HIDDEN) : v);
  const value = (f: FieldDef | undefined, v: Json) => (f ? typed(f, w.option ? w.option(f, v) : v, w.side, w.object) : v);

  const operand = <T extends Operand | null | undefined>(o: T, f?: FieldDef): T => {
    if (!o) return o;
    if ('value' in o) return { ...o, value: value(f, o.value) };
    if ('ref' in o) return { ...o, ref: ref(o.ref) };
    return { ...o, expr: expr(o.expr) };
  };
  const condition = (c: Condition, f: FieldDef | undefined, field: string): Condition => ({
    ...c, field,
    ...(c.value === undefined ? {} : { value: isObj(c.value) && typeof c.value.ref === 'string' ? { ref: ref(c.value.ref) } : value(f, c.value as Json) }),
  });
  /** Условие по полям базы. Без базы: по ссылкам на значения заявки. */
  const filter = (f: Filter, base?: string | null): Filter => ({
    ...f,
    items: f.items.map((x) => {
      if (isGroup(x)) return filter(x, base);
      if (base === undefined) {
        const to = follow(x.field);
        return condition(x, to.field, to.ref);
      }
      return condition(x, inBase(base, x.field), base ? w.field(base, x.field) : x.field);
    }),
  });
  /** Условие поля формы: соседние поля в нём названы своими id, они в документе те же. */
  const near = (f: Filter): Filter => ({ ...f, items: f.items.map((x) => (isGroup(x) ? near(x) : condition(x, forms.get(x.field), x.field))) });
  const field = (f: FormField): FormField => ({
    ...f, ...(f.linkBaseId ? { linkBaseId: object('bases', f.linkBaseId) } : {}), ...(f.expr ? { expr: expr(f.expr) } : {}), ...(f.default ? { default: operand(f.default, f) } : {}),
    ...(f.showWhen ? { showWhen: near(f.showWhen) } : {}), ...(f.requiredWhen ? { requiredWhen: near(f.requiredWhen) } : {}), ...(f.slot ? { slot: slot(f.slot) } : {}), ...(f.stay ? { stay: stay(f.stay) } : {}),
    ...(f.outside ? { outside: { ...f.outside, show: f.outside.show.map((x) => (f.linkBaseId ? w.field(f.linkBaseId, x) : x)) } } : {}), ...(f.see ? { see: sight(f.see) } : {}),
    ...(f.where ? { where: filter(f.where, f.linkBaseId ?? null) } : {}), ...(f.people ? { people: folk(f.people) } : {}),
  });
  /** Роль, которой в системе нет, не снимает ограничения: на её месте останется HIDDEN, и проверка публикации попросит выбрать другую. */
  const folk = (p: PeopleRule): PeopleRule => ({ ...p, ...(p.roles ? { roles: p.roles.map((r) => object('roles', r)) } : {}), ...(p.team && p.team !== MINE ? { team: object('teams', p.team) } : {}) });
  /** Участник роли записан адресом: role:roles.lead. Роль, которой нет, из правила уходит, и её людям достаётся то же, что остальным. */
  const viewers = (list: Viewer[]): Viewer[] => list.flatMap((v) => {
    if (!v.startsWith('role:')) return [v];
    const role = object('roles', v.slice(5));
    return role === HIDDEN ? [] : [`role:${role}` as Viewer];
  });
  const sight = (s: FieldSight): FieldSight => ({ ...s, who: s.who.flatMap((x) => viewers([x.who]).map((who) => ({ ...x, who }))), ...(s.opens ? { opens: viewers(s.opens) } : {}) });
  const view = (s: { view?: string[] }) => (s.view ? { view: s.view.map(ref) } : {});
  const source = (s: { same?: string }) => {
    const from = s.same ? sameSlot(s.same) : null;
    return from ? { same: `${object('bases', from.baseId)}.${w.field(from.baseId, from.fieldId)}` } : {};
  };
  const stay = (s: StayRules): StayRules => ({ ...s, ...source(s), ...(s.where && s.by ? { where: filter(s.where, forms.get(s.by)?.linkBaseId ?? null) } : {}) });
  const slot = (s: SlotRules): SlotRules => {
    const offers = s.service ? forms.get(s.service)?.linkBaseId : undefined;
    const there = (id: string) => (offers ? w.field(offers, id) : id);
    return {
      ...s, ...source(s), ...(s.serviceMinutes ? { serviceMinutes: there(s.serviceMinutes) } : {}), ...(s.serviceWho ? { serviceWho: s.serviceWho.map(there) } : {}), ...(s.roles ? { roles: roles(s.roles) } : {}), ...(s.team ? { team: object('teams', s.team) } : {}),
      ...(s.where && s.by ? { where: filter(s.where, forms.get(s.by)?.linkBaseId ?? null) } : {}),
    };
  };
  const rates = <T extends { setId: string | null } | null | undefined>(r: T): T => (r ? { ...r, setId: object('rateSets', r.setId) } : r);
  const named = (base: string | null, id: string) => (base && inBase(base, id) ? w.field(base, id) : id);
  const who = <T extends Executor | null>(e: T): T => {
    if (e?.kind === 'role') return { ...e, roleId: object('roles', e.roleId), team: e.team === 'any' || e.team === 'request' ? e.team : object('teams', e.team) };
    if (e?.kind === 'user') return { ...e, userId: e.userId && person(e.userId, w.side) };
    if (e?.kind === 'lead' && e.of) return { ...e, of: ref(e.of) };
    if (e?.kind === 'ref') return { ...e, ref: ref(e.ref), ...(e.otherwise ? { otherwise: who(e.otherwise) } : {}) };
    return e;
  };
  /** База, на строку которой указывает ссылка. */
  const linked = (r: string): string | null | undefined => {
    const [head, a, b] = r.split('.');
    const s = head === 'step' && b === 'rowId' ? steps.get(a) : undefined;
    return s && 'baseId' in s ? s.baseId : follow(r).field?.linkBaseId;
  };
  const roles = (list: string[]) => list.map((r) => object('roles', r)).filter((r) => r !== HIDDEN);
  const amount = (currency: string | undefined): FieldDef => ({ id: 'amount', name: tr('Сумма'), type: 'money', currency });
  const fixed = (o: Operand | null | undefined) => (o && 'value' in o && typeof o.value === 'string' ? o.value : undefined);

  /** Шаг, которого эта версия настройки не знает подробно: переводит значения и ссылки по общим для всех шагов именам. */
  const plain = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(plain);
    if (!isObj(v)) return v;
    if (typeof v.type === 'string' && typeof v.name === 'string' && typeof v.id === 'string') return field(v as unknown as FormField);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => {
      if (k === 'ref' && typeof x === 'string') return [k, ref(x)];
      if (k === 'expr' && typeof x === 'string') return [k, expr(x)];
      if (k === 'who') return [k, who(x as Executor | null)];
      const part = ({ baseId: 'bases', roleId: 'roles', processId: 'processes', categoryId: 'categories', accountId: 'accounts', rateSetId: 'rateSets', calculatorId: 'calculators' } as Record<string, string>)[k];
      return [k, part && typeof x === 'string' ? object(part, x) : plain(x)];
    }));
  };

  const guide = <T extends Guide | undefined>(g: T): T => (g ? { ...g, blocks: g.blocks.map((b) => (b.kind === 'article' ? { ...b, articleId: b.articleId && object('articles', b.articleId) } : b)) } : g);
  const step = (s: Step): Step => withBranches({ ...own(s), ...(s.guide ? { guide: guide(s.guide) } : {}) }, (b) => ({ ...b, rule: b.rule && filter(b.rule), ...(b.share ? { share: operand(b.share) } : {}), steps: b.steps.map(step) }));
  const own = (s: Step): Step => {
    switch (s.kind) {
      case 'task':
      case 'approval':
        return { ...s, who: who(s.who), action: text(s.action), form: s.form.map(field), watchers: roles(s.watchers), ...view(s), ...('reveal' in s && s.reveal ? { reveal: s.reveal.map(ref) } : {}), ...('due' in s && isObj(s.due) && typeof (s.due as Obj).ref === 'string' ? { due: { ...s.due, ref: ref((s.due as Obj).ref as string) } as never } : {}) };
      case 'issue':
        return {
          ...s, baseId: object('bases', s.baseId), filter: filter(s.filter, s.baseId), who: who(s.who), scope: s.scope.map((x) => (x.includes('.') ? ref(x) : x)),
          order: s.baseId && inBase(s.baseId, s.order) ? w.field(s.baseId, s.order) : s.order, editable: s.editable.map((x) => (s.baseId ? w.field(s.baseId, x) : x)), ...(s.see ? { see: s.see.map((x) => ({ ...x, field: s.baseId ? w.field(s.baseId, x.field) : x.field })) } : {}),
        };
      case 'record':
        return {
          ...s, baseId: object('bases', s.baseId), filter: filter(s.filter, s.baseId), target: s.target.startsWith('ref:') ? `ref:${ref(s.target.slice(4))}` : s.target,
          set: s.set.map((x) => ({ ...x, fieldId: s.baseId ? w.field(s.baseId, x.fieldId) : x.fieldId, value: operand(x.value, inBase(s.baseId, x.fieldId)), ...(x.min ? { min: operand(x.min, inBase(s.baseId, x.fieldId)) } : {}) })),
          ...(s.owner ? { owner: who(s.owner) } : {}),
        };
      case 'each':
        return { ...s, baseId: object('bases', s.baseId), filter: filter(s.filter, s.baseId), order: named(s.baseId, s.order), sum: s.sum && ref(s.sum), ...(s.rates ? { rates: rates(s.rates) } : {}) };
      case 'total':
        return {
          ...s, baseId: object('bases', s.baseId), filter: filter(s.filter, s.baseId), of: s.of && named(s.baseId, s.of), ...(s.order ? { order: named(s.baseId, s.order) } : {}), ...(s.rates ? { rates: rates(s.rates) } : {}), field: field(s.field),
        };
      case 'answer':
        return { ...s, accept: s.accept.map((x) => (isObj(x.value) && typeof x.value.ref === 'string' ? { ...x, value: { ref: ref(x.value.ref) } } : x)), save: s.save.map((x) => ({ ...x, field: field(x.field) })) };
      case 'money':
        return {
          ...s, categoryId: object('categories', s.categoryId), accountId: object('accounts', s.accountId), ...(s.rateSetId === undefined ? {} : { rateSetId: object('rateSets', s.rateSetId) }), who: who(s.who), comment: text(s.comment),
          amount: operand(s.amount, amount(fixed(s.currency) ?? (s.accountId && s.op !== 'accrual' && !s.currency ? w.accountCurrency(s.accountId) : undefined))), ...(s.currency === undefined ? {} : { currency: operand(s.currency) }), ...(s.day === undefined ? {} : { day: operand(s.day) }),
        };
      case 'calc':
        return { ...s, field: field(s.field), expr: expr(s.expr) };
      case 'convert':
        return {
          ...s, amount: operand(s.amount, amount(fixed(s.from))), from: operand(s.from), to: operand(s.to), field: field(s.field), rateField: s.rateField && field(s.rateField),
          rate: s.rate.kind === 'set' ? { ...s.rate, setId: object('rateSets', s.rate.setId) } : { ...s.rate, value: operand(s.rate.value) },
        };
      case 'http':
        return {
          ...s, url: text(w.side === 'doc' ? redact(s.url) : s.url), body: text(w.side === 'doc' ? redact(s.body) : s.body), save: s.save.map((x) => ({ ...x, field: field(x.field) })),
          headers: s.headers.map((h) => ({ ...h, value: text(w.side === 'doc' ? redactHeader(h) : h.value) })),
        };
      case 'tool':
        return {
          ...s, connectionId: object('connections', s.connectionId), save: s.save.map((x) => ({ ...x, field: field(x.field) })),
          inputs: s.inputs.map((x) => ('text' in x ? { ...x, text: text(w.side === 'doc' ? redact(x.text) : x.text) } : { ...x, value: operand(x.value) })),
        };
      case 'ai':
        return {
          ...s, task: text(s.task), give: s.give.map(ref), fill: s.fill.map(field), who: who(s.who), watchers: roles(s.watchers), ...view(s), ...(isObj(s.due) && typeof (s.due as Obj).ref === 'string' ? { due: { ref: ref((s.due as Obj).ref as string) } } : {}),
        };
      case 'wait':
        return {
          ...s, until: s.until && ref(s.until), filter: filter(s.filter, filterBaseId(def, s)), ...(s.baseId ? { baseId: object('bases', s.baseId) } : {}), ...(s.target?.startsWith('ref:') ? { target: `ref:${ref(s.target.slice(4))}` } : {}),
        };
      case 'notify':
        return { ...s, who: who(s.who), text: text(s.text) };
      case 'message':
        return { ...s, ...(s.to ? { to: ref(s.to) } : {}), text: text(s.text), ...(s.template ? { template: { ...s.template, values: s.template.values.map(text) } } : {}), ...(s.reveal ? { reveal: s.reveal.map(ref) } : {}), files: s.files.map(ref), reply: s.reply && field(s.reply) };
      case 'mail':
        return { ...s, mailboxId: object('mailboxes', s.mailboxId), to: operand(s.to), subject: text(s.subject), text: text(s.text), ...(s.reveal ? { reveal: s.reveal.map(ref) } : {}), files: s.files.map(ref) };
      case 'paper':
        return {
          ...s, paperId: object('papers', s.paperId), row: s.row && ref(s.row), field: s.field && field(s.field), ...(s.rowField ? { rowField: named((s.row ? linked(s.row) : startBase) ?? null, s.rowField) } : {}),
          ...(s.consent ? { consent: { ...s.consent, to: operand(s.consent.to) } } : {}),
        };
      case 'subprocess':
        return { ...s, processId: object('processes', s.processId), inputs: s.inputs.map((x) => ({ ...x, value: operand(x.value) })) };
      case 'action': {
        const info = w.action(s.action);
        return { ...s, inputs: Object.fromEntries(Object.entries(s.inputs).map(([k, v]) => [k, k === info?.template && v && 'value' in v && typeof v.value === 'string' ? { value: text(v.value) } : operand(v, info?.inputs.find((f) => f.id === k))])) };
      }
      case 'calculator': {
        // Номер версии калькулятора у каждой системы свой: его поставит публикация.
        const { version, ...own } = s;
        return { ...(plain(own) as typeof s), action: text(s.action), watchers: roles(s.watchers), ...view(s), ...(w.side === 'system' && version ? { version } : {}) };
      }
      case 'condition':
      case 'parallel':
      case 'goto':
      case 'end':
        return s;
      default:
        return plain(s) as Step;
    }
  };
  /** «Из другого сервиса»: в новых строках базы поля названы ключами. Пути и условия принадлежат чужому сервису и не меняются. */
  const hook = (s: HookStart): HookStart => ({
    ...s, ...(s.accept ? { accept: s.accept.map((x) => (w.side === 'doc' && x.value !== undefined && secretKey(x.path.split('.').at(-1)!) ? { ...x, value: HIDDEN } : x)) } : {}),
    ...(s.take ? { take: s.take.map((t) => {
      const base = t.rows && forms.get(t.field)?.linkBaseId;
      return base ? { ...t, rows: { set: t.rows!.set.map((x) => ({ ...x, field: w.field(base, x.field) })), ...(t.rows!.key ? { key: w.field(base, t.rows!.key) } : {}) } } : t;
    }) } : {}),
  });
  const start = def.start.kind === 'row' ? { ...def.start, baseId: object('bases', def.start.baseId), filter: filter(def.start.filter, def.start.baseId) } : def.start.kind === 'client' ? { ...def.start, baseId: object('bases', def.start.baseId) }
    : def.start.kind === 'mail' ? { ...def.start, mailboxId: object('mailboxes', def.start.mailboxId), filter: filter(def.start.filter), baseId: object('bases', def.start.baseId) }
    : def.start.kind === 'date' ? { ...def.start, baseId: object('bases', def.start.baseId), field: named(def.start.baseId, def.start.field), filter: filter(def.start.filter, def.start.baseId) } : def.start.kind === 'webhook' ? hook(def.start) : def.start;
  const out: ProcessDef = {
    ...def, start, form: def.form.map(field), title: text(def.title), steps: def.steps.map(step), ...(def.guide ? { guide: guide(def.guide) } : {}),
    teams: def.teams && def.teams.map((t) => object('teams', t)).filter((t) => t !== HIDDEN),
  };
  // Пути и условия чужого сервиса не называют ни наших людей, ни строк, а номер в них бывает такого же вида.
  return w.side === 'doc' ? { ...(noIds(out) as ProcessDef), ...(start.kind === 'webhook' ? { start } : {}) } : out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** Последняя сетка: id, который не удалось назвать, в чужой системе ничего не значит, а здесь мог бы указать на человека или строку. */
const noIds = (v: unknown): unknown =>
  typeof v === 'string' ? (UUID.test(v) ? HIDDEN : v) : Array.isArray(v) ? v.map(noIds) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, noIds(x)])) : v;

// ——— Ключи доступа, вписанные прямо в запрос ———

const SECRET_NAME = /auth|key|token|secret|cookie|pass|sign|credential/i;
/** Длинная строка из букв и цифр вперемешку похожа на ключ. */
const LONG = /(?<!\w)(?=\w*\d)(?=\w*[a-zA-Z])\w{20,}/g;
export const redact = (t: string): string =>
  t.replace(/\d{6,}:[\w-]{20,}/g, HIDDEN) // токен бота Телеграма
    .replace(/(:\/\/)[^/@\s{}]+@/g, `$1${HIDDEN}@`)
    .replace(/([?&]([^=&\s]+)=)([^&\s{]+)/g, (all, head: string, name: string) => (SECRET_NAME.test(name) ? head + HIDDEN : all))
    .replace(/("([^"]+)"\s*:\s*)"([^"{]+)"/g, (all, head: string, name: string) => (SECRET_NAME.test(name) ? `${head}"${HIDDEN}"` : all))
    .split(/(\{\{[^{}]*\}\})/).map((x, i) => (i % 2 ? x : x.replace(LONG, HIDDEN))).join('');
export const redactHeader = (h: { name: string; value: string }) => (h.value && SECRET_NAME.test(h.name) && !/^\s*(\w+\s+)?\{\{[^{}]+\}\}\s*$/.test(h.value) ? HIDDEN : redact(h.value));

// ——— Возврат скрытого ———

/** Соседи по списку узнаются по этим свойствам, а не по месту. */
const IDS = ['id', 'fieldId', 'name', 'path', 'key', 'field'];
const label = (v: unknown) => (isObj(v) ? IDS.map((k) => v[k]).find((x) => typeof x === 'string') : undefined);

/** Ставит на место скрытого то, что сейчас в системе. lost: сколько мест заполнить нечем. */
export function restoreHidden(next: ProcessDef, current: ProcessDef | null): { def: ProcessDef; lost: number } {
  let lost = 0;
  const old = new Map(current ? allSteps(current.steps).map((s) => [s.id, s]) : []);
  const fill = (v: unknown, was: unknown): unknown => {
    if (typeof v === 'string' && v.includes(HIDDEN)) {
      if (v === HIDDEN) return was === undefined || was === HIDDEN ? HIDDEN : was;
      return typeof was === 'string' && redact(was) === v ? was : v;
    }
    if (Array.isArray(v)) {
      const list = Array.isArray(was) ? was : [];
      return v.map((x, i) => fill(x, label(x) === undefined ? list[i] : list.find((y) => label(y) === label(x))));
    }
    if (!isObj(v)) return v;
    const from = typeof v.kind === 'string' && typeof v.id === 'string' ? old.get(v.id) : was;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, isObj(from) ? from[k] : undefined)]));
  };
  /** Что осталось скрытым, становится незаполненным: дальше об этом скажет проверка процесса. */
  const clear = (v: unknown, key = ''): unknown => {
    // В тексте кода точки могут стоять намеренно: ими скрывают часть номера.
    if (key === 'code' && typeof v === 'string' && v !== HIDDEN) return v;
    if (typeof v === 'string' && v.includes(HIDDEN)) {
      lost++;
      return v !== HIDDEN ? v.replaceAll(HIDDEN, '') : key === 'userId' || key === 'header' || key === 'code' ? '' : null;
    }
    if (Array.isArray(v)) return v.map((x) => clear(x, key === 'headers' ? 'header' : '')).filter((x) => x !== null);
    if (!isObj(v)) return v;
    const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clear(x, key === 'header' ? 'header' : k)]));
    if (out.kind === 'role' && (out.roleId === null || out.team === null)) return null;
    if ('op' in out && 'field' in out && out.value === null && v.value !== null) delete out.value;
    if ('linkBaseId' in out && out.linkBaseId === null) delete out.linkBaseId;
    return out;
  };
  const filled = fill(next, current) as ProcessDef;
  return { def: clear(filled) as ProcessDef, lost };
}
