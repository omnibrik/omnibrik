// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Куски процессов, которые повторяются почти в каждом деле: найти клиента, написать ему, позвать снова.
import type { Condition, Filter } from '@crm/shared/fields';
import type { DateStart, Due, Executor, FormField, Operand, ProcessDef, Ref, Step } from '@crm/shared/process';
import { all, any, back, branch, choice, CLEAR, condition, end, field, must, record, ref, task, when, workdays } from '../../../seed/processes.ts';
import { CLIENTS, def } from '../templates/common.ts';
import { over, type Ask } from '../templates/kit.ts';

/**
 * Клиент по телефону: есть такой, берём его, нет, заводим. Второго «Ивана» с тем же телефоном не будет.
 * then: что сделать дальше, со ссылкой на строку клиента. Вызывается для каждой ветки, поэтому к своим id шагов добавляйте n.
 * family: одним телефоном пользуются несколько человек (дети, пациенты семьи, питомцы): клиент тот же, только если совпало и имя.
 * more: что ещё записать новому клиенту. Карточку того, кто уже есть, эти ответы не меняют.
 */
export function withClient(id: string, who: { name: Ref; phone: Ref; email?: Ref; note?: Ref; family?: boolean; more?: Record<string, Operand> }, then: (client: Ref, n: 1 | 2) => Step[] = () => []): Step[] {
  const same: Condition[] = [when('cl_phone', 'eq', { ref: who.phone }), ...(who.family ? [when('cl_name', 'eq', { ref: who.name })] : [])];
  return [
    { id: `${id}_find`, kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', filter: all(...same), set: [] },
    condition(`${id}_known`, 'Клиент с таким телефоном уже есть?',
      branch(`${id}_old`, 'Да', all(when(`step.${id}_find.rowId`, 'filled')), ...then(`step.${id}_find.rowId`, 1)),
      branch(`${id}_add`, 'Нет', null,
        record(`${id}_client`, 'create', CLIENTS, 'source', { cl_name: ref(who.name), cl_phone: ref(who.phone), ...(who.email ? { cl_email: ref(who.email) } : {}), ...(who.note ? { cl_note: ref(who.note) } : {}), ...who.more }),
        ...then(`step.${id}_client.rowId`, 2))),
  ];
}
/**
 * Написать клиенту, а если писать некуда, поставить задачу человеку. Так процесс работает с первого дня: каналы подключают потом.
 * to: ссылка на строку клиента (row.vi_client). Нет значения: клиент той строки, с которой началась заявка.
 */
export const tell = (id: string, to: Ref | null, text: string, ...otherwise: Step[]): Step => ({
  id, kind: 'message', ...(to ? { to } : {}), text, files: [], wait: false, reply: null, due: null, branches: [branch(`${id}_sent`, 'Отправлено', null), branch(`${id}_no`, 'Не вышло', null, ...otherwise)],
});
/** Что сделать после разговора: назвал день (в поле «Когда напомнить») или вопрос закрыт. */
export interface After {
  later: Step[];
  done: Step[];
}
/** День лежит в карточке клиента, а напомнит о нём процесс visit_again. Без него берите waitHere. */
const inCard = (id: string): After => ({
  later: [record(`${id}_next`, 'update', CLIENTS, 'source', { cl_next: ref(`data.${id}_day`) })], done: [record(`${id}_off`, 'update', CLIENTS, 'source', { cl_next: CLEAR, cl_why: CLEAR })],
});
/** Заявка сама дождётся названного дня и спросит ещё раз. came: как понять, что клиент за это время пришёл сам. */
export const waitHere = (came: Condition[]) => (id: string): After => ({
  later: [
    { id: `${id}_wait`, kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: `data.${id}_day`, filter: all() },
    condition(`${id}_self`, 'Клиент уже пришёл сам?', branch(`${id}_came`, 'Да', any(...came), end(`${id}_fine`, 'Клиент пришёл сам', 'ok')), branch(`${id}_still`, 'Нет', null, back(`${id}_again`, `${id}_call`))),
  ],
  done: [],
});
/** Позвать клиента снова: записали, позже или больше не нужно. Работает по строке базы «Клиенты». */
export const callBack = (id: string, who: Executor, action: string, again: string, after: (id: string) => After = inCard): Step[] => [
  task(`${id}_call`, who, action, workdays(1), [
    field(`${id}_said`, 'Чем закончилось', 'list', { ...must, options: [choice('yes', again, 'green'), choice('later', 'Позже', 'gold'), choice('no', 'Больше не нужно', 'slate')] }),
    field(`${id}_day`, 'Когда напомнить', 'date', { showWhen: all(when(`${id}_said`, 'eq', 'later')), requiredWhen: all(when(`${id}_said`, 'eq', 'later')) }),
  ], { late: 'lead' }),
  condition(`${id}_what`, 'Напомнить позже?', branch(`${id}_later`, 'Да', all(when(`data.${id}_said`, 'eq', 'later')), ...after(id).later), branch(`${id}_done`, 'Нет', null, ...after(id).done)),
];
/** Разрешил писать: сообщение, а если оно не ушло, звонок. Не разрешал: сразу звонок. По строке базы «Клиенты», дальше как в callBack. */
export const invite = (id: string, who: Executor, text: string, action: string, again: string, after: (id: string) => After = inCard): Step[] => {
  const { done } = after(`${id}s`);
  return [
    condition(`${id}_may`, 'Клиент разрешил писать?',
      branch(`${id}_write`, 'Да', all(when('row.cl_agree', 'eq', true)),
        tell(`${id}_say`, null, text, ...callBack(`${id}w`, who, action, again, after)),
        ...(done.length ? [condition(`${id}_went`, 'Сообщение ушло?', branch(`${id}_yes`, 'Да', all(when(`step.${id}_say.sent`, 'eq', true)), ...done), branch(`${id}_not`, 'Нет', null))] : [])),
      branch(`${id}_ring`, 'Нет', null, ...callBack(`${id}c`, who, action, again, after))),
  ];
};

/**
 * Крупное согласуют, мелкое проходит само. Порог у каждого свой, поэтому здесь ноль, «согласовать всё», а число спросит каталог: asks: { limit: LIMIT('po_big') }.
 * Сумму не вписали: согласие тоже нужно.
 */
export const fromLimit = (id: string, sum: Ref, ...steps: Step[]): Step =>
  condition(id, 'Нужно согласие?', branch(`${id}_yes`, 'Да', any(when(sum, 'gte', 0), when(sum, 'empty')), ...steps), branch(`${id}_no`, 'Нет', null));
export const LIMIT = (id: string): Ask => ({ name: 'С какой суммы нужно согласие', hint: 'Ноль: согласовать всё', kind: 'money', at: over(id) });

/** Виды новой базы: доска по статусам и календарь. { ...base(…), views: { ...board('zz_status'), ...calendar('zz_until') } }. */
export const board = (field: string) => ({ po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: field } } });
export const calendar = (field: string) => ({ kalendar: { name: 'Календарь', type: 'calendar', config: { sort: [], columns: [], dateField: field } } });
/** Сколько строк базы подходит. Число лежит в data.<id>. */
export const howMany = (id: string, name: string, baseId: string, filter: Filter): Step => ({ id: `${id}_step`, kind: 'total', baseId, filter, op: 'count', of: null, field: field(id, name, 'number') });
/** Посчитать по формуле. Результат лежит в data.<id>. */
export const count = (id: string, name: string, type: 'number' | 'money' | 'date' | 'datetime' | 'text', expr: string): Step => ({ id: `${id}_step`, kind: 'calc', field: field(id, name, type), expr });

type Values = Record<string, Operand | typeof CLEAR>;
/** Один ответ на вопрос задачи. form: что спросить, только если выбрали его. Сначала идут steps, потом set пишется в строку. */
export interface Outcome {
  id: string;
  label: string;
  color: string;
  form?: FormField[];
  steps?: Step[];
  set?: Values;
}
export interface OnDate {
  base: string;
  /** Поле с датой. Новая дата снова начнёт этот же процесс. */
  field: string;
  /** За сколько до даты или через сколько после неё. */
  shift: DateStart['shift'];
  time?: string;
  /** Какие строки ещё в работе. */
  open: Condition[];
  title: string;
  who: Executor;
  ask: string;
  due?: Due;
  /** Подпись поля с ответом и вопрос со знаком «?» для ветки. */
  question: [name: string, asked: string];
  /** Дело продолжается: day это подпись новой даты. */
  next: Outcome & { day: string };
  /** Дело закончено. */
  ends: Outcome[];
}
/**
 * Дата в строке подходит или уже прошла: тот, кто отвечает, называет новую или закрывает дело. Договор, абонемент, полис, следующий звонок по сделке:
 * меняются только база и слова. Строку, которую внесли поздно, процесс не пропустит.
 */
export function onDate(id: string, o: OnDate): ProcessDef {
  const said = `${id}_said`;
  const day = `${id}_day`;
  const [first, ...rest] = [{ ...o.next, form: [field(day, o.next.day, 'date', must), ...(o.next.form ?? [])], set: { [o.field]: ref(`data.${day}`), ...o.next.set } }, ...o.ends] as Outcome[];
  const every = [first, ...rest];
  const only = (x: Outcome) => all(when(said, 'eq', x.id));
  return def({
    start: { kind: 'date', baseId: o.base, field: o.field, shift: o.shift, time: o.time ?? '10:00', missed: true, filter: all(...o.open) }, title: o.title,
    steps: [
      task(`${id}_ask`, o.who, o.ask, o.due ?? workdays(1), [
        field(said, o.question[0], 'list', { ...must, options: every.map((x) => choice(x.id, x.label, x.color)) }),
        ...every.flatMap((x) => (x.form ?? []).map(({ required, ...f }) => ({ ...f, showWhen: only(x), ...(required ? { requiredWhen: only(x) } : {}) }))),
      ], { late: 'lead' }),
      condition(`${id}_what`, o.question[1], ...every.map((x, i) => branch(`${id}_${x.id}`, x.label, i < every.length - 1 ? all(when(`data.${said}`, 'eq', x.id)) : null, ...(x.steps ?? []), ...(x.set ? [record(`${id}_${x.id}_set`, 'update', o.base, 'source', x.set)] : [])))),
    ],
  });
}
