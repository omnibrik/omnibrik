// Кому что видно в процессе. Правило стоит у поля, а считает его одна функция showOf: ею пользуются сервер, «Посмотреть глазами» в конструкторе и ИИ-агент.
import { exprRefs } from './expr.ts';
import { isCovered, isMasked, MASK_TYPES, type FieldDef, type Json } from './fields.ts';
import { mark, tr } from './i18n.ts';
import { textRefs, type Executor, type FormField, type ProcessDef, type Ref, type Step } from './process.ts';
import { allSteps, editStep, fieldsOfStep, formOf, requestFields } from './tree.ts';

/** Сколько человек видит. filled: только «Заполнено»; none: поля нет совсем, даже названия. */
export type Show = 'none' | 'filled' | 'dots' | 'full';
export const SHOWN = { full: mark('Целиком'), dots: mark('Точками'), filled: mark('Заполнено'), none: mark('Не видит') } as const satisfies Record<Show, string>;
export const SHOW_IDS = Object.keys(SHOWN) as [Show, ...Show[]];

/**
 * Кем человек приходится заявке. step:<id>: исполнитель этого шага, role:<id>: любой с этой ролью.
 * client: клиент в кабинете, в сообщении и в письме. service: другие сервисы, модули и ИИ. Эти двое заявку не открывают, поэтому на них rest не распространяется, см. showOutside.
 */
export type Viewer = 'starter' | 'filler' | 'doers' | `step:${string}` | `role:${string}` | 'lead' | 'owner' | 'watch' | 'client' | 'service';
export const VIEWER = /^(starter|filler|doers|lead|owner|watch|client|service|(step|role):[\w.-]{1,80})$/;
export type OpenBy = 'no' | 'button' | 'login';
export const OPEN_BY = { no: mark('Нельзя'), button: mark('Кнопкой, с записью в журнал'), login: mark('Кнопкой, после подтверждения входа') } as const satisfies Record<OpenBy, string>;
export interface Later {
  do: 'keep' | 'dots' | 'erase';
  days: number;
}
export const LATER = { keep: mark('Хранить'), dots: mark('Закрыть точками'), erase: mark('Стереть насовсем') } as const satisfies Record<Later['do'], string>;

/** Правило поля. Нет правила: поле видят все, кому видна заявка, личное только роли с правом на личные данные, а секрет и закрытую часть открывают кнопкой. */
export interface FieldSight {
  /** Человек подходит под несколько строк: действует самая широкая. */
  who: { who: Viewer; show: Show }[];
  /** Всем остальным, кто видит заявку. */
  rest: Show;
  /** Как открывают точки. Нет значения: как решено в компании. */
  open?: OpenBy;
  /** Кто может открыть точки. Нет значения: как решено в компании. */
  opens?: Viewer[];
  /** Что делать со значением, когда после закрытия заявки пройдёт столько дней. */
  later?: Later;
}

const ORDER: Show[] = ['none', 'filled', 'dots', 'full'];
export const widest = (a: Show, b: Show): Show => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);
export const narrowest = (a: Show, b: Show): Show => (ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b);
export const OUTSIDE: Viewer[] = ['client', 'service'];
export const seeOf = (f: FieldDef | undefined): FieldSight | undefined => (f as FormField | undefined)?.see;

export function showFor(see: FieldSight, touches: ReadonlySet<Viewer>): Show {
  const mine = see.who.filter((x) => touches.has(x.who)).map((x) => x.show);
  return mine.length ? mine.reduce(widest) : see.rest;
}
/** Уровень для текста, который один на всех: названия заявки, журнала, уведомления группе. Шире, чем у самого закрытого зрителя, он быть не может. */
export const commonShow = (see: FieldSight): Show => see.who.filter((x) => !OUTSIDE.includes(x.who)).map((x) => x.show).reduce(narrowest, see.rest);
/** Поле, которое в общем тексте закрыто: там его прочитали бы и те, кому оно не открыто. */
export const hushed = (f: FieldDef | undefined): boolean => {
  const see = seeOf(f);
  return !!see && commonShow(see) !== 'full';
};
/** Уровень для того, кто заявку не открывает. null: автор о нём ничего не сказал. */
export const showOutside = (see: FieldSight | undefined, who: 'client' | 'service'): Show | null => see?.who.find((x) => x.who === who)?.show ?? null;

// ——— Правила полей процесса ———

const pick = <T>(a: T | undefined, b: T | undefined, both: (a: T, b: T) => T): T | undefined => (a === undefined ? b : b === undefined ? a : both(a, b));
const OPENS: OpenBy[] = ['no', 'login', 'button'];
const LATERS: Later['do'][] = ['keep', 'dots', 'erase'];
const strictLater = (a: Later, b: Later): Later => (a.do === b.do ? { do: a.do, days: Math.min(a.days, b.days) } : LATERS.indexOf(a.do) > LATERS.indexOf(b.do) ? a : b);
/** Оба правила сразу: каждому видно не больше, чем разрешает и то и другое. */
export function bothRules(a: FieldSight, b: FieldSight): FieldSight {
  const viewers = [...new Set([...a.who, ...b.who].map((x) => x.who))];
  // О других сервисах автор мог не сказать ничего, и это не запрет. Клиент без своей строки читает «Остальным».
  const one = (see: FieldSight, who: Viewer) => see.who.find((x) => x.who === who)?.show ?? (who === 'service' ? undefined : see.rest);
  const open = pick(a.open, b.open, (x, y) => OPENS[Math.min(OPENS.indexOf(x), OPENS.indexOf(y))]);
  const opens = pick(a.opens, b.opens, (x, y) => x.filter((v) => y.includes(v)));
  const later = pick(a.later, b.later, strictLater);
  return {
    who: viewers.map((who) => ({ who, show: pick(one(a, who), one(b, who), narrowest)! })), rest: narrowest(a.rest, b.rest),
    ...(open ? { open } : {}), ...(opens ? { opens } : {}), ...(later ? { later } : {}),
  };
}
/** Как поле без правила ведёт себя на языке правил. */
export const plainRule = (f: FieldDef): FieldSight => ({ who: [], rest: isCovered({ ...f, shut: undefined }) ? 'dots' : 'full' });

const DATA = /\bdata\.([\w-]+)/g;
const fromData = (part: unknown): string[] => [...(JSON.stringify(part ?? null).matchAll(DATA))].map((m) => m[1]);
/** Поля, из которых получается значение этого: формула, расчёт, пересчёт, код, ответ ИИ, начальное значение. */
function sources(def: ProcessDef): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (id: string, from: string[]) => {
    const list = from.filter((x) => x !== id);
    if (list.length) out.set(id, new Set([...(out.get(id) ?? []), ...list]));
  };
  for (const f of requestFields(def)) if (f.type === 'formula' && f.expr) add(f.id, exprRefs(f.expr));
  for (const list of [def.form, ...allSteps(def.steps).map(fieldsOfStep)]) for (const f of list) if (f.default) add(f.id, fromData(f.default));
  for (const s of allSteps(def.steps)) {
    if (s.kind === 'calc') add(s.field.id, fromData(s.expr));
    if (s.kind === 'convert') for (const f of fieldsOfStep(s)) add(f.id, fromData(s.amount));
    if (s.kind === 'code') for (const f of fieldsOfStep(s)) add(f.id, fromData(s.inputs));
    if (s.kind === 'ai') for (const f of s.fill) add(f.id, [...fromData(s.give), ...textRefs(s.task).flatMap((r) => fromData(r))]);
    if (s.kind === 'calculator') for (const x of s.outputs) add(x.field.id, s.inputs.flatMap((i) => ('field' in i ? [i.field.id] : fromData(i.value))));
  }
  return out;
}
export interface Ruled {
  fields: FormField[];
  /** Посчитанное из закрытого видно так же узко, пока автор не решил иначе: { поле: из каких полей }. */
  taken: Map<string, string[]>;
  /** Есть ли в процессе хоть одно правило или шаг, который показывает не всё. Нет: всё работает так, как до этих правил. */
  any: boolean;
}
const known = new WeakMap<ProcessDef, Ruled>();
/** Поля заявки, у каждого правило, которое на него действует: своё или полученное от полей, из которых его посчитали. */
export function ruled(def: ProcessDef): Ruled {
  const old = known.get(def);
  if (old) return old;
  const fields = requestFields(def);
  // Одно поле могут заполнять несколько шагов, и правило у него одно, на каком бы шаге его ни записали.
  const own = new Map<string, FieldSight>();
  for (const list of [def.form, ...allSteps(def.steps).map(fieldsOfStep)]) for (const f of list) if (f.see && !own.has(f.id)) own.set(f.id, f.see);
  const taken = new Map<string, string[]>();
  const rules = new Map(own);
  if (own.size) {
    const from = [...sources(def)].filter(([id]) => !own.has(id));
    // Цепочка расчётов бывает длинной: проходим, пока что-то меняется.
    for (let i = 0, changed = true; changed && i < 20; i++) {
      changed = false;
      for (const [id, list] of from) {
        const near = [...list].filter((x) => rules.has(x));
        if (!near.length) continue;
        const { open, opens, ...rule } = near.map((x) => rules.get(x)!).reduce(bothRules);
        const next: FieldSight = { who: rule.who, rest: rule.rest, ...(open ? { open } : {}), ...(opens ? { opens } : {}) };
        if (JSON.stringify(next) === JSON.stringify(rules.get(id))) continue;
        rules.set(id, next);
        taken.set(id, near);
        changed = true;
      }
    }
  }
  const out: Ruled = { fields: rules.size ? fields.map((f) => (rules.has(f.id) ? { ...f, see: rules.get(f.id)! } : f)) : fields, taken, any: rules.size > 0 || allSteps(def.steps).some((s) => !!viewOf(s)) };
  known.set(def, out);
  return out;
}
const done = new WeakMap<ProcessDef, ProcessDef>();
/** Тот же процесс, где у каждого поля записано действующее правило, в том числе полученное от полей, из которых его посчитали. */
export function settled(def: ProcessDef): ProcessDef {
  const { fields, any } = ruled(def);
  if (!any) return def;
  const rules = new Map(fields.flatMap((f) => (f.see ? [[f.id, f.see] as const] : [])));
  const out = done.get(def) ?? withRules(def, (f) => (rules.has(f.id) ? { ...f, see: rules.get(f.id)! } : f));
  done.set(def, out);
  return out;
}
/** Меняет правило поля всюду, где оно записано. */
export function withRules(def: ProcessDef, change: (f: FormField) => FormField): ProcessDef {
  const deep = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(deep);
    if (typeof v !== 'object' || v === null) return v;
    const o = v as Record<string, unknown>;
    const next = Object.fromEntries(Object.entries(o).map(([k, x]) => [k, k === 'see' || k === 'filter' ? x : deep(x)]));
    return typeof o.id === 'string' && typeof o.type === 'string' && typeof o.name === 'string' ? change(next as unknown as FormField) : next;
  };
  return { ...def, form: def.form.map(change), steps: deep(def.steps) as Step[] };
}

// ——— «Что показать исполнителю» ———

/** Выбранное автором шага: ссылки data.x, row.x и step.<шаг выдачи>.x. undefined: исполнителю видно всё, что ему открыто. */
export const viewOf = (s: Step | null | undefined): Ref[] | undefined => (s && (s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator' || s.kind === 'ai') ? s.view : undefined);
/** Поля заявки, которые исполнитель этого шага увидит: выбранные и те, что он заполняет сам. null: без ограничения. */
export function viewedFields(s: Step | null | undefined): Set<string> | null {
  const view = viewOf(s);
  return view ? new Set([...view.filter((r) => r.startsWith('data.')).map((r) => r.split('.')[1]), ...formOf(s).map((f) => f.id)]) : null;
}

// ——— Глаза ———

/** Кто открывает точки, если автор процесса не сказал иначе. */
export type OpenWho = 'works' | 'doers' | 'lead' | 'admin';
/** usual: пароли и коды после подтверждения входа, остальное просто кнопкой. */
export type OpenHow = 'usual' | 'button' | 'login';
/** Всё о человеке и заявке, от чего зависит ответ. */
export interface Eyes {
  touches: ReadonlySet<Viewer>;
  /** Поля, которые этот человек заполнил сам. */
  filled: ReadonlySet<string>;
  admin: boolean;
  /** Право роли «Видеть личные данные». */
  personal: boolean;
  /** both: личное поле открывают и правило процесса, и право роли. process: хватает правила процесса. */
  personalBy: 'both' | 'process';
  openWho: OpenWho;
  openHow: OpenHow;
  /** Исполнитель шага, которому показывают только выбранное, и больше он заявке никем не приходится. */
  only: ReadonlySet<string> | null;
  /** Сколько дней прошло после закрытия. null: заявка открыта. */
  closed: number | null;
}
export const blindEyes = (o: Partial<Eyes> = {}): Eyes => ({ touches: new Set(), filled: new Set(), admin: false, personal: false, personalBy: 'both', openWho: 'works', openHow: 'usual', only: null, closed: null, ...o });

const touchesOf = (f: FieldDef, e: Eyes): ReadonlySet<Viewer> => (e.filled.has(f.id) ? new Set<Viewer>([...e.touches, 'filler']) : e.touches);
/** Сколько видно человеку. Это единственное место, где решается, показать ли ему значение поля заявки. */
export function showOf(f: FieldDef, e: Eyes): Show {
  if (!e.admin && e.only && !e.only.has(f.id)) return 'none';
  const see = seeOf(f);
  if (!see) return f.personal && !e.personal ? 'none' : isCovered(f) ? 'dots' : 'full';
  let show = showFor(see, touchesOf(f, e));
  // Администратор следит за всеми процессами, но строка «Следит за процессом» написана не про него.
  if (e.admin) show = widest(show, see.rest);
  if (see.later?.do === 'dots' && e.closed !== null && e.closed >= see.later.days) show = narrowest(show, 'dots');
  // Администратор видит всё, но закрытое от остальных открывает кнопкой: так это попадает в журнал.
  if (e.admin) return widest(show, 'dots');
  return f.personal && !e.personal && e.personalBy === 'both' ? 'none' : show;
}
/** Может ли человек открыть то, что ему закрыто, и как. null: нет. */
export function openOf(f: FieldDef, e: Eyes): 'button' | 'login' | null {
  const see = seeOf(f);
  const how = (): 'button' | 'login' => {
    const by = see?.open ?? (e.openHow === 'usual' ? null : e.openHow);
    return by === 'button' || by === 'login' ? by : f.type === 'secret' ? 'login' : 'button';
  };
  if (e.admin) return how();
  if (see?.open === 'no' || showOf(f, e) !== 'dots') return null;
  const mine = touchesOf(f, e);
  if (see?.opens) return see.opens.some((v) => mine.has(v)) ? how() : null;
  const works = mine.has('doers');
  const may = e.openWho === 'admin' ? false : works || (e.openWho !== 'doers' && mine.has('starter')) || (e.openWho === 'lead' && mine.has('lead'));
  return may ? how() : null;
}

/**
 * Поле, каким его видит этот человек. Дальше с ним работают обычные coverValue и isCovered. null: поля для него нет.
 * Поле без правила возвращается как есть.
 */
export function seenField<F extends FieldDef>(f: F, show: Show, open: boolean): F | null {
  if (show === 'none') return null;
  if (!seeOf(f)) return f;
  const { see: _, ...own } = f as F & { see?: FieldSight };
  const rest = own as unknown as F;
  const locked = open ? {} : { locked: true as const };
  if (show === 'full') return { ...rest, mask: undefined, ...(f.type === 'secret' ? { type: 'long' as const } : {}) };
  if (show === 'filled') return { ...rest, shut: 'filled' as const, ...locked };
  if (f.type === 'secret') return { ...rest, ...locked };
  if (MASK_TYPES.includes(f.type) && !f.pick) return { ...rest, mask: f.mask ?? 0, ...locked };
  return { ...rest, shut: 'dots' as const, ...locked };
}
/** Поле для текста, который прочитают все. */
export const commonField = (f: FieldDef | undefined): FieldDef | undefined => {
  const see = seeOf(f);
  return see ? (seenField(f!, commonShow(see), false) ?? { ...f!, shut: 'filled' }) : f;
};
/** Сумма без своей валюты выглядела бы как сумма в основной, поэтому прячется вместе с ней. */
export const withCurrency = <F extends FieldDef>(list: F[], all: FieldDef[]): F[] => {
  const seen = new Map(list.map((f) => [f.id, f]));
  return list.flatMap((f) => {
    if (!f.currencyField || !all.some((x) => x.id === f.currencyField)) return [f];
    const near = seen.get(f.currencyField);
    return !near ? [] : near.shut && !f.shut ? [{ ...f, shut: 'filled' as const, locked: true as const }] : [f];
  });
};

// ——— Участники процесса ———

export interface Column {
  id: Viewer;
  name: string;
  /** Имя в две строки: кто это и на каком шаге. */
  who?: string;
  at?: string;
  /** Чей это шаг: по нему конструктор находит место на схеме. */
  stepId?: string;
  /** Исполнитель без входа в CRM. */
  outside?: boolean;
}
export interface ColumnNames {
  role: (id: string) => string;
  /** Название шага на схеме. */
  step: (s: Step) => string;
  person?: (id: string) => string;
}
const whoName = (w: Executor | null, n: ColumnNames): string =>
  w?.kind === 'role' ? n.role(w.roleId) : w?.kind === 'user' ? (n.person?.(w.userId) || tr('Сотрудник')) : w?.kind === 'starter' ? tr('Кто запустил') : w?.kind === 'lead' ? tr('Руководитель команды') : w?.kind === 'external' ? w.label.trim() || tr('Человек по ссылке') : w?.kind === 'ref' ? tr('Сотрудник из поля') : tr('Исполнитель');
const SENDS = ['http', 'tool', 'ai'];
/** Участники этого процесса словами: столбцы таблицы «Кто что видит». */
export function viewersOf(def: ProcessDef, names: ColumnNames, o: { client?: boolean } = {}): Column[] {
  const steps = allSteps(def.steps);
  const out: Column[] = [{ id: 'starter', name: tr('Кто запустил') }];
  for (const s of steps) {
    if ((s.kind !== 'task' && s.kind !== 'approval' && s.kind !== 'calculator' && s.kind !== 'ai') || !('who' in s) || !s.who) continue;
    const [who, step] = [whoName(s.who, names), names.step(s)];
    out.push({ id: `step:${s.id}`, name: tr('{who}, шаг «{step}»', { who, step }), who, at: step, stepId: s.id, ...(s.who.kind === 'external' ? { outside: true } : {}) });
  }
  out.push({ id: 'lead', name: tr('Руководитель команды') }, { id: 'owner', name: tr('Отвечает за процесс') }, { id: 'watch', name: tr('Следит за процессом') });
  if (o.client || def.start.kind === 'client' || def.start.kind === 'mail' || steps.some((s) => s.kind === 'message' || s.kind === 'mail')) out.push({ id: 'client', name: tr('Клиент') });
  if (steps.some((s) => SENDS.includes(s.kind))) out.push({ id: 'service', name: tr('Другие сервисы и ИИ') });
  // Роль, шаг или участник, которых назвали в правиле, но в схеме их нет: столбец нужен, чтобы это было видно и можно было убрать.
  for (const f of ruled(def).fields) for (const { who } of f.see?.who ?? []) {
    if (out.some((c) => c.id === who) || who === 'doers' || who === 'filler') continue;
    out.push({ id: who, name: viewerName(who, def, names) });
  }
  return out;
}
/** Участник словами: «Роль „Бухгалтер“», «Кто выполняет шаги». */
export function viewerName(who: Viewer, def: ProcessDef, names: ColumnNames): string {
  if (who.startsWith('role:')) return tr('Роль «{name}»', { name: names.role(who.slice(5)) || tr('удалена') });
  if (who.startsWith('step:')) {
    const s = allSteps(def.steps).find((x) => x.id === who.slice(5));
    return s && 'who' in s ? tr('{who}, шаг «{step}»', { who: whoName(s.who, names), step: names.step(s) }) : tr('Исполнитель шага, которого больше нет');
  }
  const plain: Record<string, string> = {
    starter: tr('Кто запустил'), filler: tr('Кто заполнил это поле'), doers: tr('Кто выполняет шаги'), lead: tr('Руководитель команды'), owner: tr('Отвечает за процесс'), watch: tr('Следит за процессом'), client: tr('Клиент'), service: tr('Другие сервисы и ИИ'),
  };
  return plain[who] ?? who;
}
/** Исполнитель шага это ещё и «кто выполняет шаги». Глаза участника без других связей с заявкой. */
export function eyesOf(def: ProcessDef, who: Viewer, o: Partial<Eyes> = {}): Eyes {
  const touches = new Set<Viewer>([who]);
  const filled = new Set<string>();
  let only: Set<string> | null = null;
  if (who === 'starter') for (const f of def.form) filled.add(f.id);
  if (who.startsWith('step:')) {
    touches.add('doers');
    const s = allSteps(def.steps).find((x) => x.id === who.slice(5));
    for (const f of formOf(s)) filled.add(f.id);
    if (s && 'who' in s) {
      if (s.who?.kind === 'role') touches.add(`role:${s.who.roleId}`);
      if (s.who?.kind === 'starter') touches.add('starter');
      if (s.who?.kind === 'lead' && !s.who.of) touches.add('lead');
    }
    // Правилу «только выбранное» подчиняется тот, кто больше никем заявке не приходится.
    if (!touches.has('starter') && !touches.has('lead')) only = viewedFields(s);
  }
  return blindEyes({ touches, filled, only, ...o });
}
/** Что увидит клиент, если ему об этом поле пишут или показывают его на странице. */
export const clientShow = (f: FieldDef | undefined): Show => {
  const see = seeOf(f);
  return see ? showFor(see, new Set<Viewer>(['client'])) : isCovered(f) ? 'dots' : 'full';
};
/** Открывает ли правило now кому-нибудь больше, чем открывало was. */
export function opensMore(now: FieldSight, was: FieldSight): boolean {
  const more = (a: Show, b: Show) => ORDER.indexOf(a) > ORDER.indexOf(b);
  const at = (see: FieldSight, who: Viewer): Show => see.who.find((x) => x.who === who)?.show ?? (who === 'service' ? 'full' : see.rest);
  const wider = (a: FieldSight, b: FieldSight) => OPENS.indexOf(a.open ?? 'button') > OPENS.indexOf(b.open ?? 'button') || !!a.opens?.some((x) => !(b.opens ?? []).includes(x));
  return more(now.rest, was.rest) || [...now.who, ...was.who].some(({ who }) => more(at(now, who), at(was, who))) || ((now.open !== was.open || JSON.stringify(now.opens) !== JSON.stringify(was.opens)) && wider(now, was));
}
/** Шаг человека без входа в CRM, для которого поле чужое: на его странице есть только форма шага и то, что автор разрешил открыть. */
function linkStep(def: ProcessDef, column: Viewer, id: string): Step | null {
  const s = column.startsWith('step:') ? allSteps(def.steps).find((x) => x.id === column.slice(5)) : undefined;
  return s && 'who' in s && s.who?.kind === 'external' && !formOf(s).some((f) => f.id === id) ? s : null;
}
/** Какие ответы возможны в клетке. По ссылке чужое поле либо открывают кнопкой, либо его на странице нет. */
export const cellChoices = (id: string, column: Viewer, def: ProcessDef): Show[] => {
  const link = linkStep(def, column, id);
  return !link ? SHOW_IDS : link.kind === 'task' ? ['dots', 'none'] : [];
};
/** Клетка таблицы: что участник увидит, если других связей с заявкой у него нет. */
export function cellShow(f: FieldDef, column: Viewer, def: ProcessDef, o: Partial<Eyes> = {}): Show {
  const link = linkStep(def, column, f.id);
  if (link) return link.kind === 'task' && link.reveal?.includes(`data.${f.id}`) ? 'dots' : 'none';
  if (column === 'client' || column === 'service') {
    const see = seeOf(f);
    if (column === 'service') return showOutside(see, 'service') ?? 'full';
    return showOutside(see, 'client') ?? (see ? see.rest : isCovered(f) ? 'dots' : 'full');
  }
  const e = eyesOf(def, column, o);
  const show = showOf(f, e);
  // Своё поле исполнитель заполняет, поэтому хотя бы «Заполнено» он увидит.
  return column.startsWith('step:') && e.filled.has(f.id) ? widest(show, seeOf(f) ? 'filled' : show === 'none' ? 'full' : show) : show;
}
/** Записывает выбор из клетки. Остальные участники остаются при своём. */
export function setCell(f: FormField, who: Viewer | 'rest', show: Show): FieldSight {
  const see = f.see ?? plainRule(f);
  if (who === 'rest') return { ...see, rest: show };
  const list = see.who.some((x) => x.who === who) ? see.who.map((x) => (x.who === who ? { ...x, show } : x)) : [...see.who, { who, show }];
  return { ...see, who: list };
}
/** Заменяет общую строку («кто выполняет шаги», «кто заполнил») отдельными строками тех, кто под неё подходит: иначе одному из них нельзя показать меньше. */
function apart(def: ProcessDef, id: string, see: FieldSight, who: 'doers' | 'filler'): FieldSight {
  const { show } = see.who.find((x) => x.who === who)!;
  const steps = allSteps(def.steps).filter((s) => s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator' || s.kind === 'ai');
  const list: Viewer[] = who === 'doers' ? steps.map((s): Viewer => `step:${s.id}`) : [...(def.form.some((f) => f.id === id) ? ['starter' as const] : []), ...steps.filter((s) => formOf(s).some((f) => f.id === id)).map((s): Viewer => `step:${s.id}`)];
  const rows = new Map(see.who.filter((x) => x.who !== who).map((x) => [x.who, x.show]));
  for (const v of list) rows.set(v, rows.has(v) ? widest(rows.get(v)!, show) : show);
  return { ...see, who: [...rows].map(([v, x]) => ({ who: v, show: x })) };
}
/** Записывает правило поля всюду, где оно стоит. undefined: правила нет. */
export const putRule = (def: ProcessDef, id: string, see: FieldSight | undefined): ProcessDef => withRules(def, (f) => {
  if (f.id !== id) return f;
  const { see: _, ...rest } = f;
  return see ? { ...rest, see } : rest;
});
/** Правка одной клетки таблицы: процесс, в котором этот участник видит поле именно так. */
export function putCell(def: ProcessDef, id: string, column: Viewer | 'rest', show: Show): ProcessDef {
  const f = ruled(def).fields.find((x) => x.id === id);
  if (!f) return def;
  const link = column === 'rest' ? null : linkStep(def, column, id);
  if (link) {
    if (link.kind !== 'task') return def;
    const ref: Ref = `data.${id}`;
    const others = (link.reveal ?? []).filter((r) => r !== ref);
    const reveal = show === 'none' ? others : [...others, ref];
    // Открыть кнопкой можно только закрытое, поэтому открытому полю нужна своя строка в правиле.
    const { see: old } = f;
    const see = show === 'none' ? old && { ...old, who: old.who.filter((x) => x.who !== column) } : old || isCovered(f) ? old : setCell(f, column as Viewer, 'dots');
    const next = see === old ? def : putRule(def, id, isPlain(see, f) ? undefined : see);
    return { ...next, steps: editStep(next.steps, link.id, (s) => ({ ...s, reveal: reveal.length ? reveal : undefined }) as Step) };
  }
  let see = setCell(f, column, show);
  if (column !== 'rest' && !OUTSIDE.includes(column)) {
    const e = eyesOf(def, column);
    const mine = touchesOf(f, e);
    const wider = (x: { who: Viewer; show: Show }) => x.who !== column && mine.has(x.who) && ORDER.indexOf(x.show) > ORDER.indexOf(show);
    for (const who of ['doers', 'filler'] as const) if (see.who.some((x) => x.who === who && wider(x))) see = setCell({ ...f, see: apart(def, id, see, who) }, column, show);
    // Тот же человек под другим именем: роль исполнителя или запустивший заявку.
    see = { ...see, who: see.who.map((x) => (wider(x) ? { ...x, show } : x)) };
  }
  const next = putRule(def, id, see);
  const step = column.startsWith('step:') ? allSteps(def.steps).find((s) => s.id === column.slice(5)) : undefined;
  if (show === 'none' || !step || viewedFields(step)?.has(id) !== false) return next;
  // Шаг показывал исполнителю только выбранное: поле добавляется к выбранному.
  return { ...next, steps: editStep(next.steps, step.id, (s) => ({ ...s, view: [...viewOf(s)!, `data.${id}`] }) as Step) };
}
/** Придуманное значение для примера: по типу поля и по его названию. */
export function sampleOf(f: FieldDef, rules?: NewFields): Json {
  const kind = delicate(f, rules);
  switch (f.pick ? 'text' : f.type) {
    case 'phone': return '+12025550123';
    case 'email': return 'anna@example.com';
    case 'number': return 12;
    case 'money': return 150_000;
    case 'currency': return f.currency ?? 'USD';
    case 'date': return '2026-03-14';
    case 'datetime': return '2026-03-14T09:30:00Z';
    case 'bool': return true;
    case 'url': return 'https://example.com';
    case 'list': return f.options?.[0]?.id ?? '';
    case 'multi': return f.options?.slice(0, 2).map((o) => o.id) ?? [];
    case 'user': return tr('Анна Иванова');
    case 'file': return tr('Файл');
    default: return kind === 'secret' ? 'Kw7-pine-42' : kind === 'requisite' ? '4400 1234 5678 9010' : kind === 'phone' ? '+12025550123' : kind === 'personal' ? tr('Анна Иванова') : tr('Пример');
  }
}
/** Правило ничего не меняет: поле вело бы себя так же и без него. */
export const isPlain = (see: FieldSight | undefined, f: FieldDef): boolean => !!see && !see.who.length && see.rest === plainRule(f).rest && !see.open && !see.opens && (!see.later || see.later.do === 'keep');

// ——— Готовые ответы ———

export type Ready = 'all' | 'button' | 'doers';
export const READY = {
  all: { name: mark('Всем в заявке'), hint: mark('Целиком видит каждый, кому открыта заявка') },
  button: { name: mark('Точками, открыть кнопкой'), hint: mark('Открывают те, кто работает в заявке, и каждое открытие попадает в журнал') },
  doers: { name: mark('Только тому, кто заполнил, и исполнителям'), hint: mark('Остальные не увидят даже названия поля') },
} as const satisfies Record<Ready, { name: string; hint: string }>;
export function readyRule(id: Ready): FieldSight {
  if (id === 'all') return { who: [], rest: 'full' };
  if (id === 'button') return { who: [], rest: 'dots' };
  return { who: [{ who: 'filler', show: 'full' }, { who: 'doers', show: 'full' }], rest: 'none' };
}
/** Какой из готовых ответов стоит у поля. own: свой набор. */
export function readyOf(f: FormField): Ready | 'own' {
  const { see } = f;
  if (!see) return isCovered(f) ? 'button' : 'all';
  const key = (x: FieldSight) => JSON.stringify([x.who.map((y) => `${y.who}=${y.show}`).sort(), x.rest]);
  return (Object.keys(READY) as Ready[]).find((id) => key(readyRule(id)) === key(see)) ?? 'own';
}

// ——— Похоже на пароль, карту, телефон ———

export type Delicate = 'secret' | 'requisite' | 'phone' | 'email' | 'personal';
/** dots: закрыть сразу. full: оставить открытым. ask: предложить автору процесса. */
export type NewShow = 'dots' | 'full' | 'ask';
export const NEW_SHOW = { dots: mark('Точками'), full: mark('Целиком'), ask: mark('Спросить автора') } as const satisfies Record<NewShow, string>;
export const DELICATE = {
  secret: { name: mark('Пароли и коды'), words: ['пароль', 'пин', 'pin', 'cvv', 'cvc', 'код доступа', 'секрет', 'ключ api', 'password', 'secret', 'token', 'токен'] },
  requisite: { name: mark('Реквизиты и документы'), words: ['карта', 'номер карты', 'карты', 'банковский счёт', 'счёт получателя', 'расчётный счёт', 'лицевой счёт', 'iban', 'реквизит', 'паспорт', 'налоговый номер', 'swift', 'tax id', 'кошелёк', 'кошелек', 'card', 'account number', 'passport', 'wallet'] },
  phone: { name: mark('Телефоны'), words: ['телефон', 'номер телефона', 'whatsapp', 'phone', 'мобильный'] },
  email: { name: mark('Почта'), words: ['почта', 'email', 'e-mail', 'имейл'] },
  personal: { name: mark('Личные данные'), words: ['дата рождения', 'адрес проживания', 'прописка', 'фио', 'birthday', 'date of birth', 'home address'] },
} as const satisfies Record<Delicate, { name: string; words: string[] }>;
export const DELICATE_IDS = Object.keys(DELICATE) as [Delicate, ...Delicate[]];
export interface NewFields {
  kinds: Record<Delicate, { show: NewShow; words: string[] }>;
  later: Later;
  /** Предупредить автора процесса, если пароль или реквизиты целиком увидят больше стольких человек. */
  crowd: number;
}
export const usualNewFields = (): NewFields => ({
  kinds: {
    secret: { show: 'dots', words: [...DELICATE.secret.words] }, requisite: { show: 'ask', words: [...DELICATE.requisite.words] }, phone: { show: 'ask', words: [...DELICATE.phone.words] },
    email: { show: 'full', words: [...DELICATE.email.words] }, personal: { show: 'ask', words: [...DELICATE.personal.words] },
  },
  later: { do: 'keep', days: 30 },
  crowd: 5,
});
/** Чем грозит правило. null: ничем. */
export const dangerOfFields = (n: NewFields): string | null =>
  n.kinds.secret.show === 'full' ? tr('Новые пароли и коды будут видны каждому, кому открыта заявка') : n.kinds.requisite.show === 'full' ? tr('Новые реквизиты и номера карт будут видны каждому, кому открыта заявка') : null;
const LETTER = /[\p{L}\p{N}]/u;
/** Слово целиком или его начало: «карта» находит «Карта клиента», а «пин» не находит «спина». */
function hasWord(name: string, word: string): boolean {
  const [text, w] = [name.toLowerCase().replaceAll('ё', 'е'), word.trim().toLowerCase().replaceAll('ё', 'е')];
  if (!w) return false;
  for (let at = text.indexOf(w); at >= 0; at = text.indexOf(w, at + 1)) {
    const after = text.slice(at + w.length).match(/^[\p{L}\p{N}]*/u)![0];
    // Короткое слово должно стоять отдельно, у длинного может быть другое окончание: «телефон», «телефона».
    if (!LETTER.test(text[at - 1] ?? '') && after.length <= (w.length > 4 ? 3 : 0)) return true;
  }
  return false;
}
/** На что похоже поле: сначала по типу, потом по словам в названии. */
export function delicate(f: FieldDef, rules: NewFields = usualNewFields()): Delicate | null {
  if (f.type === 'secret') return 'secret';
  const byName = DELICATE_IDS.find((id) => rules.kinds[id].words.some((w) => hasWord(f.name, w)));
  if (byName && ['text', 'long', 'number', 'file', 'phone', 'email', 'date', 'secret'].includes(f.type)) return byName;
  if (f.type === 'phone' || f.type === 'email') return f.type;
  return f.personal ? 'personal' : null;
}
/** Что предложить автору для такого поля. Паролю нужен и свой тип: иначе он лежал бы в базе открытым текстом. */
export function suggestion(f: FormField, rules: NewFields): Partial<FormField> | null {
  const kind = delicate(f, rules);
  if (!kind || f.see) return null;
  const later = rules.later.do === 'keep' ? {} : { later: rules.later };
  const see: FieldSight = { ...readyRule('button'), ...later };
  if (kind === 'secret') return { see, ...(f.type === 'text' || f.type === 'long' ? { type: 'secret' as const, mask: undefined, default: undefined } : {}) };
  return { see, ...(kind === 'personal' ? {} : MASK_TYPES.includes(f.type) && !isMasked(f) && !f.pick ? { mask: 4 } : {}) };
}

/** Правило одной фразой: «Целиком: кто запустил. Остальным точками». */
export function tellSight(see: FieldSight, name: (who: Viewer) => string): string {
  const groups = (['full', 'dots', 'filled', 'none'] as const).flatMap((show) => {
    const list = see.who.filter((x) => x.show === show).map((x) => name(x.who));
    return list.length ? [tr('{show}: {list}', { show: tr(SHOWN[show]), list: list.join(', ') })] : [];
  });
  const rest = tr('Остальным: {show}', { show: tr(SHOWN[see.rest]).toLowerCase() });
  const later = see.later && see.later.do !== 'keep' ? [see.later.do === 'erase' ? tr('Стирается через {n} {n|день|дня|дней} после закрытия заявки', { n: see.later.days }) : tr('Закрывается точками через {n} {n|день|дня|дней} после закрытия заявки', { n: see.later.days })] : [];
  return [...groups, rest, ...later].join('. ');
}
