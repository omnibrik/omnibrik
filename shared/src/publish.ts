// Полная проверка перед публикацией: значения нужного типа, настройки шагов и права автора.
// Конструктор показывает эти замечания сразу, сервер без них не публикует.
import { mayChoose } from './choices.ts';
import { isOpenLink, leaksOutside, mayShowOutside, outerTitle } from './choose.ts';
import { codeMark, codeSteps } from './code.ts';
import { aiRefs, bringsAnswer, guarded, moves, NEEDS_PERSON, unconfirmed, unseenByPerson } from './ai.ts';
import { live, tr } from './i18n.ts';
import { paidTwice } from './motivation.ts';
import { conditionReady, hopeless, isCovered, isDyn, isEmpty, isGroup, kindOf, MAX_SOON, OPS, ownerFieldOf, parseValue, soonDays, sumStored, SYSTEM_FIELDS, type Condition, type FieldDef, type Filter, type Json, type RowData } from './fields.ts';
import { textRefs, type FormField, type Operand, type ProcessDef, type Step } from './process.ts';
import { baseGrant, can, seesSource, type Access, type Cap } from './rights.ts';
import { clientShow, seeOf, settled } from './sight.ts';
import { sightIssues, type SightWorld } from './sight-check.ts';
import { allSteps, branchesOf, fieldsOfStep, filterBaseId, outsideFields, peopleOf, requestFields, startBaseId, withBranches } from './tree.ts';
import { validate, type Issue, type World } from './validate.ts';
import { exprRefs } from './expr.ts';
import { bookedWith } from './slots.ts';
import { processValues, valueMap } from './values.ts';

export interface PublishWorld extends World {
  /** Кто публикует. */
  access: Access;
  /** Форма запуска опубликованного процесса. */
  form: (processId: string) => FormField[] | undefined;
  /** Может ли автор сам запустить этот процесс. */
  mayStart: (processId: string) => boolean;
  processName: (processId: string) => string;
  baseName: (baseId: string) => string;
  /** Каким полем называют строки базы. Нет: первым. */
  titleField?: (baseId: string) => string | null | undefined;
  /** undefined: право знает только сервер, он и проверит. */
  actionCap: (action: string) => Cap | undefined;
  accountCurrency: (accountId: string) => string | undefined;
  /** Кто работает в компании и где берут значения процесса. Нет: предупреждений о том, сколько людей увидят поле, не будет. */
  sight?: SightWorld;
  /** Работающая версия процесса; null: его ещё не публиковали. undefined: её знает только сервер, он и сравнит код. */
  live?: ProcessDef | null;
}
/** Шаг для поиска ссылок: текст кода обращается к своим переменным, а не к заявке. */
const refsOnly = (s: Step): Step => ({ ...(s.kind === 'code' ? { ...s, code: '' } : s), guide: undefined });
/** Настройки самого шага: вложенные в ветки шаги проверяются отдельно. */
const ownPart = (s: Step): unknown => {
  const rules = branchesOf(s).map((b) => [b.rule, b.share]);
  return s.kind === 'condition' || s.kind === 'parallel' ? rules : [{ ...refsOnly(s), branches: undefined }, rules];
};

const AMOUNT: FieldDef = live({ id: 'amount', name: 'Сумма', type: 'money' });
const CURRENCY: FieldDef = live({ id: 'currency', name: 'Валюта', type: 'currency' });
const RATE: FieldDef = live({ id: 'rate', name: 'Курс', type: 'number' });
const DAY: FieldDef = live({ id: 'day', name: 'День операции', type: 'date' });
const SHARE: FieldDef = live({ id: 'share', name: 'Доля', type: 'number' });
/** Постоянное значение настройки; undefined, если оно станет известно только в заявке. */
const constant = (o: Operand | null | undefined): Json | undefined => (o && 'value' in o ? o.value : undefined);
const typeOf = kindOf;

/**
 * Приводит набранные значения к виду для хранения («1 500» в условии по сумме станет числом).
 * Что привести не удалось, остаётся как есть и попадает в замечания.
 */
export function tidyDef(def: ProcessDef, world: Pick<PublishWorld, 'base' | 'action' | 'form' | 'accountCurrency'>): { def: ProcessDef; issues: Issue[] } {
  const issues: Issue[] = [];
  const values = valueMap(processValues(def, world));
  const add = (stepId: string, text: string, warn = false) => {
    if (!issues.some((i) => i.stepId === stepId && i.text === text)) issues.push({ stepId, text, ...(warn ? { warn } : {}) });
  };

  /** near: соседние значения, из них берётся валюта суммы. unsure: валюту знает только заявка, поэтому сумму переведёт движок. */
  const typed = (id: string, field: FieldDef, raw: Json, near?: RowData, unsure = false): Json => {
    const type = typeOf(field);
    if (isEmpty(raw) || type === 'link' || type === 'file' || type === 'bool') return raw;
    const r = parseValue({ ...field, type }, raw, near);
    if (r.ok) return type === 'money' && unsure ? raw : (r.value ?? raw);
    add(id, type === 'list' || type === 'multi' ? tr('Выбранного варианта поля «{name}» больше нет', { name: field.name }) : tr('Поле «{name}»: {error}', { name: field.name, error: r.error.toLowerCase() }));
    return raw;
  };
  const operand = <T extends Operand | null | undefined>(id: string, field: FieldDef | undefined, o: T, near?: RowData, unsure?: boolean): T =>
    field && o && 'value' in o ? ({ value: typed(id, field, o.value, near, unsure) } as T) : o;
  /** Набор значений полей: валюта суммы может лежать в соседнем значении. */
  const group = <T extends Operand | undefined>(id: string, list: [string, T][], find: (id: string) => FieldDef | undefined): T[] => {
    const near = Object.fromEntries(list.flatMap(([k, o]) => (isEmpty(constant(o)) ? [] : [[k, constant(o)!]])));
    return list.map(([k, o]) => {
      const f = find(k);
      return operand(id, f, o, near, !!f?.currencyField && !(f.currencyField in near));
    });
  };
  const condition = (id: string, c: Condition, find: (id: string) => FieldDef | undefined, beside: Filter): Condition => {
    const field = find(c.field);
    // Заявки идут и с таким условием, поэтому это предупреждение: прежний процесс можно публиковать, как и раньше.
    if (field && hopeless(field, c.op)) add(id, tr('Поле «{name}» нельзя сравнивать так: «{op}». Условие никогда не выполнится, выберите в нём другое сравнение', { name: field.name, op: OPS[c.op] }), true);
    if (!field || !conditionReady(c) || c.value === undefined || isDyn(c.value)) return c;
    const type = typeOf(field);
    if (c.op === 'has' && type !== 'multi') return c;
    if (c.op === 'soon') {
      const days = soonDays(c.value);
      if (days === null) add(id, tr('Поле «{name}»: напишите, сколько дней считать ближайшими, от 0 до {n}', { name: field.name, n: MAX_SOON }));
      return { ...c, value: days ?? c.value };
    }
    if (c.op === 'in' || type === 'multi') {
      (Array.isArray(c.value) ? c.value : [c.value]).forEach((x) => typed(id, { ...field, type: type === 'multi' ? 'list' : type }, x));
      return c;
    }
    const sum = sumStored(beside, c, field);
    return { ...c, value: sum ?? typed(id, field, c.value) };
  };
  const filter = (id: string, f: Filter, find: (id: string) => FieldDef | undefined): Filter => ({
    ...f, items: f.items.map((x) => (isGroup(x) ? filter(id, x, find) : condition(id, x, find, f))),
  });
  const inBase = (baseId: string | null) => {
    const list = [...SYSTEM_FIELDS, ...((baseId && world.base(baseId)) || [])];
    return (id: string) => list.find((f) => f.id === id);
  };
  const all = requestFields(def);
  const ownField = (id: string) => all.find((f) => f.id === id);
  const form = (id: string, list: FormField[]) => {
    const defaults = group(id, list.map((f) => [f.id, f.default]), (x) => list.find((f) => f.id === x));
    return list.map((f, i) => ({
      ...f, ...(f.default ? { default: defaults[i] } : {}),
      ...(f.showWhen ? { showWhen: filter(id, f.showWhen, ownField) } : {}), ...(f.requiredWhen ? { requiredWhen: filter(id, f.requiredWhen, ownField) } : {}),
      ...(f.type === 'link' && f.where ? { where: filter(id, f.where, inBase(f.linkBaseId ?? null)) } : {}),
    }));
  };

  const step = (s: Step): Step => withBranches(own(s), (b) => ({
    ...b, rule: b.rule && filter(s.id, b.rule, (id) => values.get(id)), ...(b.share ? { share: operand(s.id, SHARE, b.share) } : {}), steps: b.steps.map(step),
  }));
  const own = (s: Step): Step => {
    switch (s.kind) {
      case 'task':
      case 'approval':
        return { ...s, form: form(s.id, s.form) };
      case 'issue':
        return { ...s, filter: filter(s.id, s.filter, inBase(s.baseId)) };
      case 'record': {
        const find = inBase(s.baseId);
        const set = group(s.id, s.set.map((x) => [x.fieldId, x.value]), find);
        const least = group(s.id, s.set.map((x) => [x.fieldId, x.min]), find);
        return { ...s, filter: filter(s.id, s.filter, find), set: s.set.map((x, i) => ({ ...x, value: set[i], ...(x.min ? { min: least[i] } : {}) })) };
      }
      case 'each':
      case 'total':
        return { ...s, filter: filter(s.id, s.filter, inBase(s.baseId)) };
      case 'money': {
        const currency = operand(s.id, CURRENCY, s.currency);
        const code = currency ? constant(currency) : s.accountId && s.op !== 'accrual' ? world.accountCurrency(s.accountId) : undefined;
        const unsure = !!currency && isEmpty(code);
        return { ...s, amount: operand(s.id, { ...AMOUNT, currency: code ? String(code) : undefined }, s.amount, undefined, unsure), ...(currency === undefined ? {} : { currency }), ...(s.day ? { day: operand(s.id, DAY, s.day) } : {}) };
      }
      case 'convert': {
        const from = operand(s.id, CURRENCY, s.from);
        const code = constant(from);
        return {
          ...s, from, to: operand(s.id, CURRENCY, s.to), amount: operand(s.id, { ...AMOUNT, currency: code ? String(code) : undefined }, s.amount, undefined, !!from && isEmpty(code)),
          rate: s.rate.kind === 'value' ? { kind: 'value', value: operand(s.id, RATE, s.rate.value) } : s.rate,
        };
      }
      case 'wait':
        return { ...s, filter: filter(s.id, s.filter, inBase(filterBaseId(def, s))) };
      case 'subprocess': {
        const fields = (s.processId && world.form(s.processId)) || [];
        const list = group(s.id, s.inputs.map((x) => [x.fieldId, x.value]), (id) => fields.find((f) => f.id === id));
        return { ...s, inputs: s.inputs.map((x, i) => ({ ...x, value: list[i] })) };
      }
      case 'action': {
        const fields = world.action(s.action)?.inputs ?? [];
        return { ...s, inputs: Object.fromEntries(Object.entries(s.inputs).map(([k, v]) => [k, operand(s.id, fields.find((f) => f.id === k), v)])) };
      }
      case 'calculator':
        return { ...s, inputs: s.inputs.map((x) => ('field' in x ? { ...x, field: form(s.id, [x.field])[0] } : x)) };
      default:
        return s;
    }
  };
  const start = def.start.kind === 'row' || def.start.kind === 'date' ? { ...def.start, filter: filter('start', def.start.filter, inBase(def.start.baseId)) }
    : def.start.kind === 'mail' ? { ...def.start, filter: filter('start', def.start.filter, (id) => values.get(id)) } : def.start;
  const next = { ...def, start, form: form('start', def.form), steps: def.steps.map(step) };
  return { def: next, issues };
}

/** Публикация не расширяет права автора: процесс делает только то, что автор может сделать сам. */
export function authorIssues(def: ProcessDef, world: PublishWorld): Issue[] {
  const out: Issue[] = [];
  const add = (stepId: string, text: string) => {
    if (!out.some((i) => i.stepId === stepId && i.text === text)) out.push({ stepId, text });
  };
  const steps = allSteps(def.steps);
  const { access } = world;
  const needCap = (id: string, cap: Cap, what: string) => {
    if (!can(access, cap)) add(id, tr('Вам нельзя публиковать этот шаг: {what}', { what }));
  };

  const bases = new Set<string>();
  const startBase = startBaseId(def);
  if (startBase) bases.add(startBase);
  for (const s of steps) if ((s.kind === 'issue' || s.kind === 'record' || s.kind === 'each' || s.kind === 'total' || s.kind === 'wait') && s.baseId) bases.add(s.baseId);
  /** Ссылки data.<связь>.<поле> и step.<строка>.<поле> читают чужую базу. */
  const links = new Map(processValues(def, world).flatMap((v) => (v.field.type === 'link' && v.field.linkBaseId ? [[v.ref, v.field.linkBaseId] as const] : [])));
  for (const s of steps) if ((s.kind === 'record' || s.kind === 'each') && s.baseId) links.set(`step.${s.id}`, s.baseId);
  for (const baseId of links.values()) bases.add(baseId);
  const created = new Set(steps.flatMap((s) => (s.kind === 'record' && s.op === 'create' ? [`step.${s.id}`] : [])));

  /** Поля, которые автор не видит: их нельзя ни читать, ни раздавать, ни проверять условием. */
  const blind = (baseId: string): FieldDef[] => {
    const g = baseGrant(access, baseId);
    const personal = can(access, 'personal');
    return (world.base(baseId) ?? []).filter((f) => g.hidden.includes(f.id) || (f.personal && !personal) || !seesSource(access, f));
  };
  const closed = [...bases].flatMap((id) => blind(id).map((f) => ({ ...f, baseId: id })));
  const needView = (id: string, baseId: string) => {
    if (baseGrant(access, baseId).view !== 'all') add(id, tr('Нужно право видеть все строки базы «{base}»', { base: world.baseName(baseId) }));
  };
  /** Кончается ли ссылка этим полем. Движок обрезает вокруг неё любые пробелы и не смотрит на лишний хвост, поэтому важна только граница имени. */
  const reads = (text: string, fieldId: string) => new RegExp(`\\.${fieldId.replace(/[^\w-]/g, '\\$&')}(?![\\w-])`).test(text);
  const mentions = (stepId: string, part: unknown) => {
    // Перенос строки перед ссылкой в JSON это «\n»: без замены буква n приклеилась бы к имени ссылки.
    const text = JSON.stringify(part).replace(/\\(?:[bfnrt]|u[0-9a-f]{4})/gi, ' ');
    for (const [, link, name] of text.matchAll(/\b((?:data|row|step)\.[\w-]+)\.(@?[\w-]+)/g)) {
      // Номер чужой строки виден и так, а ответственного и даты строки, которую процесс сам создал, он знает без базы.
      if (links.has(link) && name !== 'rowId' && name !== '@no' && !(name[0] === '@' && created.has(link))) needView(stepId, links.get(link)!);
    }
    for (const f of closed) {
      if (text.includes(`"${f.id}"`) || reads(text, f.id)) add(stepId, tr('Вам не видно поле «{name}» базы «{base}»', { name: f.name, base: world.baseName(f.baseId) }));
    }
  };
  /** Скрытое, которое процесс передаёт дальше: иначе сборка процесса заменила бы право его открывать. */
  const covered = [...bases].filter((id) => baseGrant(access, id).reveal !== 'all').flatMap((id) => (world.base(id) ?? []).filter(isCovered).map((f) => ({ ...f, baseId: id })));
  const reveals = (stepId: string, part: unknown) => {
    const text = JSON.stringify(part);
    for (const f of covered) {
      if (reads(text, f.id)) add(stepId, tr('Шаг передаёт дальше скрытое поле «{name}» базы «{base}». Опубликовать это может тот, кому открыто скрытое во всех строках базы', { name: f.name, base: world.baseName(f.baseId) }));
    }
  };
  /** Условия «пусто», «заполнено» и «равно» самого значения не выдают, а поиск по части выдал бы. */
  const probes = (stepId: string, filter: Filter | null | undefined, baseId?: string | null) => {
    for (const x of filter?.items ?? []) {
      if (isGroup(x)) probes(stepId, x, baseId);
      else {
        const f = covered.find((y) => (baseId ? y.baseId === baseId && y.id === x.field : reads(x.field, y.id)));
        if (f && !['eq', 'ne', 'in', 'empty', 'filled'].includes(x.op)) add(stepId, tr('Поле «{name}» базы «{base}» скрыто: сравнить его по части или по порядку может тот, кому открыто скрытое', { name: f.name, base: world.baseName(f.baseId) }));
      }
    }
  };
  /** Порядок строк и наибольшее значение рассказали бы о скрытом не меньше, чем само значение. */
  const ordered = (stepId: string, baseId: string | null, field: string | null | undefined) => {
    const f = covered.find((x) => x.baseId === baseId && x.id === field);
    if (f) add(stepId, tr('Поле «{name}» базы «{base}» скрыто: брать его значение и упорядочивать по нему может тот, кому открыто скрытое', { name: f.name, base: world.baseName(f.baseId) }));
  };
  /** Условие «какие строки можно выбрать»: человек видит по нему, какие строки подошли. */
  const choices = (stepId: string, form: FormField[]) => {
    for (const f of form) {
      // По длительности и по свободному времени видно, что записано у услуги.
      if (f.slot && !f.slot.same) mentions(stepId, { read: [f.slot.serviceMinutes, ...(f.slot.serviceWho ?? [])] });
      if (isOpenLink(f)) {
        needView(stepId, f.linkBaseId!);
        mentions(stepId, { show: [...f.outside!.show, outerTitle(world.base(f.linkBaseId!) ?? [], world.titleField?.(f.linkBaseId!))?.id] });
      }
      if (f.type !== 'link' || !f.where) continue;
      probes(stepId, f.where, f.linkBaseId);
      mentions(stepId, { where: f.where });
    }
  };
  choices('start', def.form);
  for (const s of steps) if (s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator') choices(s.id, fieldsOfStep(s));
  reveals('start', { form: def.form.map((f) => f.default) });
  if (def.start.kind === 'mail' && def.start.mailboxId && !can(access, 'settings')) {
    const box = world.mailbox?.(def.start.mailboxId);
    if (box && !box.mine) add('start', tr('Ящик «{name}» открыт другим ролям и командам, читать его письма вам нельзя', { name: box.name }));
  }
  if (startBase) needView('start', startBase);
  if (def.start.kind === 'webhook') {
    if (def.start.sign || def.start.check?.word) needCap('start', 'settings', tr('секреты для других сервисов настраивает тот, кто управляет настройками системы'));
    for (const t of def.start.take ?? []) {
      const baseId = t.rows && def.form.find((f) => f.id === t.field)?.linkBaseId;
      if (!baseId) continue;
      if (!baseGrant(access, baseId).create) add('start', tr('Нужно право добавлять строки в базу «{base}»', { base: world.baseName(baseId) }));
      if (t.rows!.key) needView('start', baseId);
      readonly('start', baseId, t.rows!.set.map((x) => x.field));
    }
  }
  mentions('start', { start: def.start, title: def.title, form: def.form.map((f) => f.default) });

  const working = new Map(codeSteps(world.live).map((s) => [s.id, codeMark(s)]));

  for (const s of steps) {
    mentions(s.id, ownPart(s));
    for (const b of branchesOf(s)) probes(s.id, b.rule);
    if ('filter' in s) probes(s.id, s.filter, filterBaseId(def, s));
    if (s.kind === 'task' || s.kind === 'approval') reveals(s.id, { form: s.form.map((f) => f.default), reveal: s.kind === 'task' ? s.reveal : [] });
    if (s.kind === 'http') reveals(s.id, [s.url, s.body, s.headers]);
    if (s.kind === 'message' || s.kind === 'mail') reveals(s.id, s.reveal ?? []);
    if (s.kind === 'record') reveals(s.id, s.set);
    if (s.kind === 'subprocess' || s.kind === 'action' || s.kind === 'calculator' || s.kind === 'tool') reveals(s.id, s.inputs);
    if (s.kind === 'ai') reveals(s.id, [s.give, s.task]);
    switch (s.kind) {
      case 'wait':
        if (s.mode === 'change' && s.baseId) needView(s.id, s.baseId);
        break;
      case 'each':
      case 'total':
        if (s.baseId) needView(s.id, s.baseId);
        ordered(s.id, s.baseId, s.order);
        if (s.kind === 'total') ordered(s.id, s.baseId, s.of);
        break;
      case 'answer':
        if (s.sign) needCap(s.id, 'settings', tr('секреты для других сервисов настраивает тот, кто управляет настройками системы'));
        break;
      case 'issue':
        if (!s.baseId) break;
        needView(s.id, s.baseId);
        // Получатель видит выданную строку целиком.
        if (covered.some((f) => f.baseId === s.baseId)) add(s.id, tr('В базе «{base}» есть скрытые поля, а получатель выданной строки может их открыть. Опубликовать это может тот, кому открыто скрытое во всех строках базы', { base: world.baseName(s.baseId) }));
        if (blind(s.baseId).length) add(s.id, tr('Вам видны не все поля базы «{base}», поэтому выдавать её строки нельзя', { base: world.baseName(s.baseId) }));
        if (s.editable.length && baseGrant(access, s.baseId).edit !== 'all') add(s.id, tr('Нужно право менять все строки базы «{base}»: получатель заполняет её поля', { base: world.baseName(s.baseId) }));
        readonly(s.id, s.baseId, s.editable);
        break;
      case 'record':
        if (!s.baseId) break;
        if (s.op === 'find') needView(s.id, s.baseId);
        else {
          const g = baseGrant(access, s.baseId);
          if (s.op === 'create' && !g.create) add(s.id, tr('Нужно право добавлять строки в базу «{base}»', { base: world.baseName(s.baseId) }));
          if (s.op === 'update' && g.edit !== 'all') add(s.id, tr('Нужно право менять все строки базы «{base}»', { base: world.baseName(s.baseId) }));
          // Ответственного задаёт поле базы: назначить его значит записать это поле.
          const lead = s.owner && ownerFieldOf(world.base(s.baseId) ?? []);
          readonly(s.id, s.baseId, [...s.set.map((x) => x.fieldId), ...(lead ? [lead.id] : [])]);
          if (lead && blind(s.baseId).some((f) => f.id === lead.id)) add(s.id, tr('Ответственного в базе «{base}» задаёт поле, которое вам не видно', { base: world.baseName(s.baseId) }));
        }
        break;
      case 'money':
        if (s.op === 'accrual') needCap(s.id, 'payroll_prepare', tr('нужно право готовить зарплатную ведомость'));
        else needCap(s.id, 'finance_operate', tr('нужно право проводить операции'));
        break;
      case 'http':
        needCap(s.id, 'settings', tr('запросы в другие сервисы настраивает тот, кто управляет настройками системы'));
        break;
      case 'tool':
        needCap(s.id, 'settings', tr('обмен с подключёнными сервисами настраивает тот, кто управляет настройками системы'));
        break;
      case 'message':
        // Адрес возьмётся из чужой строки: писать её клиентам может тот, кто видит эту базу.
        if (s.to && links.has(s.to)) needView(s.id, links.get(s.to)!);
        break;
      case 'mail': {
        const box = s.mailboxId ? world.mailbox?.(s.mailboxId) : undefined;
        if (box && !box.mine && !can(access, 'settings')) add(s.id, tr('Ящик «{name}» открыт другим ролям и командам, писать с него вам нельзя', { name: box.name }));
        break;
      }
      case 'paper': {
        const p = s.paperId ? world.paper?.(s.paperId) : undefined;
        for (const text of p?.problems ?? []) add(s.id, tr('Шаблон «{name}»: {text}', { name: p!.name, text }));
        if (p?.def.source.kind !== 'base' || !p.def.source.baseId) break;
        // Кнопкой документ делает тот, кто видит строку, а процесс делает его сам, поэтому строки должен видеть автор.
        needView(s.id, p.def.source.baseId);
        if (!s.rowField) break;
        if (baseGrant(access, p.def.source.baseId).edit !== 'all') add(s.id, tr('Нужно право менять все строки базы «{base}»', { base: world.baseName(p.def.source.baseId) }));
        readonly(s.id, p.def.source.baseId, [s.rowField]);
        break;
      }
      case 'action': {
        const cap = world.actionCap(s.action);
        if (cap) needCap(s.id, cap, tr('у вас нет права на действие «{name}»', { name: world.action(s.action)?.name ?? s.action }));
        if (world.action(s.action)?.noPersonal) {
          const values = valueMap(processValues(def, world));
          for (const x of Object.values(s.inputs)) for (const ref of 'ref' in x ? [x.ref] : 'expr' in x ? exprRefs(x.expr) : []) {
            const f = values.get(ref);
            if (f?.personal || f?.type === 'secret') add(s.id, tr('«{name}»: личные данные и секреты этому модулю не передаются. Право на личные данные просит автор модуля, а даёт администратор', { name: f.name }));
          }
        }
        break;
      }
      case 'code':
        if (world.live !== undefined && !can(access, 'code') && working.get(s.id) !== codeMark(s)) {
          add(s.id, working.has(s.id) ? tr('Код изменён. Опубликовать его может тот, у кого есть право «Добавлять код в процессы»') : tr('Код новый. Опубликовать его может тот, у кого есть право «Добавлять код в процессы»'));
        }
        break;
      case 'subprocess':
        if (s.processId && world.process(s.processId) && !world.mayStart(s.processId)) add(s.id, tr('Нужно право запускать процесс «{process}»', { process: world.processName(s.processId) }));
        break;
    }
  }
  return out;

  function readonly(id: string, baseId: string, fieldIds: string[]) {
    const g = baseGrant(access, baseId);
    for (const f of world.base(baseId) ?? []) {
      if (fieldIds.includes(f.id) && g.readonly.includes(f.id)) add(id, tr('Вам нельзя менять поле «{name}» базы «{base}»', { name: f.name, base: world.baseName(baseId) }));
    }
  }
}

/** Связи между шагами и другими процессами, которых не видно изнутри одного шага. */
function linkIssues(def: ProcessDef, world: PublishWorld): Issue[] {
  const out: Issue[] = [];
  const steps = allSteps(def.steps);
  const values = valueMap(processValues(settled(def), world));
  const dotted = (r: string) => { const f = values.get(r); return !!f && clientShow(f) !== 'full'; };
  /** Справочники компании открыты только сотрудникам. */
  const inside = (id: string, form: FormField[]) => {
    for (const f of form) {
      if (isOpenLink(f)) {
        openRows(id, f);
        continue;
      }
      if (!(f.pick || f.type === 'user' || f.type === 'team' || f.type === 'link')) continue;
      // Поле «к кому» у записи на время снаружи не показывают: его заполняет сама система.
      const booked = form.find((x) => bookedWith(x).includes(f.id));
      if (!booked) out.push({ stepId: id, text: f.type === 'link' ? tr('Поле «{name}» нельзя дать человеку без входа в CRM: он увидел бы внутренний список. Если это каталог, например услуги, разрешите показывать его строки в настройках поля', { name: f.name }) : tr('Поле «{name}» нельзя дать человеку без входа в CRM: он увидел бы внутренний список', { name: f.name }) });
      else if (booked.slot?.service === f.id && !f.default) out.push({ stepId: id, warn: true, text: tr('Поля «{name}» человек без входа в CRM не увидит, и услуги в записи не будет. Разрешите показывать строки в настройках поля', { name: f.name }) });
    }
  };
  /** Строки базы, которые автор показывает всем, у кого есть ссылка. */
  const openRows = (id: string, f: FormField) => {
    const there = world.base(f.linkBaseId!);
    if (!there) return;
    const base = world.baseName(f.linkBaseId!);
    const shown = f.outside!.show.map((x) => there.find((y) => y.id === x));
    if (shown.includes(undefined)) out.push({ stepId: id, text: tr('Поле «{name}»: поля базы «{base}», которое показывают рядом с названием, больше нет', { name: f.name, base }) });
    for (const x of shown) if (x && !mayShowOutside(x)) out.push({ stepId: id, text: tr('Поле «{name}»: «{field}» нельзя показать человеку без входа в CRM. Личные и скрытые данные, файлы, сотрудники и связи наружу не уходят', { name: f.name, field: x.name }) });
    const title = outerTitle(there, world.titleField?.(f.linkBaseId!));
    if (!title && there.length) out.push({ stepId: id, text: tr('Поле «{name}»: строки базы «{base}» называются полем, которое нельзя показать снаружи. Выберите в настройках базы другое поле для названия', { name: f.name, base }) });
    for (const x of new Set([title, ...shown])) if (x && ['phone', 'email'].includes(kindOf(x))) out.push({ stepId: id, warn: true, text: tr('Поле «{name}»: «{field}» из базы «{base}» увидит каждый, у кого есть ссылка', { name: f.name, field: x.name, base }) });
    const leaks = leaksOutside(f, outsideFields(def), world.base);
    for (const x of leaks.typed) out.push({ stepId: id, text: tr('Поле «{name}»: условие сравнивает «{field}» с ответом посетителя, а это личные или скрытые данные. Меняя ответ, он узнал бы их по списку. Уберите это условие', { name: f.name, field: x.name }) });
    for (const x of leaks.set) out.push({ stepId: id, warn: true, text: tr('Поле «{name}»: строки отобраны по «{field}», а это личные или скрытые данные. Посетитель увидит, какие строки подошли', { name: f.name, field: x.name }) });
    if (!f.where?.items.length) out.push({ stepId: id, warn: true, text: tr('Поле «{name}»: человек по ссылке увидит все строки базы «{base}». Если нужны не все, добавьте условие, какие показать', { name: f.name, base }) });
  };
  if (def.start.kind === 'link') inside('start', def.form);
  const shape = (id: string, form: FormField[]) => {
    for (const f of form) {
      if ((f.type === 'list' || f.type === 'multi') && !f.options?.length) out.push({ stepId: id, text: tr('У поля «{name}» нет вариантов', { name: f.name }) });
      if (f.options?.some((o) => !o.label.trim())) out.push({ stepId: id, text: tr('У поля «{name}» есть вариант без названия', { name: f.name }) });
      if (f.type === 'link' && (!f.linkBaseId || !world.base(f.linkBaseId))) out.push({ stepId: id, text: tr('У поля «{name}» не выбрана база', { name: f.name }) });
      if (f.currencyField && values.get(`data.${f.currencyField}`)?.type !== 'currency') out.push({ stepId: id, text: tr('Поля с валютой для суммы «{name}» больше нет', { name: f.name }) });
    }
  };
  /** Значение секрета в самом процессе лежало бы открытым текстом. */
  const plain = (id: string, name: string) => out.push({ stepId: id, text: tr('Секрет «{name}» нельзя вписать в процесс: его увидит каждый, кто открывает конструктор. Возьмите значение из формы или строки', { name }) });
  const typedIn = (id: string, filter: Filter | null | undefined, find: (id: string) => FieldDef | undefined) => {
    for (const x of filter?.items ?? []) {
      if (isGroup(x)) typedIn(id, x, find);
      else if (find(x.field)?.type === 'secret' && !isEmpty(x.value as Json) && !isDyn(x.value)) plain(id, find(x.field)!.name);
    }
  };
  const start = startBaseId(def);
  if (def.start.kind === 'row' || def.start.kind === 'date') typedIn('start', def.start.filter, (id) => world.base(start!)?.find((f) => f.id === id));
  for (const [id, form] of [['start', def.form] as const, ...steps.map((s) => [s.id, fieldsOfStep(s)] as const)]) {
    for (const f of form) if (f.type === 'secret' && !isEmpty(constant(f.default))) plain(id, f.name);
  }
  shape('start', def.form);
  for (const s of steps) {
    shape(s.id, fieldsOfStep(s));
    for (const b of branchesOf(s)) typedIn(s.id, b.rule, (id) => values.get(id));
    if ('filter' in s) typedIn(s.id, s.filter, (id) => world.base(filterBaseId(def, s) ?? '')?.find((f) => f.id === id));
    if (s.kind === 'record') for (const x of s.set) if (!isEmpty(constant(x.value)) && world.base(s.baseId ?? '')?.find((f) => f.id === x.fieldId)?.type === 'secret') plain(s.id, world.base(s.baseId!)!.find((f) => f.id === x.fieldId)!.name);
    for (const r of s.kind === 'task' || s.kind === 'message' || s.kind === 'mail' ? (s.reveal ?? []) : []) if (!isCovered(values.get(r)) && !seeOf(values.get(r))) out.push({ stepId: s.id, text: tr('Скрытого значения, которое шаг показывает снаружи, больше нет. Выберите его заново') });
    if (s.kind === 'task' && s.reveal?.length && s.who?.kind !== 'external') out.push({ stepId: s.id, text: tr('Показать скрытое на странице можно только человеку по ссылке. Сотрудник открывает его своей кнопкой в выданной строке') });
    if (s.kind === 'message') for (const r of textRefs(s.text)) if (dotted(r) && !s.reveal?.includes(r)) out.push({ stepId: s.id, warn: true, text: tr('Клиент получит «{name}» с точками вместо значения. Чтобы отправить его целиком, отметьте это в шаге', { name: values.get(r)!.name }) });
    if (s.kind === 'message') for (const r of new Set(s.template?.values.flatMap(textRefs))) if (dotted(r)) out.push({ stepId: s.id, warn: true, text: tr('В одобренном шаблоне «{name}» будет с точками: скрытые значения можно отправить целиком только обычным текстом', { name: values.get(r)!.name }) });
    if (s.kind === 'mail') {
      for (const r of textRefs(s.text)) if (dotted(r) && !s.reveal?.includes(r)) out.push({ stepId: s.id, warn: true, text: tr('Получатель увидит «{name}» с точками вместо значения. Чтобы отправить его целиком, отметьте это в шаге', { name: values.get(r)!.name }) });
      for (const r of textRefs(s.subject)) if (isCovered(values.get(r))) out.push({ stepId: s.id, warn: true, text: tr('В теме письма «{name}» будет с точками: скрытые значения можно отправить целиком только в тексте', { name: values.get(r)!.name }) });
      for (const r of new Set([...textRefs(s.subject), ...textRefs(s.text)])) if (values.get(r)?.personal) out.push({ stepId: s.id, warn: true, text: tr('Получатель увидит личные данные: «{name}»', { name: values.get(r)!.name }) });
      for (const r of s.files) if (values.has(r) && values.get(r)!.type !== 'file') out.push({ stepId: s.id, text: tr('Приложить к письму можно только поле с файлом') });
      const to = s.to && 'ref' in s.to ? values.get(s.to.ref) : undefined;
      if (to && !['email', 'text', 'formula'].includes(to.type)) out.push({ stepId: s.id, text: tr('Поле «{name}» не похоже на адрес почты', { name: to.name }) });
    }
    if (s.kind === 'paper') {
      const p = s.paperId ? world.paper?.(s.paperId) : undefined;
      const base = p?.def.source.kind === 'base' ? p.def.source.baseId : null;
      const from = s.row ? values.get(s.row)?.linkBaseId : start;
      if (base && from !== base) out.push({ stepId: s.id, text: tr('Шаблон «{name}» сделан для строк базы «{base}». Выберите, о какой её строке документ', { name: p!.name, base: world.baseName(base) }) });
      if (s.rowField && base && world.base(base)?.find((f) => f.id === s.rowField)?.type !== 'file') out.push({ stepId: s.id, text: tr('Положить документ можно только в поле «Файл» той строки, о которой он сделан') });
      if (s.rowField && p && !base) out.push({ stepId: s.id, text: tr('Этот шаблон о заявке, а не о строке базы: положите документ в поле заявки') });
      const to = s.consent?.to && 'ref' in s.consent.to ? values.get(s.consent.to.ref) : undefined;
      if (to && !['email', 'phone', 'text', 'formula'].includes(to.type)) out.push({ stepId: s.id, text: tr('Поле «{name}» не похоже на почту или телефон', { name: to.name }) });
    }
    for (const who of peopleOf(s)) {
      const f = who.kind === 'lead' && who.of ? values.get(who.of) : undefined;
      if (f && !['team', 'user'].includes(typeOf(f))) out.push({ stepId: s.id, text: tr('Руководителя команды находят по команде или сотруднику, а поле «{name}» другого типа', { name: f.name }) });
    }
    const given = s.kind === 'record' && s.owner?.kind === 'ref' ? values.get(s.owner.ref) : undefined;
    if (given && typeOf(given) !== 'user') out.push({ stepId: s.id, text: tr('Отвечать за строку может сотрудник, а в поле «{name}» выбирают не его', { name: given.name }) });
    if ('who' in s && s.who?.kind === 'ref' && !s.who.ref) out.push({ stepId: s.id, text: tr('Не выбрано поле, из которого взять сотрудника') });
    if ('due' in s && s.due && 'ref' in s.due) {
      const f = values.get(s.due.ref);
      if (f && !['date', 'datetime'].includes(typeOf(f))) out.push({ stepId: s.id, text: tr('Срок можно взять только из поля с датой') });
    }
    if ((s.kind === 'task' || s.kind === 'approval') && s.who?.kind === 'external') {
      inside(s.id, s.form);
      for (const r of textRefs(s.action)) {
        const f = values.get(r);
        if (f?.personal) out.push({ stepId: s.id, warn: true, text: tr('Человек по ссылке увидит личные данные: «{name}»', { name: f.name }) });
      }
    }
    for (const [link] of JSON.stringify(ownPart(s)).matchAll(/\b(?:data|row)\.[\w-]+\.[\w-]+/g)) {
      if (!values.has(link)) out.push({ stepId: s.id, text: tr('Используется поле связанной строки, которого уже нет') });
    }
    if (s.kind === 'record' && s.op === 'update' && s.baseId) {
      const wrong = (baseId: string | null | undefined) => baseId && baseId !== s.baseId && out.push({ stepId: s.id, text: tr('Меняется строка базы «{base}», а выбрана база «{base2}»', { base: world.baseName(baseId), base2: world.baseName(s.baseId!) }) });
      if (s.target === 'source') wrong(startBaseId(def));
      if (s.target.startsWith('ref:')) {
        const f = values.get(s.target.slice(4));
        if (f?.type !== 'link') out.push({ stepId: s.id, text: tr('Поля, в котором выбирают строку для изменения, больше нет') });
        else wrong(f.linkBaseId);
      }
      if (s.target.startsWith('step:')) {
        const from = steps.find((x) => x.id === s.target.slice(5));
        if (from?.kind === 'record' || from?.kind === 'each') wrong(from.baseId);
        if (from?.kind === 'each' && !allSteps(branchesOf(from).flatMap((b) => b.steps)).some((x) => x.id === s.id)) out.push({ stepId: s.id, text: tr('Текущую строку можно менять только внутри шага «Для каждой строки»') });
      }
      if (s.target === 'issued') {
        const issues = steps.filter((x) => x.kind === 'issue');
        if (issues.length && !issues.some((x) => x.baseId === s.baseId)) out.push({ stepId: s.id, text: tr('Строки базы «{base}» в этом процессе не выдают', { base: world.baseName(s.baseId) }) });
      }
    }
    if (s.kind === 'wait' && s.mode === 'change' && s.baseId && s.target?.startsWith('ref:')) {
      const f = values.get(s.target.slice(4));
      if (f && (f.type !== 'link' || f.linkBaseId !== s.baseId)) out.push({ stepId: s.id, text: tr('В поле «{name}» выбирают уже строки другой базы. Выберите, за какой строкой следить, заново', { name: f.name }) });
    }
    if (s.kind === 'http') {
      const texts = [s.url, s.body, ...s.headers.map((h) => h.value)];
      if (s.secret && /^https?:\/\/[^/?#]*\{\{/.test(s.url)) out.push({ stepId: s.id, text: tr('С секретом адрес сервиса нужно написать полностью, без значений из заявки') });
      if (!s.secret && texts.some((t) => textRefs(t).includes('secret'))) out.push({ stepId: s.id, text: tr('В запрос вставлен секрет, но какой именно, не выбрано') });
    }
    if (s.kind === 'mail' || s.kind === 'message') for (const r of s.files) if (dotted(r)) out.push({ stepId: s.id, warn: true, text: tr('Файл «{name}» не приложится: в таблице «Кто что видит» он закрыт от клиента', { name: values.get(r)!.name }) });
    if (s.kind === 'message') {
      const to = s.to ? values.get(s.to) : undefined;
      const there = to && world.base(to.linkBaseId ?? '');
      if (to && typeOf(to) !== 'link') out.push({ stepId: s.id, text: tr('Кому написать, берут из поля, в котором выбирают строку базы, а «{name}» другого вида', { name: to.name }) });
      else if (there && !there.some((f) => ['phone', 'email'].includes(typeOf(f)))) out.push({ stepId: s.id, warn: true, text: tr('В базе «{base}» нет ни телефона, ни почты: написать её строке получится, только если клиент уже писал сам', { base: world.baseName(to!.linkBaseId!) }) });
      if (s.wait && s.reply && !['text', 'long', 'file'].includes(s.reply.type)) out.push({ stepId: s.id, text: tr('Ответ клиента можно записать только в текст или файл') });
      for (const r of s.files) if (values.has(r) && values.get(r)!.type !== 'file') out.push({ stepId: s.id, text: tr('Приложить к сообщению можно только поле с файлом') });
      for (const r of new Set([s.text, ...(s.template?.values ?? [])].flatMap(textRefs))) if (values.get(r)?.personal) out.push({ stepId: s.id, warn: true, text: tr('Клиент увидит личные данные: «{name}»', { name: values.get(r)!.name }) });
    }
    if (s.kind === 'subprocess' && s.processId) {
      for (const f of world.form(s.processId) ?? []) {
        if (f.required && !f.default && !s.inputs.some((x) => x.fieldId === f.id)) out.push({ stepId: s.id, text: tr('Не заполнено: {name}', { name: f.name }) });
      }
    }
  }
  return out;
}

/** Осторожность с ИИ и чужими сервисами: личное не уходит без разрешения, а деньги и права не меняются по ответу ИИ без человека. */
function careIssues(def: ProcessDef, world: PublishWorld): Issue[] {
  const steps = allSteps(def.steps);
  if (!steps.some((s) => s.kind === 'ai' || s.kind === 'tool' || bringsAnswer(world)(s))) return [];
  const out: Issue[] = [];
  const values = valueMap(processValues(def, world));
  const closed = guarded(def, (ref) => values.get(ref));
  for (const s of steps) {
    if (s.kind !== 'ai' && s.kind !== 'tool') continue;
    const target = s.kind === 'ai' ? 'ai' : s.connectionId;
    const refs = s.kind === 'ai' ? aiRefs(s) : stepRefs(s, values);
    for (const ref of refs) {
      const why = closed(ref);
      const name = values.get(ref)?.name ?? ref;
      if (why === 'secret') out.push({ stepId: s.id, text: tr('Секрет «{name}» наружу не передаётся. Уберите его из шага', { name }) });
      else if (why && target && world.mayGive && !world.mayGive(target, ref)) out.push({ stepId: s.id, text: tr('«{name}»: личные данные. Передать их наружу можно только с разрешения администратора. Он увидит эту просьбу в «Настройках», там же и разрешит', { name }) });
    }
    if (s.kind === 'ai' && s.talk > 0) out.push({ stepId: s.id, warn: true, text: tr('Переписка уйдёт поставщику ИИ как есть: в сообщениях могут быть личные данные клиента') });
  }
  for (const stepId of unseenByPerson(def, world)) out.push({ stepId, warn: true, text: tr('Клиент получит ответ ИИ без проверки человеком') });
  const open = unconfirmed(def, false, bringsAnswer(world));
  for (const s of steps) {
    if (!open.has(s.id)) continue;
    const why = moves(s, world);
    if (why) out.push({ stepId: s.id, text: `${why}. ${tr(NEEDS_PERSON)}${s.kind === 'money' && s.op !== 'accrual' && mayChoose(world.access, 'aiMoney') ? `. ${tr('Или разрешите это в «Настройках», «Правила»')}` : ''}` });
    else if ((s.kind === 'http' && s.method !== 'GET') || (s.kind === 'tool' && world.service?.(s.connectionId ?? '')?.tools.find((t) => t.name === s.tool)?.changes)) {
      out.push({ stepId: s.id, warn: true, text: tr('Шаг меняет данные в другом сервисе после ответа ИИ, и сотрудник этот ответ не подтверждал') });
    }
  }
  return out;
}
/** Какие значения заявки уходят в инструмент сервиса. */
export const stepRefs = (s: Extract<Step, { kind: 'tool' }>, values: Map<string, FieldDef>): string[] => [...values.keys()].filter((ref) => mentionsRef(JSON.stringify(s.inputs), ref));
/** Упомянута ли ссылка целиком: data.a не то же самое, что data.ab и data.a.b. */
const mentionsRef = (text: string, ref: string): boolean => {
  for (let at = text.indexOf(ref); at >= 0; at = text.indexOf(ref, at + 1)) if (!/[\w@-]/.test(text[at - 1] ?? '') && !/[\w@.-]/.test(text[at + ref.length] ?? '')) return true;
  return false;
};

/** Процесс и правило комиссий из «Мотивации» платят за одно и то же: сам процесс этого не видит, а человек получит деньги дважды. */
function payIssues(def: ProcessDef, world: PublishWorld): Issue[] {
  if (!world.sight?.pay) return [];
  const stepId = allSteps(def.steps).find((s) => s.kind === 'money' && s.op === 'accrual')?.id ?? 'start';
  return paidTwice(def, { id: world.processId ?? '', name: '' }, world.sight.pay).map((text) => ({ stepId, warn: true, text }));
}

const emptyUser = (def: ProcessDef, id: string) => allSteps(def.steps).some((s) => s.id === id && peopleOf(s).some((w) => w.kind === 'user' && !w.userId));

export function checkDef(raw: ProcessDef, world: PublishWorld): { def: ProcessDef; issues: Issue[] } {
  const { def, issues } = tidyDef(raw, world);
  const own = validate(def, world).map((i) => (i.text === tr('Выбранный сотрудник больше не работает') && emptyUser(def, i.stepId) ? { ...i, text: tr('Не выбран сотрудник') } : i));
  const list = [...own, ...issues, ...linkIssues(def, world), ...authorIssues(def, world), ...careIssues(def, world), ...payIssues(def, world), ...sightIssues(def, world)];
  return { def, issues: list.filter((x, i) => list.findIndex((y) => y.stepId === x.stepId && y.text === x.text) === i) };
}
