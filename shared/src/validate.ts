// Проверка процесса перед публикацией. Одна и та же в конструкторе и на сервере.
import { codeProblem, type CalculatorDef } from './calculator.ts';
import { limitsPeople, MINE, refsIn } from './choose.ts';
import { exprError, exprRefs } from './expr.ts';
import { conditionReady, isComputed, isDyn, isEmpty, isGathered, isGroup, kindOf, needsValue, ownerFieldOf, showLoop, type FieldDef, type FieldType, type Filter, type Json } from './fields.ts';
import { explore, mayBeNobody } from './flow.ts';
import { tr } from './i18n.ts';
import { textRefs, type ActionInfo, type ApprovalStep, type DateStart, type EachStep, type Executor, type FormField, type HookSign, type HookStart, type MailStep, type MessageStep, type Operand, type ProcessDef, type RecordStep, type Ref, type ScheduleStart, type Step, type WaitStep } from './process.ts';
import { AI_FIELDS, aiRefs, MAX_TALK, type MoveWorld } from './ai.ts';
import { oneAddress } from './mail.ts';
import type { PaperInfo } from './papers.ts';
import { toolFields, type ServiceInfo } from './service.ts';
import { sameSlot, serviceProblem, slotProblem, stayProblem } from './slots.ts';
import { guideProblems, type ChannelView } from './talk.ts';
import { allSteps, branchesOf, closesAfter, endsHere, fieldsOfStep, locate, NOT_IN_LOOP, requestFields, startBaseId } from './tree.ts';
import { DECISION, doerStep, DONE_BY, doneBy, isLoopResult, OUR_NAME } from './values.ts';

export interface Issue {
  /** id шага, 'start' или 'form'. */
  stepId: string;
  text: string;
  /** Предупреждение: публиковать можно, но автор должен знать. */
  warn?: true;
}
/** Что существует в системе прямо сейчас. */
export interface World extends MoveWorld {
  processId?: string;
  /** Поля базы; undefined, если базы нет. */
  base: (id: string) => FieldDef[] | undefined;
  role: (id: string) => boolean;
  /** Есть ли у поля «Сотрудник» значение «роль»: @role. */
  roles?: boolean;
  user: (id: string) => boolean;
  team: (id: string) => boolean;
  process: (id: string) => boolean;
  /** Название процесса, который есть, но ещё не опубликован. */
  draftName?: (id: string) => string | undefined;
  category: (id: string) => boolean;
  account: (id: string) => boolean;
  secret: (name: string) => boolean;
  /** Секрет есть, но этому способу подписи не подходит: что с ним не так. Знает только сервер. */
  badSecret?: (name: string, way: HookSign['way']) => string | null;
  action: (id: string) => ActionInfo | undefined;
  currency?: (code: string) => boolean;
  rateSet?: (id: string) => boolean;
  /** Без номера версии: нынешний. undefined, если калькулятора или такой версии нет. */
  calculator?: (id: string, version?: number) => CalculatorDef | null | undefined;
  /** Реквизиты нашей компании для ссылок our.*. */
  our?: FieldDef[];
  /** Подключённый сервис с разрешёнными инструментами. undefined: такого нет. Нет функции: знает только сервер. */
  service?: (id: string) => ServiceInfo | undefined;
  /** Почтовый ящик. mine: автор сам может писать с него. undefined: такого нет. Нет функции: знает только сервер. */
  mailbox?: (id: string) => { name: string; mine: boolean; reads: boolean } | undefined;
  /** Подключён ли хоть один ящик. */
  mailReady?: boolean;
  /** Подключён ли хоть один канал, которым можно написать клиенту первым. */
  talkReady?: boolean;
  /** Канал переписки и подключён ли он: ChannelView. undefined: такого нет. Нет функции: знает только сервер. */
  channel?: (id: string) => Pick<ChannelView, 'name' | 'note' | 'oneByOne' | 'off'> | undefined;
  /** Шаблон документа. problems: что мешает автору процесса им пользоваться. undefined: такого нет. Нет функции: знает только сервер. */
  paper?: (id: string) => PaperInfo | undefined;
  /** Включён ли ИИ внутри CRM. */
  aiOn?: boolean;
  /** Подключён ли поставщик ИИ. */
  aiReady?: boolean;
  /** Разрешил ли администратор передать личное или скрытое поле наружу. target: 'ai' или id сервиса. */
  mayGive?: (target: string, ref: Ref) => boolean;
}

/** Что можно взять из сообщения другого сервиса. Сотрудников, строк и файлов компании он не знает. */
export const HOOK_TYPES: FieldType[] = ['text', 'long', 'number', 'money', 'currency', 'date', 'datetime', 'bool', 'list', 'multi', 'phone', 'email', 'url', 'secret'];

export const MAX_LOOP = 10_000;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const typeOf = kindOf;
const countable = (f: FieldDef) => ['number', 'money'].includes(typeOf(f));
/** Название шага для замечания: вместо значений заявки многоточие. */
const plainText = (text: string) => text.replace(/\{\{[^{}]*\}\}/g, '…');
const whole = (n: unknown, from: number, to: number) => Number.isInteger(n) && (n as number) >= from && (n as number) <= to;

/** Пишет ли шаг тому, кто сам ещё не писал. Тому, кто начал переписку, отвечают в его же канал, а он подключён. */
export const writesFirst = (def: Pick<ProcessDef, 'start'>, s: MessageStep): boolean => !!s.to || (def.start.kind !== 'client' && def.start.kind !== 'mail');

export function validate(def: ProcessDef, world: World): Issue[] {
  const out: Issue[] = [];
  const add = (stepId: string, text: string, warn = false) => {
    if (!out.some((i) => i.stepId === stepId && i.text === text)) out.push({ stepId, text, ...(warn ? { warn: true } : {}) });
  };
  const steps = allSteps(def.steps);
  const known = new Set(requestFields(def).map((f) => f.id));
  const startBase = startBaseId(def) ? world.base(startBaseId(def)!) : undefined;
  /** Шаг внутри «Для каждой строки» → сам этот шаг. */
  const loops = new Map<string, EachStep>();
  for (const s of steps) if (s.kind === 'each') for (const b of s.branches) for (const x of allSteps(b.steps)) loops.set(x.id, s);
  /** Поля, которые заполняются только внутри: у каждой строки они свои. */
  const local = new Map<string, EachStep>();
  for (const s of steps) if (loops.has(s.id)) for (const f of fieldsOfStep(s)) local.set(f.id, loops.get(s.id)!);
  for (const f of [...def.form, ...steps.filter((s) => !loops.has(s.id)).flatMap(fieldsOfStep)]) local.delete(f.id);

  /** at: где стоит ссылка. loop: внутри какого «Для каждой строки» она проверяется. */
  const refProblem = (ref: Ref, at: string, loop = loops.get(at)): string | null => {
    const [root, name, part] = ref.split('.');
    if (['me', 'today', 'now', 'req', 'my'].includes(root)) return null;
    if (root === 'data') {
      if (!known.has(name)) return tr('Используется поле заявки, которого уже нет');
      return local.has(name) && local.get(name) !== loop ? tr('Поле заполняется для каждой строки отдельно, поэтому снаружи его нет. Возьмите сумму или количество из итогов шага «Для каждой строки»') : null;
    }
    if (root === 'row') {
      if (!startBase) return tr('Используется строка запуска, но процесс начинается не с базы');
      return name.startsWith('@') || startBase.some((f) => f.id === name) ? null : tr('Используется поле базы, которого уже нет');
    }
    if (root === 'client') return def.start.kind === 'client' || def.start.kind === 'mail' ? null : tr('Используется сообщение клиента, но процесс начинается не с него');
    if (root === 'step') {
      const from = steps.find((s) => s.id === name);
      if (!from) return tr('Используется результат удалённого шага');
      if (from.kind === 'each') {
        if (isLoopResult(part ?? '')) return loop === from ? tr('Итоги шага «Для каждой строки» известны только после него, внутри их ещё нет') : null;
        return loop === from ? null : tr('Поля текущей строки доступны только внутри шага «Для каждой строки»');
      }
      if (part === DONE_BY.id && doneBy(from) !== 'staff') return doneBy(from) ? tr('Шаг выполняет человек без входа в CRM, поэтому сотрудника у него нет. Выберите другой шаг') : tr('У этого шага нет исполнителя: его делает система. Выберите другой шаг');
      if (part === DONE_BY.id && from.id === at) return tr('Кто выполнит этот же шаг, до его конца неизвестно. Выберите другой шаг');
      return loops.has(from.id) && loops.get(from.id) !== loop ? tr('Результат шага внутри «Для каждой строки» снаружи недоступен') : null;
    }
    if (root === 'our') return !world.our || name === OUR_NAME.id || world.our.some((f) => f.id === name) ? null : tr('Используется реквизит компании, которого уже нет');
    return tr('Непонятная ссылка на значение');
  };
  /** Шаг → в каких ветках каких параллельных шагов он стоит. */
  const lanes = new Map<string, Map<string, string>>();
  const lay = (list: Step[], above: Map<string, string>): void => {
    for (const s of list) {
      lanes.set(s.id, above);
      for (const b of branchesOf(s)) lay(b.steps, s.kind === 'parallel' ? new Map([...above, [s.id, b.id]]) : above);
    }
  };
  lay(def.steps, new Map());
  const filledBy = (field: string) => steps.filter((s) => fieldsOfStep(s).some((f) => f.id === field)).map((s) => s.id);
  /** Значение появляется только в соседних ветках: они идут одновременно, и к этому шагу его может ещё не быть. */
  const aside = (ref: Ref, at: string): boolean => {
    const [root, name] = ref.split('.');
    const from = root === 'step' ? [name] : root === 'data' && !def.form.some((f) => f.id === name) ? filledBy(name) : [];
    return from.length > 0 && from.every((s) => [...(lanes.get(s) ?? [])].some(([step, branch]) => (lanes.get(at)?.get(step) ?? branch) !== branch));
  };
  const checkRef = (id: string, ref: Ref | null | undefined, loop?: EachStep) => {
    const p = ref ? refProblem(ref, id, loop) : null;
    if (p) add(id, p);
    else if (ref && aside(ref, id)) add(id, tr('Шаг берёт значение из соседней ветки. Ветки идут одновременно, и к этому шагу его может ещё не быть. Поставьте шаг после веток'), true);
  };
  const checkBack = (id: string, target: string) => {
    const loop = loops.get(target);
    if (loop) add(id, tr('Вернуть на шаг внутри «{loop}» нельзя: неизвестно, на какую строку. Выберите шаг до «{loop}»', { loop: loop.title?.trim() || tr('Для каждой строки') }));
  };
  const checkText = (id: string, text: string) => textRefs(text).filter((r) => r !== 'secret').forEach((r) => checkRef(id, r));
  const checkExpr = (id: string, text: string) => {
    if (!text.trim()) return add(id, tr('Не написана формула'));
    const e = exprError(text);
    if (e) return add(id, tr('Ошибка в формуле: {n}', { n: e }));
    exprRefs(text).forEach((r) => checkRef(id, r));
  };
  const blank = (o: Operand | null | undefined) => !o || ('value' in o && (o.value === null || o.value === '')) || ('ref' in o && !o.ref);
  const checkOperand = (id: string, o: Operand | null | undefined, name: string) => {
    if (!o || blank(o)) return add(id, tr('Не заполнено: {name}', { name }));
    if ('ref' in o) checkRef(id, o.ref);
    if ('expr' in o) checkExpr(id, o.expr);
  };
  /** Своё значение записывается буква в букву: {{поле}} в нём так и останется, и человек увидит скобки в форме, строке или названии заявки. */
  const checkPlain = (id: string, o: Operand | null | undefined, name: string) => {
    if (o && 'value' in o && typeof o.value === 'string' && textRefs(o.value).some((r) => /^(data|row|step|req)\./.test(r))) add(id, tr('{name}: вместо {{…}} значение здесь не подставится, останутся скобки. Соберите текст шагом «Расчёт» и выберите его результат', { name }), true);
  };
  /** fields задан для условий по базе; без него поля условий это ссылки Ref. */
  const checkFilter = (id: string, filter: Filter, fields?: FieldDef[]) => {
    for (const x of filter.items) {
      if (isGroup(x)) {
        checkFilter(id, x, fields);
        continue;
      }
      if (!conditionReady(x)) add(id, tr('Условие заполнено не до конца'));
      if (x.field && fields && !x.field.startsWith('@') && !fields.some((f) => f.id === x.field)) add(id, tr('В условии указано поле, которого уже нет'));
      if (x.field && !fields) checkRef(id, x.field);
      if (isDyn(x.value)) checkRef(id, x.value.ref);
    }
  };
  const baseOf = (id: string, baseId: string | null): FieldDef[] | undefined => {
    if (!baseId) {
      add(id, tr('Не выбрана база'));
      return undefined;
    }
    const fields = world.base(baseId);
    if (!fields) add(id, tr('Выбранной базы больше нет'));
    return fields;
  };

  const checkForm = (id: string, form: FormField[]) => {
    for (const f of form) {
      if (!f.name.trim()) add(id, tr('У поля формы нет названия'));
      if ((f.type === 'list' || f.type === 'multi') && !f.options?.length) add(id, tr('У поля «{name}» нет вариантов', { name: f.name }));
      if (f.type === 'link' && (!f.linkBaseId || !world.base(f.linkBaseId))) add(id, tr('У поля «{name}» не выбрана база', { name: f.name }));
      if (f.default) checkOperand(id, f.default, tr('начальное значение поля «{name}»', { name: f.name }));
      checkPlain(id, f.default, tr('Поле «{name}»', { name: f.name }));
      checkBooked(id, f, form);
      checkChoice(id, f);
    }
    checkWhen(id, form);
  };
  /** Время для записи и бронь по дням. */
  const checkBooked = (id: string, f: FormField, form: FormField[]) => {
    // Прошлые версии форму запуска так не проверяли. Процесс, который в них опубликован, работает как работал, поэтому о старых правилах только предупреждаем.
    const before = id === 'start' && !!f.slot && !f.slot.service;
    const slot = slotProblem(f, form) ?? serviceProblem(f, form, world.base) ?? stayProblem(f, form);
    if (slot) add(id, slot, before);
    if (f.slot && !f.slot.same && f.slot.roles?.some((r) => !world.role(r))) add(id, tr('Поле «{name}»: выбранной роли больше нет', { name: f.name }), before);
    if (f.slot && !f.slot.same && f.slot.team && !world.team(f.slot.team)) add(id, tr('Поле «{name}»: выбранной команды больше нет', { name: f.name }), before);
    if (f.slot?.same) {
      const { baseId, fieldId } = sameSlot(f.slot.same);
      const source = world.base(baseId)?.find((x) => x.id === fieldId);
      if (source?.slot) sameTies(id, f, form, world.base(baseId)!, source);
      if (source?.type !== 'datetime') add(id, tr('Поле «{name}» берёт свободное время из поля базы, а его больше нет', { name: f.name }), before);
      else if (!source.slot) add(id, tr('Поле «{name}»: у поля базы «{source}» больше нет времени для записи', { name: f.name, source: source.name }), true);
      else if (source.slot.service && !f.slot.service) add(id, tr('Поле «{name}»: длительность записи у поля базы «{source}» зависит от услуги, а здесь её не выбирают. Все записи будут обычной длины', { name: f.name, source: source.name }), true);
    }
    if (f.stay?.same) {
      const { baseId, fieldId } = sameSlot(f.stay.same);
      const source = world.base(baseId)?.find((x) => x.id === fieldId && x.type === 'date' && x.stay);
      if (source) sameTies(id, f, form, world.base(baseId)!, source);
      else add(id, tr('Поле «{name}» берёт свободные дни из поля базы, а его больше нет', { name: f.name }));
    }
    if (f.outside?.many && form.some((x) => [x.slot?.by, x.stay?.by].includes(f.id))) add(id, tr('Поле «{name}»: одна запись или бронь занимает только одно, поэтому выбрать здесь несколько нельзя. Снимите отметку «Можно выбрать несколько»', { name: f.name }));
    if (f.stay?.where) checkFilter(id, f.stay.where, world.base(form.find((x) => x.id === f.stay!.by)?.linkBaseId ?? ''));
    if (f.slot?.where && !before) checkFilter(id, f.slot.where, world.base(form.find((x) => x.id === f.slot!.by)?.linkBaseId ?? ''));
  };
  /** Правила и занятость взяты из поля базы. Услуга и место в форме должны быть из тех же баз: у чужих строк свои минуты и своя занятость. */
  const sameTies = (id: string, f: FormField, form: FormField[], there: FieldDef[], source: FieldDef) => {
    const pair = (own: string | undefined, theirs: string | undefined) => [form.find((x) => x.id === own), there.find((x) => x.id === theirs)] as const;
    const differ = (a: FieldDef | undefined, b: FieldDef | undefined) => !!a && !!b && (a.type !== b.type || (a.type === 'link' && a.linkBaseId !== b.linkBaseId));
    const [service, theirs] = pair(f.slot?.service, source.slot?.service);
    if (differ(service, theirs)) add(id, tr('Поле «{name}»: услугу в поле «{field}» выбирают не из той базы, по которой считает «{source}». Свяжите его с той же базой', { name: f.name, field: service!.name, source: source.name }));
    const [by, near] = pair(f.slot?.by ?? f.stay?.by, source.slot?.by ?? source.stay?.by);
    // У времени для записи это бывает и в процессах прошлых версий: они работают как работали, поэтому здесь только предупреждение.
    if (differ(by, near)) add(id, tr('Поле «{name}»: в поле «{field}» выбирают не из той базы, что у «{source}», и занятость у них не общая. Свяжите его с той же базой', { name: f.name, field: by!.name, source: source.name }), !!f.slot);
    if (near && !by) add(id, tr('Поле «{name}»: у «{source}» занимают то, что выбрано в поле «{field}», а в этой форме его не выбирают, и занятость у них не общая. Добавьте такое же поле в форму и укажите его в настройках', { name: f.name, field: near.name, source: source.name }), !!f.slot);
  };
  /** Какие строки и кого можно выбрать, и согласие, на которое подходит только «Да». */
  const checkChoice = (id: string, f: FormField) => {
    const there = f.type === 'link' && f.where ? world.base(f.linkBaseId ?? '') : undefined;
    if (there) {
      checkFilter(id, f.where!, there);
      if (refsIn(f.where).some((r) => r.split('.')[1] === f.id && r.startsWith('data.'))) add(id, tr('Поле «{name}»: какие строки можно выбрать, не может зависеть от него самого', { name: f.name }));
    }
    if (f.type === 'link' && f.where && !f.where.items.length) add(id, tr('Поле «{name}»: добавьте условие, какие строки можно выбрать, или разрешите любую', { name: f.name }));
    if (f.type === 'user' && f.people && !limitsPeople(f.people)) add(id, tr('Поле «{name}»: выберите роль или команду, людей которых можно выбрать, или разрешите всех', { name: f.name }));
    if (f.type === 'user' && f.people?.roles?.some((r) => !world.role(r))) add(id, tr('Поле «{name}»: роли, из которой можно выбрать сотрудника, больше нет', { name: f.name }));
    if (f.type === 'user' && f.people?.team && f.people.team !== MINE && !world.team(f.people.team)) add(id, tr('Поле «{name}»: команды, из которой можно выбрать сотрудника, больше нет', { name: f.name }));
    if (f.type === 'bool' && f.onlyYes && !f.required && !f.requiredWhen?.items.length) add(id, tr('Поле «{name}»: «Подходит только „Да“» действует, когда поле обязательно. Сейчас его можно не заполнять', { name: f.name }), true);
  };
  /** «Показывать, когда…» и «обязательно, когда…»: условия на другие поля заявки. */
  const checkWhen = (id: string, form: FormField[]) => {
    const all = requestFields(def);
    const loop = showLoop(all);
    for (const f of form) {
      for (const when of [f.showWhen, f.requiredWhen]) if (when) checkFilter(id, when, all);
      if (loop?.id === f.id) add(id, tr('Показ поля «{name}» зависит от него самого', { name: f.name }));
    }
  };
  /** Деньги, у которых валюту выбирают в каждой строке, складываются только через набор курсов. */
  const checkRates = (id: string, field: FieldDef | undefined, rates: { setId: string | null } | null | undefined) => {
    if (rates?.setId && world.rateSet && !world.rateSet(rates.setId)) add(id, tr('Выбранного набора курсов больше нет'));
    if (field && typeOf(field) === 'money' && field.currencyField && !rates) add(id, tr('В строках могут быть суммы в разных валютах. Выберите набор курсов, иначе на таких строках заявка остановится'), true);
  };
  const checkSave = (id: string, save: { path: string; field: FormField }[]) => {
    for (const x of save) if (!x.path.trim() || !x.field.name.trim()) add(id, tr('Сохранение ответа заполнено не до конца'));
  };

  /** «Ждать», пока изменится строка: какая именно и что в ней должно стать верным. */
  const checkChange = (s: WaitStep) => {
    const target = s.target ?? 'source';
    const fields = s.baseId ? baseOf(s.id, s.baseId) : startBase;
    if (!s.baseId && !startBase) return add(s.id, tr('Не выбрано, за какой строкой следить'));
    if (target === 'source' && s.baseId && s.baseId !== startBaseId(def)) add(s.id, tr('Процесс начинается не со строки этой базы. Выберите, за какой строкой следить'));
    if (target === 'issued' && !steps.some((x) => x.kind === 'issue' && x.baseId === s.baseId)) add(s.id, tr('В процессе не выдают строки этой базы'));
    if (target.startsWith('step:')) {
      const from = locate(def.steps, target.slice(5))?.step;
      if (from?.kind !== 'record') add(s.id, tr('Шаг, за строкой которого следит заявка, удалён'));
      else if (from.baseId !== s.baseId) add(s.id, tr('Шаг, за строкой которого следит заявка, работает уже с другой базой. Выберите строку заново'));
      else checkRef(s.id, `step.${from.id}.rowId`);
    }
    if (target.startsWith('ref:')) checkRef(s.id, target.slice(4));
    if (!s.filter.items.length) add(s.id, tr('Не указано, чего ждать'));
    else if (fields) checkFilter(s.id, s.filter, fields);
  };

  /** Новая строка занимает время или дни, а поле, от которого зависит сколько, осталось пустым. */
  const untold = (s: RecordStep, f: FieldDef, fields: FieldDef[]) => {
    const empty = (id: string | undefined) => fields.find((x) => x.id === id && !x.initial && !s.set.some((y) => y.fieldId === id && y.op !== 'clear'));
    const service = f.slot?.serviceMinutes || f.slot?.serviceWho?.length ? empty(f.slot.service) : undefined;
    if (service) add(s.id, tr('Сколько длится «{name}» и кто принимает, зависит от поля «{service}», а этот шаг его не заполняет. В строке не будет видно, на какую услугу запись. Добавьте это поле в шаг', { name: f.name, service: service.name }), true);
    const until = empty(f.stay?.until);
    if (until) add(s.id, tr('Бронь «{name}» записывается без последнего дня, и заявка здесь остановится. Добавьте в шаг поле «{until}»', { name: f.name, until: until.name }), true);
  };
  /** Кто станет отвечать за строку. Ждать смены или искать замену этот шаг не умеет: он не останавливается. */
  const checkOwner = (s: RecordStep) => {
    const w = s.owner;
    if (!w) return;
    if (s.op === 'find') return add(s.id, tr('Найденной строке ответственного не назначить. Выберите «Изменить строку»'));
    const lead = ownerFieldOf(world.base(s.baseId ?? '') ?? []);
    if (lead && s.set.some((x) => x.fieldId === lead.id)) add(s.id, tr('За строку отвечает тот, кто записан в поле «{name}», а его заполняет этот же шаг. Выбор «Кто отвечает за строку» не подействует', { name: lead.name }), true);
    if (w.kind === 'external') return add(s.id, tr('Отвечать за строку может только сотрудник'));
    checkPerson(s.id, w);
    const turn = w.kind === 'ref' ? w.otherwise : w;
    const rule = lead?.people;
    if (turn?.kind === 'role' && limitsPeople(rule) && ((rule.roles?.length && !rule.roles.includes(turn.roleId)) || (rule.team && turn.team !== (rule.team === MINE ? 'request' : rule.team)))) add(s.id, tr('Поле «{name}», за которым следует ответственный, разрешает выбрать не всех. Из этой роли строки получат только те, кого оно разрешает', { name: lead!.name }), true);
    if (w.kind === 'ref' && !w.ref) add(s.id, tr('Не выбрано поле, из которого взять ответственного'));
    const from = w.kind === 'ref' ? steps.find((x) => x.id === doerStep(w.ref)) : undefined;
    if (w.kind === 'ref' && from && !w.otherwise && !refProblem(w.ref, s.id) && mayBeNobody(def, from.id, s.id)) add(s.id, tr('Заявка может прийти сюда, минуя шаг, исполнитель которого должен отвечать за строку. Выберите, кому отдать строку тогда'), true);
  };
  /** Есть ли ещё те, кого выбрали. */
  const checkPerson = (id: string, w: Executor) => {
    const role = (x: { roleId: string; team: string }, gone: string) => {
      if (!world.role(x.roleId)) add(id, gone);
      if (x.team !== 'request' && x.team !== 'any' && !world.team(x.team)) add(id, tr('Выбранной команды больше нет'));
    };
    const user = (userId: string) => { if (!world.user(userId)) add(id, tr('Выбранный сотрудник больше не работает')); };
    if (w.kind === 'role') role(w, tr('Выбранной роли больше нет'));
    if (w.kind === 'user') user(w.userId);
    if (w.kind === 'lead' && w.of !== undefined) {
      if (w.of) checkRef(id, w.of);
      else add(id, tr('Не выбрано поле, по которому найти руководителя команды'));
    }
    if (w.kind !== 'ref') return;
    checkRef(id, w.ref);
    if (w.otherwise?.kind === 'role') role(w.otherwise, tr('Роли, которой отдать шаг, если исполнителя нет, больше нет'));
    if (w.otherwise?.kind === 'user') user(w.otherwise.userId);
  };
  /** Ветки «Отправлено» и «Не вышло». */
  const checkSent = (s: MessageStep | MailStep) => {
    if (s.branches && s.branches.length !== 2) add(s.id, tr('У отправки должно быть две ветки: «Отправлено» и «Не вышло»'));
    else if (s.branches && !s.branches[1].steps.length) add(s.id, tr('Ветка «Не вышло» пустая: если отправить не получится, заявка просто пойдёт дальше. Укажите в ней, что сделать тогда'), true);
  };
  /** Автор решил, что делать, когда отправить не вышло. */
  const ready = (s: MessageStep | MailStep): boolean => !!s.branches?.[1]?.steps.length;

  const checkStep = (s: Step, root: boolean) => {
    guideProblems(s.guide).forEach((p) => add(s.id, p));
    const dues = ['due' in s && s.due, s.kind === 'wait' && s.within, s.kind === 'paper' && s.consent?.due];
    if (dues.some((d) => d && !('ref' in d) && d.work && d.unit !== 'min' && d.unit !== 'hour')) add(s.id, tr('Отметка «Считать только рабочие часы» действует у минут и часов, а у дней нет. Выходные и праздники пропускает срок в рабочих днях'), true);
    if (loops.has(s.id)) {
      if (NOT_IN_LOOP.includes(s.kind)) add(s.id, tr('Этого шага внутри «Для каждой строки» быть не может: строки обрабатываются без остановок. Если со строкой должны поработать люди, вынесите это в отдельный процесс и запустите его шагом «Другой процесс»'));
      if (s.kind === 'issue' && s.short === 'wait') add(s.id, tr('Внутри «Для каждой строки» ждать недостающих строк нельзя: выдавайте сколько есть'));
      if (s.kind === 'issue' && s.renew) add(s.id, tr('Внутри «Для каждой строки» забрать прежние строки нельзя: заявка на этот шаг не возвращается. Выберите «Оставить выданное и добавить новое»'));
      if (s.kind === 'message' && s.wait) add(s.id, tr('Внутри «Для каждой строки» ждать ответа клиента нельзя'));
      if (s.kind === 'ai' && s.check !== 'never') add(s.id, tr('Внутри «Для каждой строки» человек проверить ответ не сможет. Выберите «Никогда»: строка с неуверенным ответом попадёт в список ошибок'));
    }
    if ('late' in s || s.kind === 'approval') {
      if (s.due && 'ref' in s.due) {
        if (s.due.ref) checkRef(s.id, s.due.ref);
        else add(s.id, tr('Не выбрано поле, из которого взять срок'));
      }
      if (s.due && !('ref' in s.due) && s.due.shift && s.due.work) add(s.id, tr('Срок идёт либо по смене исполнителя, либо по рабочим часам компании. Оставьте одно'));
    }
    if ('who' in s) {
      const w = s.who;
      if (!w) {
        if ((s.kind !== 'money' || s.op === 'accrual') && !(s.kind === 'ai' && s.check === 'never')) {
          add(s.id, s.kind === 'notify' ? tr('Не выбрано, кому сообщить') : s.kind === 'issue' ? tr('Не выбрано, кому выдавать') : s.kind === 'money' ? tr('Не выбрано, кому начислить') : s.kind === 'ai' ? tr('Не выбрано, кто проверит ответ ИИ') : tr('Не выбрано, кто это делает'));
        }
      } else if (w.kind === 'role') {
        checkPerson(s.id, w);
        if (w.shift) {
          if (s.kind === 'notify' || s.kind === 'money') add(s.id, tr('Выбрать только тех, кто на смене, здесь нельзя: это умеют задача, подтверждение и выдача строк'));
          if (loops.has(s.id) && w.shift === 'wait') add(s.id, tr('Внутри «Для каждой строки» ждать смены нельзя. Выберите, кому отдать работу, когда на смене никого нет'));
          if (w.shift === 'wait' && 'due' in s && s.due && !('ref' in s.due) && !s.due.shift && (s.due.unit === 'min' || s.due.unit === 'hour')) add(s.id, tr('Пока шаг ждёт смены, срок уже идёт, и к началу смены задача может быть просрочена. Включите «Считать только часы смены»'), true);
        }
      } else if (w.kind === 'user' || w.kind === 'lead') checkPerson(s.id, w);
      else if (w.kind === 'ref') {
        checkPerson(s.id, w);
        const e = w.otherwise;
        const from = steps.find((x) => x.id === doerStep(w.ref));
        if (from && !e && !refProblem(w.ref, s.id) && mayBeNobody(def, from.id, s.id)) {
          const step = from.title?.trim() || ('action' in from && from.kind !== 'action' ? from.action.trim() : '') || tr('выбранный');
          add(s.id, s.kind === 'money' ? tr('Заявка может прийти сюда, минуя шаг «{step}», и начислить будет некому. Выберите, кому тогда', { step: plainText(step) }) : tr('Заявка может прийти сюда, минуя шаг «{step}»: тогда исполнителя не будет. Выберите, кому отдать работу', { step: plainText(step) }), true);
        }
      }
      else if (w.kind === 'external' && (s.kind === 'issue' || s.kind === 'money' || s.kind === 'notify' || s.kind === 'calculator' || s.kind === 'ai')) add(s.id, tr('Этот шаг нельзя назначить человеку без входа в CRM'));
    }
    switch (s.kind) {
      case 'task':
      case 'approval':
        if (!s.action.trim()) add(s.id, s.kind === 'task' ? tr('Не написано, что нужно сделать') : tr('Не написано, что подтверждает'));
        checkText(s.id, s.action);
        checkForm(s.id, s.form);
        if (s.kind === 'approval' && s.reject && !locate(def.steps, s.reject)) add(s.id, tr('Шаг, куда вернуть при отказе, удалён'));
        if (s.kind === 'approval' && s.reject) checkBack(s.id, s.reject);
        if (s.kind === 'approval' && s.branches) checkRefusal(s);
        break;
      case 'issue': {
        const fields = baseOf(s.id, s.baseId);
        if (fields) {
          checkFilter(s.id, s.filter, fields);
          if (s.editable.some((id) => !fields.some((f) => f.id === id))) add(s.id, tr('Сотрудник должен заполнять поле, которого уже нет'));
          if (!['new', 'old', 'random'].includes(s.order) && !fields.some((f) => f.id === s.order)) add(s.id, tr('Поля для порядка выдачи больше нет'));
        }
        if (s.repeat === 'scoped') {
          if (!s.scope.length) add(s.id, tr('Не выбрано, где не повторять строку'));
          s.scope.filter((x) => !['user', 'team', 'process'].includes(x)).forEach((r) => checkRef(s.id, r));
        }
        break;
      }
      case 'record': {
        const fields = baseOf(s.id, s.baseId);
        if (fields) {
          for (const x of s.set) {
            const f = fields.find((y) => y.id === x.fieldId);
            if (!f) add(s.id, tr('Записывается поле, которого уже нет'));
            else if (x.op === 'clear') {
              if (isComputed(f)) add(s.id, tr('Поле «{name}» считается само, очистить его нельзя', { name: f.name }));
              else if (f.required) add(s.id, tr('Поле «{name}» обязательное, очистить его нельзя. Запишите в него другое значение или выберите у поля базы «Можно не заполнять»', { name: f.name }));
              else if (f.requiredWhen?.items.length) add(s.id, tr('Поле «{name}» бывает обязательным. Если в этот момент оно окажется нужным, строка не изменится, а заявка остановится', { name: f.name }), true);
              if (s.op === 'create' && !f.required && !f.initial) add(s.id, tr('Поле «{name}» у новой строки и так пустое: уберите его из шага', { name: f.name }), true);
            }
            else {
              if (blank(x.value)) add(s.id, tr('Не заполнено: {name}. Чтобы сделать поле пустым, выберите «Очистить»', { name: f.name }));
              else checkOperand(s.id, x.value, f.name);
              checkPlain(s.id, x.value, tr('Поле «{name}»', { name: f.name }));
              if (isGathered(f)) add(s.id, tr('Поле «{name}» считается само, записать в него нельзя', { name: f.name }));
              if (s.op === 'create') untold(s, f, fields);
              if (x.min) checkOperand(s.id, x.min, tr('меньше чего «{name}» стать не может', { name: f.name }));
              if (((x.op ?? 'set') !== 'set' || x.min) && !['number', 'money'].includes(f.type)) add(s.id, tr('Прибавлять, отнимать и ставить нижнюю границу можно только у числа и денег, а «{name}» другого типа', { name: f.name }));
            }
          }
          // Не ошибка: старый процесс опубликуется как раньше. Но без этого поля живая заявка остановится.
          if (s.op === 'create') for (const f of fields) if (f.required && !f.initial && !f.showWhen?.items.length && !isComputed(f) && !(f.owner && s.owner) && !s.set.some((x) => x.fieldId === f.id)) add(s.id, tr('Поле «{name}» в этой базе обязательное, а шаг его не заполняет: строка не сохранится. Запишите в него значение или сделайте поле необязательным', { name: f.name }), true);
          if (s.op !== 'update' && s.set.some((x) => x.op === 'add' || x.op === 'sub')) add(s.id, tr('Прибавить и отнять можно только у строки, которая уже есть. Выберите «Изменить строку»'));
          if (s.branches && (s.op !== 'update' || !s.set.some((x) => x.min))) add(s.id, tr('Ветка «Не хватило» никогда не сработает: укажите, меньше чего значение стать не может'));
          if (s.op === 'find' || s.target === 'filter') {
            if (s.op !== 'create' && !s.filter.items.length) add(s.id, tr('Не указано, какую строку искать'));
            checkFilter(s.id, s.filter, fields);
          }
        }
        checkOwner(s);
        if (s.op !== 'find' && !s.set.length && !s.owner) add(s.id, tr('Не указано, какие значения записать'));
        if (s.op === 'update') {
          if (s.target === 'source' && !startBaseId(def)) add(s.id, tr('Процесс начинается не со строки базы. Выберите, какую строку изменить'));
          if (s.target === 'issued' && !steps.some((x) => x.kind === 'issue')) add(s.id, tr('В процессе не выдают строки'));
          if (s.target.startsWith('step:') && !locate(def.steps, s.target.slice(5))) add(s.id, tr('Шаг, чью строку нужно изменить, удалён'));
        }
        break;
      }
      case 'money':
        if (s.op !== 'accrual') {
          if (!s.categoryId || !world.category(s.categoryId)) add(s.id, tr('Не выбрана статья'));
          if (!s.accountId || !world.account(s.accountId)) add(s.id, tr('Не выбран счёт'));
        }
        checkOperand(s.id, s.amount, tr('сумма'));
        if (s.op !== 'accrual' && s.day && !('value' in s.day)) checkOperand(s.id, s.day, tr('день операции'));
        checkText(s.id, s.comment);
        break;
      case 'calc':
        if (!s.field.name.trim()) add(s.id, tr('Не указано, как назвать результат'));
        checkExpr(s.id, s.expr);
        break;
      case 'convert':
        checkOperand(s.id, s.amount, tr('сумма'));
        if (s.from) checkOperand(s.id, s.from, tr('исходная валюта'));
        checkOperand(s.id, s.to, tr('валюта результата'));
        if (s.to && 'ref' in s.to && !s.to.ref.startsWith('data.')) add(s.id, tr('Валюту результата выберите из полей заявки или укажите постоянную'));
        for (const o of [s.from, s.to]) if (o && 'value' in o && o.value && world.currency && !world.currency(String(o.value))) add(s.id, tr('Валюты «{code}» нет в списке', { code: String(o.value) }));
        if (s.rate.kind === 'value') checkOperand(s.id, s.rate.value, tr('курс'));
        else if (s.rate.setId && world.rateSet && !world.rateSet(s.rate.setId)) add(s.id, tr('Выбранного набора курсов больше нет'));
        if (!s.field.name.trim()) add(s.id, tr('Не указано, как назвать результат'));
        break;
      case 'each': {
        const fields = baseOf(s.id, s.baseId);
        if (fields) {
          checkFilter(s.id, s.filter, fields);
          if (!['new', 'old'].includes(s.order) && !fields.some((f) => f.id === s.order)) add(s.id, tr('Поля, по которому упорядочены строки, больше нет'));
        }
        if (!whole(s.limit, 1, MAX_LOOP)) add(s.id, tr('Строк за один раз может быть от 1 до {n}', { n: MAX_LOOP }));
        if (s.branches.length !== 1) add(s.id, tr('У шага «Для каждой строки» должна быть ровно одна ветка'));
        else if (!s.branches[0].steps.length) add(s.id, tr('Не указано, что сделать с каждой строкой'));
        if (s.sum) {
          const [root, name, part] = s.sum.split('.');
          const f = root === 'step' && name === s.id ? fields?.find((x) => x.id === part) : root === 'data' ? requestFields(def).find((x) => x.id === name) : undefined;
          if (!f) add(s.id, tr('Поля, которое нужно сложить, больше нет'));
          else if (!countable(f)) add(s.id, tr('Сложить «{name}» нельзя: это не число и не сумма', { name: f.name }));
          checkRef(s.id, s.sum, s);
          checkRates(s.id, f, s.rates);
        }
        break;
      }
      case 'total': {
        const fields = baseOf(s.id, s.baseId);
        if (!s.field.name.trim()) add(s.id, tr('Не указано, как назвать результат'));
        if (!fields) break;
        checkFilter(s.id, s.filter, fields);
        if (s.op === 'count') break;
        const f = fields.find((x) => x.id === s.of);
        if (!s.of) add(s.id, tr('Не выбрано, по какому полю считать'));
        else if (!f) add(s.id, tr('Поля, по которому считаем, больше нет'));
        else if ((s.op === 'sum' || s.op === 'avg') && !countable(f)) add(s.id, tr('Сложить «{name}» нельзя: это не число и не сумма', { name: f.name }));
        else if ((s.op === 'min' || s.op === 'max') && !countable(f) && !['date', 'datetime'].includes(typeOf(f))) add(s.id, tr('У поля «{name}» нет наименьшего и наибольшего значения: выберите число, сумму или дату', { name: f.name }));
        else if (countable(f) && countable(s.field) && typeOf(f) !== s.field.type) add(s.id, typeOf(f) === 'money' ? tr('Результат этого подсчёта деньги, а поле для него числовое') : tr('Результат этого подсчёта число, а поле для него денежное'));
        if (s.order && !s.order.startsWith('@') && !fields.some((x) => x.id === s.order)) add(s.id, tr('Поля, по которому упорядочены строки, больше нет'));
        checkRates(s.id, f, s.rates);
        break;
      }
      case 'answer':
        for (const x of s.accept) {
          if (!x.path.trim() || (needsValue(x.op) && (isDyn(x.value) ? !x.value.ref : isEmpty(x.value as never)))) add(s.id, tr('Не дописано, какой ответ подходит'));
          if (isDyn(x.value)) checkRef(s.id, x.value.ref);
        }
        checkSave(s.id, s.save);
        if (s.sign) {
          if (!s.sign.secret) add(s.id, tr('Не выбран секрет, которым сервис подписывает ответ'));
          else if (!world.secret(s.sign.secret)) add(s.id, tr('Секрета «{secret}» нет в настройках', { secret: s.sign.secret }));
          if (!/^[\w-]+$/.test(s.sign.header.trim())) add(s.id, tr('Не указано, в каком заголовке приходит подпись'));
        }
        if (s.branches.length !== 2) add(s.id, tr('У ожидания ответа должно быть две ветки: «Ответ пришёл» и «Не ответили»'));
        else if (!s.due && s.branches[1].steps.length) add(s.id, tr('Заявка ждёт без срока, поэтому ветка «Не ответили» никогда не сработает'));
        if (!steps.some((x) => x.id !== s.id && JSON.stringify(x).includes(`step.${s.id}.url`))) add(s.id, tr('Адрес для ответа никуда не отправлен. Вставьте его в «Запрос в сервис», который стоит раньше этого шага'), true);
        break;
      case 'http':
        if (!/^https?:\/\/\S+/.test(s.url)) add(s.id, tr('Адрес должен начинаться с https://'));
        [s.url, s.body, ...s.headers.map((h) => h.value)].forEach((t) => checkText(s.id, t));
        if (s.secret && !world.secret(s.secret)) add(s.id, tr('Секрета «{secret}» нет в настройках', { secret: s.secret }));
        checkSave(s.id, s.save);
        break;
      case 'tool': {
        for (const x of s.inputs) {
          if ('text' in x) checkText(s.id, x.text);
          else checkOperand(s.id, x.value, x.path);
        }
        checkSave(s.id, s.save);
        if (!whole(s.seconds, 5, 120)) add(s.id, tr('Ждать ответа сервиса можно от 5 до 120 секунд'));
        if (!s.connectionId) {
          add(s.id, tr('Не выбран сервис'));
          break;
        }
        if (!world.service) break;
        const service = world.service(s.connectionId);
        const tool = service?.tools.find((x) => x.name === s.tool);
        if (!service) add(s.id, tr('Выбранный сервис больше не подключён'));
        else if (!s.tool) add(s.id, tr('Не выбрано, что сделать в сервисе'));
        else if (!tool) add(s.id, tr('Инструмент «{name}» сервиса «{service}» не разрешён. Его включает администратор в «Настройках», «Сервисы»', { name: s.tool, service: service.name }));
        if (tool?.unseen) add(s.id, tr('Сервис «{name}» после переноса настройки ещё не проверяли. Администратор делает это в «Настройках», «Сервисы»', { name: service!.name }));
        const fields = toolFields(tool?.input);
        if (tool && !tool.unseen) for (const x of s.inputs) if (!fields.some((f) => f.path === x.path)) add(s.id, tr('Сервис больше не принимает поле «{name}»', { name: x.path }));
        for (const f of fields) if (f.required && !s.inputs.some((x) => x.path === f.path && !('text' in x && !x.text.trim()))) add(s.id, tr('Не заполнено: {name}', { name: f.name }));
        break;
      }
      case 'ai':
        if (world.aiOn === false) add(s.id, tr('ИИ внутри CRM выключен. Включает его администратор в «Настройках», «ИИ»'));
        else if (world.aiReady === false) add(s.id, tr('ИИ ещё не подключён: администратор делает это в «Настройках», «ИИ»'));
        if (!s.task.trim()) add(s.id, tr('Не написано, что нужно сделать'));
        checkText(s.id, s.task);
        s.give.forEach((r) => (r ? checkRef(s.id, r) : add(s.id, tr('Не выбрано, какое поле передать'))));
        if (!aiRefs(s).length && !s.talk) add(s.id, tr('Не выбрано, что передать ИИ: поля, файлы или переписку'));
        if (!whole(s.talk, 0, MAX_TALK)) add(s.id, tr('Сообщений переписки можно передать не больше {n}', { n: MAX_TALK }));
        if (!s.fill.length) add(s.id, tr('Не указано, какие поля заполнить'));
        checkForm(s.id, s.fill);
        for (const f of s.fill) if (f.pick || !AI_FIELDS.includes(f.type)) add(s.id, tr('Поле «{name}» ИИ заполнить не может: сотрудников, строки и файлы выбирает человек', { name: f.name }));
        break;
      case 'condition': {
        if (!s.question.trim()) add(s.id, tr('Не написано, что проверяем'));
        let shares = 0;
        s.branches.forEach((b, i) => {
          if (b.share) {
            checkOperand(s.id, b.share, tr('доля ветки «{name}»', { name: b.label }));
            const n = 'value' in b.share ? Number(b.share.value) : 0;
            if (!(n >= 0 && n <= 100)) add(s.id, tr('Доля ветки «{name}» должна быть от 0 до 100 процентов', { name: b.label }));
            else if (!b.rule?.items.length) shares += n;
          }
          if (i === s.branches.length - 1) {
            if (b.share) add(s.id, tr('Последней ветке доля не нужна: в неё идут все остальные заявки'));
            return;
          }
          if (b.rule?.items.length) checkFilter(s.id, b.rule);
          else if (!b.share) add(s.id, tr('В ветке «{label}» нет условия', { label: b.label }));
        });
        if (shares > 100) add(s.id, tr('Доли веток вместе больше 100 процентов'));
        break;
      }
      case 'parallel':
        for (const b of s.branches) if (!b.steps.length) add(s.id, tr('Ветка «{label}» пустая', { label: b.label }));
        break;
      case 'wait':
        if (s.mode === 'date') {
          if (!s.until) add(s.id, tr('Не выбрано, до какой даты ждать'));
          checkRef(s.id, s.until);
        }
        if (s.mode === 'change') checkChange(s);
        if (s.branches && !(s.mode === 'change' && s.within)) add(s.id, tr('Ветка «Не дождались» никогда не сработает: укажите, сколько ждать изменения строки'));
        else if (s.branches && s.branches.length !== 2) add(s.id, tr('У ожидания со сроком должно быть две ветки: «Дождались» и «Не дождались»'));
        break;
      case 'notify':
        if (!s.text.trim()) add(s.id, tr('Пустой текст уведомления'));
        checkText(s.id, s.text);
        break;
      case 'message':
        if (!s.text.trim() && !s.files.length) add(s.id, tr('Пустое сообщение клиенту'));
        checkText(s.id, s.text);
        if (s.template && !s.template.id) add(s.id, tr('Не выбран шаблон на случай, когда обычный текст не примут'));
        else if (s.template?.values.some((v) => !v.trim())) add(s.id, tr('Шаблон не заполнен до конца: впишите, что подставить в каждое место'));
        s.template?.values.forEach((v) => checkText(s.id, v));
        s.files.forEach((r) => checkRef(s.id, r));
        if (s.wait && !s.reply?.name.trim()) add(s.id, tr('Не указано, как назвать ответ клиента'));
        if (s.to === '') add(s.id, tr('Не выбрано, кому написать'));
        else checkRef(s.id, s.to);
        checkSent(s);
        if (world.talkReady === false && !s.template && writesFirst(def, s) && ready(s)) add(s.id, tr('Написать клиенту первыми пока нечем, поэтому заявки пойдут по ветке «Не вышло». Почту и другие каналы подключает администратор в «Настройках»'), true);
        break;
      case 'mail': {
        checkOperand(s.id, s.to, tr('кому отправить письмо'));
        if (s.to && 'value' in s.to && s.to.value && !oneAddress(s.to.value)) add(s.id, tr('Получатель записан неверно: нужен один адрес, например info@example.com'));
        if (!s.subject.trim()) add(s.id, tr('У письма нет темы'));
        if (!s.text.trim() && !s.files.length) add(s.id, tr('Письмо пустое: напишите текст или приложите файл'));
        checkText(s.id, s.subject);
        checkText(s.id, s.text);
        s.files.forEach((r) => checkRef(s.id, r));
        const box = s.mailboxId ? world.mailbox?.(s.mailboxId) : undefined;
        checkSent(s);
        if (world.mailReady === false && ready(s)) add(s.id, tr('Почта ещё не подключена, поэтому письма не уйдут, а заявки пойдут по ветке «Не вышло». Ящик добавляет администратор в «Настройках», «Почта»'), true);
        else if (world.mailReady === false) add(s.id, tr('Почта ещё не подключена. Ящик добавляет администратор в «Настройках», «Почта»'));
        else if (s.mailboxId && world.mailbox && !box) add(s.id, tr('Выбранного почтового ящика больше нет'));
        if (s.bulk || loops.has(s.id)) add(s.id, tr('Это рассылка. Отправлять её можно только тем, кто согласился получать от вас письма. В письме будет ссылка «Отписаться», а отписавшиеся его не получат'), true);
        break;
      }
      case 'paper': {
        const p = s.paperId ? world.paper?.(s.paperId) : undefined;
        if (!s.paperId) add(s.id, tr('Не выбран шаблон документа'));
        else if (world.paper && !p) add(s.id, tr('Выбранного шаблона документа больше нет или он в архиве'));
        checkRef(s.id, s.row);
        if (s.field && !s.field.name.trim()) add(s.id, tr('Не указано, как назвать поле с документом'));
        if (p?.def.source.kind === 'process' && world.processId && p.def.source.processId !== world.processId) add(s.id, tr('Шаблон «{name}» сделан для другого процесса', { name: p.name }));
        if (p && !(s.format === 'both' ? p.def.formats.length : p.def.formats.includes(s.format))) add(s.id, tr('Шаблон «{name}» не даёт файл выбранного вида. Включите этот вид в шаблоне или выберите другой здесь', { name: p.name }));
        if (!s.consent) break;
        if (loops.has(s.id)) add(s.id, tr('Ждать согласия внутри «Для каждой строки» нельзя: запустите для каждой строки отдельный процесс'));
        if (s.format === 'word' || (p && !p.def.formats.includes('pdf'))) add(s.id, tr('Для согласия нужен PDF: клиент открывает именно его'));
        if (s.consent.to) checkOperand(s.id, s.consent.to, tr('куда прислать код'));
        if (s.branches?.length !== 2) add(s.id, tr('У документа с согласием должно быть две ветки: «Согласен» и «Не согласился»'));
        break;
      }
      case 'subprocess':
        if (!s.processId) add(s.id, tr('Не выбран процесс'));
        else if (s.processId === world.processId) add(s.id, tr('Процесс запускает сам себя'));
        else if (!world.process(s.processId)) { const name = world.draftName?.(s.processId); add(s.id, name ? tr('Сначала опубликуйте процесс «{name}»: этот шаг его запускает', { name }) : tr('Выбранный процесс не опубликован или удалён')); }
        s.inputs.forEach((x) => { checkOperand(s.id, x.value, tr('значение для процесса')); checkPlain(s.id, x.value, tr('Значение для процесса')); });
        break;
      case 'action': {
        const info = world.action(s.action);
        if (!info) add(s.id, s.action ? tr('Такого действия больше нет') : tr('Не выбрано действие'));
        for (const f of info?.inputs ?? []) if (f.required || s.inputs[f.id]) checkOperand(s.id, s.inputs[f.id], f.name.toLowerCase());
        if (info?.off) add(s.id, info.off);
        // Валюта одна на всех: о ней достаточно сказать у первого шага, которому она нужна.
        if (info?.wants && !out.some((i) => i.text === info.wants)) add(s.id, info.wants, true);
        const said = info?.template ? s.inputs[info.template] : undefined;
        if (said && 'value' in said && typeof said.value === 'string') checkText(s.id, said.value);
        break;
      }
      case 'code': {
        const wrong = codeProblem(s.code, s.inputs.map((x) => x.name)) ?? codeProblem(s.code, s.outputs.map((x) => x.key));
        if (wrong) add(s.id, wrong);
        for (const x of s.inputs) if (!('value' in x.value)) checkOperand(s.id, x.value, x.name);
        if (!s.outputs.length) add(s.id, tr('Не указано, что код возвращает'));
        if (s.outputs.some((x) => !x.field.name.trim())) add(s.id, tr('У результата кода нет названия'));
        break;
      }
      case 'calculator': {
        if (!s.action.trim()) add(s.id, tr('Не написано, что нужно сделать'));
        checkText(s.id, s.action);
        checkForm(s.id, s.inputs.flatMap((x) => ('field' in x ? [x.field] : [])));
        const c = s.calculatorId ? world.calculator?.(s.calculatorId, s.version) : undefined;
        if (!s.calculatorId) add(s.id, tr('Не выбран калькулятор'));
        else if (c === undefined) add(s.id, tr('Выбранного калькулятора больше нет'));
        for (const x of s.inputs) {
          const f = c?.fields.find((y) => y.id === x.key);
          if (c && !f) add(s.id, tr('В калькуляторе нет поля «{name}», которое заполняет этот шаг', { name: 'field' in x ? x.field.name : x.key }));
          if ('value' in x) {
            if ('value' in x.value) add(s.id, tr('Поле «{name}»: выберите значение из заявки или формулу', { name: f?.name ?? x.key }));
            else checkOperand(s.id, x.value, f?.name ?? x.key);
          }
        }
        for (const f of c?.fields ?? []) if (f.required && !s.inputs.some((x) => x.key === f.id)) add(s.id, tr('Не указано, откуда взять поле калькулятора «{name}»', { name: f.name }));
        if (!s.outputs.length) add(s.id, tr('Не выбрано, что сохранить из расчёта'));
        for (const x of s.outputs) {
          if (!x.field.name.trim()) add(s.id, tr('Не указано, как назвать результат'));
          if (c && !c.lines.some((l) => l.id === x.key)) add(s.id, tr('В калькуляторе нет строки для поля «{name}»', { name: x.field.name }));
        }
        break;
      }
      case 'goto':
        if (!s.target) add(s.id, tr('Не выбрано, на какой шаг вернуть'));
        else if (!locate(def.steps, s.target)) add(s.id, tr('Шаг, на который вернуть, удалён'));
        else checkBack(s.id, s.target);
        if (root) add(s.id, tr('Процесс всегда идёт назад и не может закончиться'));
        break;
    }
  };

  const checkList = (list: Step[], root: boolean) => {
    let closed = false;
    for (const s of list) {
      if (closed) add(s.id, tr('Сюда заявка никогда не дойдёт'));
      checkStep(s, root);
      for (const b of branchesOf(s)) checkList(b.steps, false);
      if (endsHere(s)) closed = true;
    }
  };

  if (def.start.kind === 'row') {
    const fields = baseOf('start', def.start.baseId);
    if (fields) checkFilter('start', def.start.filter, fields);
    if (def.start.on === 'change' && !def.start.filter.items.length) add('start', tr('Не указано, какое изменение запускает процесс'));
  }
  if (def.start.kind === 'date') checkDateStart(def.start);
  if (def.start.kind === 'schedule') checkSchedule(def.start);
  if (def.start.kind === 'webhook') checkHook(def.start);
  if ((def.start.kind === 'client' || def.start.kind === 'mail') && def.start.baseId && !startBase) add('start', tr('Выбранной базы клиентов больше нет'));
  if (def.start.kind === 'client' && world.channel) {
    for (const id of def.start.channels) {
      const c = world.channel(id);
      if (!c || c.off) add('start', tr('Канал «{name}» не подключён, и заявки оттуда не начнутся. Подключает его администратор в «Настройках», «Каналы»', { name: !c ? id : c.oneByOne && c.note ? `${c.name}, ${c.note}` : c.name }), true);
    }
  }
  if (def.start.kind === 'mail') {
    checkFilter('start', def.start.filter);
    const box = def.start.mailboxId ? world.mailbox?.(def.start.mailboxId) : undefined;
    if (world.mailReady === false) add('start', tr('Почта ещё не подключена. Ящик добавляет администратор в «Настройках», «Почта»'));
    else if (def.start.mailboxId && world.mailbox && !box) add('start', tr('Выбранного почтового ящика больше нет'));
    else if (box && !box.reads) add('start', tr('Ящик «{name}» только отправляет письма. Выберите другой или впишите ему сервер входящей почты', { name: box.name }));
    if (def.start.robots && !def.start.filter.items.length) add('start', tr('Вы берёте и письма программ, а условий нет: заявку создаст каждая рассылка и каждое уведомление'), true);
  }
  guideProblems(def.guide).forEach((p) => add('start', p));
  if (def.form.some((f) => !f.name.trim())) add('start', tr('У поля формы нет названия'));
  checkWhen('start', def.form);
  def.form.forEach((f) => {
    checkBooked('start', f, def.form);
    checkChoice('start', f);
  });
  checkText('start', def.title);
  if (def.teams && !def.teams.length) add('start', tr('Не выбрана ни одна команда'));
  if (!def.steps.length) add('start', tr('В процессе ещё нет ни одного шага'));
  checkList(def.steps, true);
  return out;

  /** «Из другого сервиса»: куда класть присланное, какие сообщения брать и как их проверять. */
  function checkHook(s: HookStart) {
    for (const t of s.take ?? []) {
      const f = def.form.find((x) => x.id === t.field);
      if (!f) add('start', tr('Значение «{path}» некуда положить: такого поля в форме нет', { path: t.path }));
      else if (f.type === 'link') {
        const fields = f.linkBaseId ? world.base(f.linkBaseId) : undefined;
        const set = t.rows?.set ?? [];
        if (!set.length) add('start', tr('Поле «{name}»: выберите, что записать в новые строки базы', { name: f.name }));
        else if (!fields) add('start', tr('База поля «{name}» удалена', { name: f.name }));
        else {
          if (set.some((x) => !fields.some((y) => y.id === x.field && HOOK_TYPES.includes(y.type)))) add('start', tr('Поле «{name}»: в новую строку записывается поле базы, которого уже нет или которое нельзя взять из сообщения', { name: f.name }));
          if (set.some((x) => !x.path)) add('start', tr('Поле «{name}»: для поля новой строки не выбрано, откуда взять значение', { name: f.name }));
          if (t.rows!.key && !set.some((x) => x.field === t.rows!.key)) add('start', tr('Поле «{name}»: чтобы узнать прежнюю строку, это же поле нужно взять из сообщения', { name: f.name }));
        }
      } else if (t.rows || f.pick || !HOOK_TYPES.includes(f.type)) add('start', tr('Поле «{name}» нельзя заполнить из сообщения другого сервиса', { name: f.name }));
    }
    if (s.take?.length) for (const f of def.form) if (f.required && !f.default && HOOK_TYPES.includes(f.type) && !f.pick && !s.take.some((t) => t.field === f.id)) add('start', tr('Обязательное поле «{name}» из сообщения не берётся: без него заявка не начнётся', { name: f.name }), true);
    for (const x of s.accept ?? []) if (!x.path.trim() || (needsValue(x.op) && isEmpty(x.value))) add('start', tr('Не дописано, какие сообщения брать'));
    if (s.once === '') add('start', tr('Не выбран номер, по которому узнаётся повтор сообщения'));
    if (s.sign) {
      if (!s.sign.secret) add('start', tr('Не выбран секрет, по которому проверяется отправитель'));
      else if (!world.secret(s.sign.secret)) add('start', tr('Секрета «{secret}» нет в настройках', { secret: s.sign.secret }));
      else {
        const wrong = world.badSecret?.(s.sign.secret, s.sign.way);
        if (wrong) add('start', wrong);
      }
      const names = s.sign.way === 'word' ? [s.sign.in === 'header' ? s.sign.name : 'x'] : s.sign.way === 'standard' ? [] : [s.sign.header, ...(s.sign.way === 'hmac' && s.sign.time ? [s.sign.time] : [])];
      if (names.some((x) => !/^[\w-]+$/.test(x.trim())) || (s.sign.way === 'word' && !s.sign.name.trim())) add('start', s.sign.way === 'word' ? tr('Не указано, где приходит секретное слово') : tr('Не указано, в каком заголовке приходит подпись'));
      if (s.sign.way === 'hmac' && s.sign.over && !s.sign.over.includes('{body}')) add('start', tr('В подписанной строке должно быть само сообщение: {body}'));
      if (s.sign.way === 'hmac' && s.sign.over?.includes('{time}') && !s.sign.time) add('start', tr('В подписанной строке есть время. Укажите заголовок, в котором оно приходит'));
    }
    if (s.check?.word) {
      if (!s.check.word.name.trim() || !s.check.word.secret) add('start', tr('Не указано слово, которое сервис пришлёт вместе с проверкой адреса'));
      else if (!world.secret(s.check.word.secret)) add('start', tr('Секрета «{secret}» нет в настройках', { secret: s.check.word.secret }));
    }
  }

  function checkRefusal(s: ApprovalStep) {
    if (s.branches!.length !== 2) return add(s.id, tr('У подтверждения с веткой «Отказ» должно быть две ветки: «Подтверждено» и «Отказ»'));
    if (s.reject) add(s.id, tr('Выберите что-то одно: вернуть заявку на шаг или пойти по ветке «Отказ»'));
    const [, no] = s.branches!;
    if (closesAfter(s, no.id)) {
      if (!no.steps.length) add(s.id, tr('В ветке «Отказ» нет шагов: заявка сразу закроется отказом'), true);
      return;
    }
    // После ветки заявка идёт туда же, куда и согласованная: деньги и права не должны измениться по ошибке.
    const known = new Map<Ref, Json>([[`step.${s.id}.${DECISION.id}`, 'reject']]);
    const own = new Set(allSteps(no.steps).map((x) => x.id));
    const { reached } = explore(def, { branch: no, of: s }, { known, stop: (x) => x.id === s.id });
    for (const x of steps) if (reached.has(x.id) && !own.has(x.id) && (x.kind === 'money' || x.kind === 'action')) add(x.id, tr('Этот шаг выполнится и после отказа на шаге «{step}». Если так нельзя, проверьте решение шагом «Условие»', { step: plainText(s.title?.trim() || s.action.trim() || tr('Подтверждение')) }), true);
  }
  function checkDateStart(s: DateStart) {
    const fields = baseOf('start', s.baseId);
    if (!fields) return;
    checkFilter('start', s.filter, fields);
    const f = fields.find((x) => x.id === s.field);
    if (!s.field) return add('start', tr('Не выбрана дата, по которой начинается процесс'));
    if (!f) return add('start', tr('Поля с датой, по которой начинается процесс, больше нет'));
    if (!['date', 'datetime'].includes(typeOf(f))) return add('start', tr('Поле «{name}» не дата, начать по нему процесс нельзя', { name: f.name }));
    const day = typeOf(f) === 'date';
    if (!whole(s.shift.n, 0, 1000)) add('start', tr('За сколько до даты или через сколько после неё: нужно целое число от 0 до 1000'));
    if (day && (s.shift.unit === 'min' || s.shift.unit === 'hour')) add('start', tr('В поле «{name}» только дата без времени, поэтому считать можно днями, неделями и месяцами', { name: f.name }));
    if (s.time === null ? day : !TIME.test(s.time)) add('start', tr('Не указано, во сколько начинать'));
  }
  function checkSchedule(s: ScheduleStart) {
    if (s.every === 'min' && !whole(s.n, 5, 720)) add('start', tr('Запускать можно не чаще, чем раз в 5 минут, и не реже, чем раз в 720 минут'));
    if (s.every === 'hour' && !whole(s.n, 1, 24)) add('start', tr('Часов между запусками может быть от 1 до 24'));
    if (s.every === 'day' || s.every === 'week' || s.every === 'month') {
      if (!TIME.test(s.time)) add('start', tr('Не указано, во сколько начинать'));
    }
    if (s.every === 'week' && !s.days && !whole(s.day, 1, 7)) add('start', tr('Не выбран день недели'));
    if (s.every === 'month' && !s.last && !whole(s.day, 1, 28)) add('start', tr('Число месяца может быть от 1 до 28. Для конца месяца выберите «последний день»'));
    if (s.days && (!s.days.length || s.days.some((d) => !whole(d, 1, 7)))) add('start', tr('Не выбраны дни недели'));
  }
}
