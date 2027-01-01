// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Заказ, к которому нужно приехать: обращение, выезд, расчёт, ответ клиента и расходы по нему. Из этих кусков собраны ремонт, изделия на заказ, выезды и рейсы.
import type { Condition, FieldDef, Filter, ListOption } from '@crm/shared/fields';
import type { Due, Executor, FormField, Operand, ProcessDef, Ref, Step } from '@crm/shared/process';
import { newSlot } from '@crm/shared/slots';
import { all, approval, back, branch, choice, CLEAR, condition, end, field, hours, money, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { def, PAYMENTS } from '../templates/common.ts';
import { ACCOUNT, role } from '../templates/kit.ts';
import { callMe, newOne, whoIs } from './pipeline.ts';
import { seenBy, tell, withClient } from './steps.ts';

type Values = Record<string, Operand | typeof CLEAR>;
/** Почему заказ не состоялся. Одинаково во всех шаблонах: причины можно сравнить. */
export const REFUSED: ListOption[] = [
  choice('price', 'Дорого', 'gold'), choice('other', 'Выбрали других', 'red'), choice('time', 'Не подошли сроки', 'blue'), choice('later', 'Отложили', 'violet'), choice('quiet', 'Не отвечают', 'slate'),
];
export const count = (id: string, name: string, type: FieldDef['type'], by: { expr: string }): Step => ({ id: `${id}_step`, kind: 'calc', field: field(id, name, type), ...by });
export const pause = (id: string, due: Due): Step => ({ id, kind: 'wait', mode: 'time', due, until: null, filter: all() });
export const untilDay = (id: string, day: Ref): Step => ({ id, kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: day, filter: all() });
/** Поле нужно только для одного ответа. */
export const onlyFor = (said: string, x: string): Pick<FormField, 'showWhen' | 'requiredWhen'> => ({ showWhen: all(when(said, 'eq', x)), requiredWhen: all(when(said, 'eq', x)) });
export const showFor = (said: string, ...x: string[]): Pick<FormField, 'showWhen'> => ({ showWhen: all(when(said, 'in', x)) });
/** Сотрудник из поля, а если там пусто, любой человек роли. */
export const someone = (at: Ref, key: string): Executor => ({ kind: 'ref', ref: at, otherwise: { kind: 'role', roleId: `roles.${key}`, team: 'any' } });
/** Счёт клиенту: дальше за сроком следит процесс «Оплата просрочена». */
export const bill = (id: string, o: { what: Operand; client: Ref; sum: Ref; days?: number; until?: Ref; more?: Values }): Step =>
  record(id, 'create', PAYMENTS, 'source', { pm_what: o.what, pm_client: ref(o.client), pm_sum: ref(o.sum), pm_until: o.until ? ref(o.until) : { expr: `плюсдней(сегодня(); ${o.days ?? 3})` }, pm_status: val('wait'), ...o.more });
/** Деньги уже взяли: доход запишет процесс «Оплата пришла», один раз. */
export const cash = (id: string, o: { what: Operand; client: Ref; sum: Ref; more?: Values }): Step =>
  record(id, 'create', PAYMENTS, 'source', { pm_what: o.what, pm_client: ref(o.client), pm_sum: ref(o.sum), pm_status: val('paid'), pm_paid: ref('today'), ...o.more });

// ——— Расчёт с клиентом ———

/** Что пришло по заказу и сколько ещё должны. link: поле «Оплат» со ссылкой на заказ, sum: поле заказа с ценой. */
export const owedFields = (sum: string, o: { paid: string; left: string; link: string }): FieldDef[] => [
  field(o.paid, 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: o.link, op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field(o.left, 'Осталось заплатить', 'formula', { resultType: 'money', expr: `{${sum}} - {${o.paid}}` }),
];
/** Сколько должны сейчас: шаг перед задачей, где спрашивают settleForm. Лежит в data.<id>_left. left: поле заказа с остатком. */
export const owes = (id: string, left: Ref): Step => count(`${id}_left`, 'Осталось заплатить', 'money', { expr: `макс({${left}}; 0)` });
export interface SettleForm {
  /** При каком ответе спрашивать об оплате. */
  only?: Condition;
  /** Спросить, даже если должны ничего: взять могут и за то, чего в цене не было. Иначе без долга вопроса нет. */
  always?: boolean;
  hint?: string;
  /** Деньги берёт тот, кто скидку не решает: взяли меньше, и остальное само станет долгом. То же скажите и в settle. */
  firm?: boolean;
  /** Свои подписи: «По счёту» вместо «Заплатят позже». */
  labels?: Partial<Record<'now' | 'later' | 'none', string>>;
  day?: FormField['default'];
}
/** Сколько взяли и что с остальным. Взяли меньше: остаток ждут к сроку или прощают, сам он не потеряется. left: поле заказа с остатком, перед задачей нужен шаг owes. */
export function settleForm(id: string, left: Ref, o: SettleForm = {}): FormField[] {
  const debt = when(`${id}_left`, 'gt', 0);
  const base = [...(o.only ? [o.only] : []), ...(o.always ? [] : [debt])];
  const on = (...x: Filter['items']): Pick<FormField, 'showWhen' | 'requiredWhen'> => ({ showWhen: { match: 'all', items: [...base, ...x] }, requiredWhen: { match: 'all', items: [...base, ...x] } });
  const less = all(when(`${id}_paid`, 'eq', 'now'), when(`${id}_total`, 'lt', { ref: left }));
  return [
    field(`${id}_paid`, 'Оплата', 'list', { ...(base.length ? on() : must), options: [choice('now', o.labels?.now ?? 'Заплатили сейчас', 'green'), choice('later', o.labels?.later ?? 'Заплатят позже', 'gold'), ...(o.firm ? [] : [choice('none', o.labels?.none ?? 'Платить больше нечего', 'slate')])] }),
    field(`${id}_total`, 'Сумма', 'money', { ...on(when(`${id}_paid`, 'in', ['now', 'later'])), default: ref(left), ...(o.hint ? { hint: o.hint } : {}) }),
    ...(o.firm ? [] : [field(`${id}_rest`, 'Взяли не всё. Остальное', 'list', { ...on(less), options: [choice('wait', 'Заплатят позже', 'gold'), choice('off', 'Скидка, больше не ждём', 'slate')] })]),
    field(`${id}_pay`, 'Заплатить до', 'date', { ...on({ match: 'any', items: [when(`${id}_paid`, 'eq', 'later'), o.firm ? less : when(`${id}_rest`, 'eq', 'wait')] }), ...(o.day ? { default: o.day } : {}) }),
    ...(o.firm ? [] : [field(`${id}_free`, 'Остаток прощаем, больше его не ждём', 'bool', { ...on(when(`${id}_paid`, 'eq', 'none'), debt), onlyYes: true })]),
  ];
}
export interface Settle {
  /** База заказа, какую строку менять (source, step:<шаг>) и её id. */
  base: string;
  target: string;
  order: Ref;
  /** Поле с ценой, её значение и поле «Оплат», где лежит ссылка на заказ. */
  sum: string;
  worth: Ref;
  link: string;
  what: Operand;
  client: Ref;
  /** Форма была с firm: цена заказа не меняется, а всё, что не взяли, становится долгом. Сколько пришло раньше, видят только эти роли. */
  firm?: string[];
}
/**
 * Деньги по ответу settleForm. Счёт, который уже ждёт оплаты, второй раз не заводится: меняется он сам, поэтому доход не запишется дважды.
 * После этих шагов цена заказа всегда равна тому, что пришло, и тому, чего ждут.
 */
export function settle(id: string, o: Settle): Step[] {
  const d = (x: string): Ref => `data.${id}_${x}`;
  const found = when(`step.${id}_bill.rowId`, 'filled');
  const his = (...s: string[]) => all(when(o.link, 'has', { ref: o.order }), when('pm_status', 'in', s));
  const put = (key: string, sum: Ref, set: Values, same: Filter = all(found)): Step => condition(`${id}_${key}_old`, 'Счёт уже выставлен?',
    branch(`${id}_${key}_old_yes`, 'Да', same, record(`${id}_${key}_same`, 'update', PAYMENTS, `ref:step.${id}_bill.rowId`, { pm_sum: ref(sum), ...set })),
    branch(`${id}_${key}_old_no`, 'Нет', null, record(`${id}_${key}_new`, 'create', PAYMENTS, 'source', { pm_what: o.what, pm_client: ref(o.client), [o.link]: ref(o.order), pm_sum: ref(sum), ...set })));
  const wait: Values = { pm_status: val('wait'), pm_until: ref(d('pay')) };
  const hidden = o.firm ? seenBy(...o.firm) : {};
  // Остаток не секрет: тот, кто берёт деньги, сам знает, сколько недодали. Закрыто только то, что заплатили раньше.
  const debt: Step = { id: `${id}_debt_step`, kind: 'calc', field: field(`${id}_debt`, 'Ещё ждём', 'money', o.firm ? { see: { who: [], rest: 'full' } } : {}), expr: `макс({${o.worth}} - {${d('had')}} - {${d('total')}}; 0)` };
  return [condition(`${id}_settle`, 'Об оплате договорились?',
    branch(`${id}_settle_yes`, 'Да', all(when(d('paid'), 'filled')),
      { id: `${id}_bill`, kind: 'record', op: 'find', baseId: PAYMENTS, target: 'filter', filter: his('wait', 'late'), set: [] },
      // Открытых счетов несколько: остаётся один, иначе одни и те же деньги ждали бы дважды.
      { ...record(`${id}_extra`, 'update', PAYMENTS, 'filter', { pm_status: val('cancel') }), filter: { match: 'all', items: [...his('wait', 'late').items, when('@no', 'ne', { ref: `step.${id}_bill.@no` })] } } as Step,
      { id: `${id}_had_step`, kind: 'total', baseId: PAYMENTS, filter: his('paid'), op: 'sum', of: 'pm_sum', field: field(`${id}_had`, 'Уже пришло', 'money', hidden) },
      condition(`${id}_cash`, 'Как с оплатой?',
        branch(`${id}_now`, 'Заплатили сейчас', all(when(d('paid'), 'eq', 'now'), when(d('total'), 'gt', 0)), put('now', d('total'), { pm_status: val('paid'), pm_paid: ref('today') })),
        branch(`${id}_later`, 'Заплатят позже', all(when(d('paid'), 'eq', 'later'), when(d('total'), 'gt', 0)), put('later', d('total'), wait)),
        branch(`${id}_none`, 'Платить больше нечего', null, { ...record(`${id}_void`, 'update', PAYMENTS, 'filter', { pm_status: val('cancel') }), filter: his('wait', 'late') } as Step)),
      condition(`${id}_others`, 'Остальное ждём?',
        branch(`${id}_others_yes`, 'Да', all(o.firm ? when(d('paid'), 'filled') : when(d('rest'), 'eq', 'wait')), debt,
          condition(`${id}_owe`, 'Есть чего ждать?', branch(`${id}_owe_yes`, 'Да', all(when(d('debt'), 'gt', 0)), put('debt', d('debt'), wait, all(found, when(d('total'), 'lte', 0)))), branch(`${id}_owe_no`, 'Нет', null))),
        branch(`${id}_others_no`, 'Нет', null)),
      ...(o.firm ? [] : [record(`${id}_worth`, 'update', o.base, o.target, { [o.sum]: { expr: `{${d('had')}} + {${d('total')}} + {${d('debt')}}` } })])),
    branch(`${id}_settle_no`, 'Нет', null))];
}
/** Просят оплату, а если деньги уже здесь, отмечают их прямо в задаче. bill: строка счёта, step:<шаг>. */
export const askPay = (id: string, who: Executor, action: string, due: Due, bill: string): Step[] => [
  task(`${id}_ask`, who, action, due, [field(`${id}_came`, 'Деньги уже пришли', 'bool', { hint: 'Придут позже? Оставьте пустым. Потом поставьте «Оплачено» в списке «Кто ещё не заплатил»' })]),
  condition(`${id}_here`, 'Деньги уже пришли?', branch(`${id}_here_yes`, 'Да', all(when(`data.${id}_came`, 'eq', true)), record(`${id}_here_set`, 'update', PAYMENTS, bill, { pm_status: val('paid') })), branch(`${id}_here_no`, 'Нет', null)),
];
/** «К оплате: 1 000» в сообщении или задаче, а если платить нечего, ни слова. Пишут так: {{data.<id>_word}} {{data.<id>_topay}}. */
export const toPay = (id: string, sum: Ref): Step[] => [count(`${id}_topay`, 'К оплате', 'money', { expr: `если({${sum}} > 0; {${sum}})` }), count(`${id}_word`, 'Подпись к сумме', 'text', { expr: `если({data.${id}_topay} > 0; "К оплате:"; "")` })];
/** Заказ отменили: неоплаченный счёт больше не ждут, а если деньги уже взяли, сотрудник решает, сколько вернуть. Сколько пришло, лежит в data.<id>_paid. */
export function dropPay(id: string, o: { order: Ref; link: string; who: Executor; ask: string; comment: string }): Step[] {
  const his = (...s: string[]) => all(when(o.link, 'has', { ref: o.order }), when('pm_status', 'in', s));
  return [
    { ...record(`${id}_stop`, 'update', PAYMENTS, 'filter', { pm_status: val('cancel') }), filter: his('wait', 'late') } as Step,
    { id: `${id}_paid_step`, kind: 'total', baseId: PAYMENTS, filter: his('paid'), op: 'sum', of: 'pm_sum', field: field(`${id}_paid`, 'Клиент уже заплатил', 'money') },
    condition(`${id}_owe`, 'Клиент уже платил?',
      branch(`${id}_owe_yes`, 'Да', all(when(`data.${id}_paid`, 'gt', 0)),
        task(`${id}_back`, o.who, o.ask, { n: 1, unit: 'workday' }, [field(`${id}_sum`, 'Сколько вернули', 'money', { hint: 'Пусто или ноль: не возвращаем' })], { late: 'lead' }),
        condition(`${id}_gave`, 'Деньги вернули?', branch(`${id}_gave_yes`, 'Да', all(when(`data.${id}_sum`, 'gt', 0)), money(`${id}_out`, 'expense', 'categories.refunds', ACCOUNT, ref(`data.${id}_sum`), o.comment)), branch(`${id}_gave_no`, 'Нет', null))),
      branch(`${id}_owe_no`, 'Нет', null)),
  ];
}
/** Строка, с которой началась заявка: по ней находят оплаты и позиции именно этого заказа. */
export const selfRow = (id: string, base: string): Step => ({ id, kind: 'record', op: 'find', baseId: base, target: 'filter', filter: all(when('@no', 'eq', { ref: 'row.@no' })), set: [] });

// ——— Обращение ———

export interface NewOrder {
  base: string;
  title: string;
  /** Свои вопросы. Ключи начинаются с id процесса. */
  ask: FormField[];
  /** Чем заполнить карточку заказа. */
  set: (who: { client: Ref; name: Ref; phone: Ref }) => Values;
  /** Что увидит клиент, когда отправит форму. */
  thanks?: string;
  /** Что сделать, когда карточка готова. n: у каждой ветки свои id шагов. */
  then?: (card: string, n: 1 | 2 | 3) => Step[];
}
const card = (id: string, o: NewOrder, who: { name: Ref; phone: Ref }) => (client: Ref, n: 1 | 2 | 3): Step[] => [record(`${id}_card${n}`, 'create', o.base, 'source', o.set({ client, ...who })), ...(o.then?.(`${id}_card${n}`, n) ?? [])];
/** Клиент оставил заявку сам, по ссылке. */
export const orderByLink = (id: string, o: NewOrder): ProcessDef => def({
  start: { kind: 'link' }, title: o.title, form: [...callMe(id), ...o.ask],
  steps: [...withClient(id, { name: `data.${id}_name`, phone: `data.${id}_phone`, email: `data.${id}_email` }, card(id, o, { name: `data.${id}_name`, phone: `data.${id}_phone` })), end(`${id}_end`, o.thanks ?? 'Спасибо! Мы скоро свяжемся с вами', 'ok')],
});
/** Позвонили или написали: карточку заводит сотрудник. Постоянный клиент в базе не задвоится. */
export const orderByHand = (id: string, o: NewOrder): ProcessDef => def({
  title: o.title, form: [...whoIs(id), ...o.ask],
  steps: [condition(`${id}_who`, 'Клиент уже выбран?',
    branch(`${id}_chosen`, 'Да', all(when(`data.${id}_client`, 'filled')), ...card(id, o, { name: `data.${id}_client.cl_name`, phone: `data.${id}_client.cl_phone` })(`data.${id}_client`, 3)),
    branch(`${id}_new`, 'Нет', null, ...withClient(id, newOne(id), card(id, o, { name: `data.${id}_name`, phone: `data.${id}_phone` }))))],
});

// ——— Договориться о дне и доехать ———

export interface Visit {
  /** База заказа, её поля «Кто едет» и время выезда. */
  base: string;
  who: string;
  at: string;
  /** Где в заявке строка заказа. Нет значения: с неё заявка и началась. Иначе поле формы со связью: data.mwr_order. */
  of?: Ref;
  /** Кто договаривается и что делает. */
  desk: Executor;
  action: string;
  due?: Due;
  client: Ref;
  /** Подписи ответа и времени: «Договорились о замере», «Когда замер». */
  go: string;
  when: string;
  set: Values;
  /** Другой ответ, при котором ехать не нужно. */
  more?: { id: string; label: string; color: string; set: Values }[];
  /** Клиент отказался. */
  lost: (why: Operand) => Values;
  /** Не дозвонились три раза: об этом узнаёт управляющий, а звонят дальше раз в день. Нет значения: заказ закрывается с причиной «Не отвечают». */
  silent?: string;
  /** Тому, кто едет. */
  news: string;
  /** Клиенту за день и задача позвонить, если писать некуда. */
  remind: string;
  call: string;
}
export const targetOf = (of?: Ref): string => (of ? `ref:${of}` : 'source');
/** Выезд не состоялся: прежнее время свободно, иначе новое рядом с ним система сочла бы занятым. Потом о дне договариваются снова. */
export const anew = (id: string, key: string, o: Pick<Visit, 'base' | 'at' | 'of'>): Step[] => [record(`${id}_${key}_free`, 'update', o.base, targetOf(o.of), { [o.at]: CLEAR }), back(`${id}_${key}_back`, `${id}_ask`)];
/** Звонят, пока не договорятся о дне. За сутки до выезда клиенту напоминают, а перенесли день в карточке, и напоминание подождёт вместе с ним. Отмену заказа шаблон ловит сам: весь ход стоит внутри unless из recipes/steps.ts. */
export function arrange(id: string, o: Visit): Step[] {
  const said = `${id}_said`;
  const row = o.of ?? 'row';
  const target = targetOf(o.of);
  const answered = (x: string) => all(when(`data.${said}`, 'eq', x));
  const eve = { expr: `плюсдней({${row}.${o.at}}; -1)` };
  const far = all(when(`data.${id}_eve`, 'gt', { ref: 'today' }));
  return [
    task(`${id}_ask`, o.desk, o.action, o.due ?? { n: 1, unit: 'hour', work: true }, [
      field(said, 'Чем закончилось', 'list', {
        ...must, options: [choice('go', o.go, 'green'), ...(o.more ?? []).map((x) => choice(x.id, x.label, x.color)), choice('none', 'Не дозвонились', 'slate'), choice('later', 'Связаться позже', 'gold'), choice('no', 'Отказ', 'red')],
      }),
      field(`${id}_who`, 'Кто едет', 'user', { ...onlyFor(said, 'go'), default: ref(`${row}.${o.who}`) }),
      field(`${id}_at`, o.when, 'datetime', { ...onlyFor(said, 'go'), slot: { ...newSlot(), same: `${o.base}.${o.at}`, by: `${id}_who` } }),
      field(`${id}_day`, 'Когда связаться', 'date', onlyFor(said, 'later')), field(`${id}_why`, 'Почему отказ', 'list', { ...onlyFor(said, 'no'), options: REFUSED }),
    ], { late: 'lead' }),
    condition(`${id}_what`, 'Чем закончилось?',
      branch(`${id}_go`, o.go, answered('go'), record(`${id}_set`, 'update', o.base, target, { [o.who]: ref(`data.${id}_who`), [o.at]: ref(`data.${id}_at`), ...o.set }), notify(`${id}_tell`, { kind: 'ref', ref: `data.${id}_who` }, o.news)),
      ...(o.more ?? []).map((x) => branch(`${id}_${x.id}`, x.label, answered(x.id), record(`${id}_${x.id}_set`, 'update', o.base, target, x.set))),
      branch(`${id}_none`, 'Не дозвонились', answered('none'),
        count(`${id}_try`, 'Сколько раз звонили', 'number', { expr: `{data.${id}_try} + 1` }),
        condition(`${id}_enough`, 'Звонили уже три раза?',
          branch(`${id}_enough_yes`, 'Да', all(when(`data.${id}_try`, 'gte', 3)), ...(o.silent
            ? [notify(`${id}_boss`, role('owner'), o.silent), { ...count(`${id}_try`, 'Сколько раз звонили', 'number', { expr: '0' }), id: `${id}_afresh` } as Step, pause(`${id}_day_off`, workdays(1)), back(`${id}_more`, `${id}_ask`)]
            : [record(`${id}_silent`, 'update', o.base, target, o.lost(val('quiet'))), end(`${id}_quiet`, 'Не дозвонились за три раза')])),
          branch(`${id}_enough_no`, 'Нет', null, pause(`${id}_rest`, { n: 4, unit: 'hour', work: true }), back(`${id}_retry`, `${id}_ask`)))),
      branch(`${id}_later`, 'Связаться позже', answered('later'), untilDay(`${id}_till`, `data.${id}_day`), back(`${id}_again`, `${id}_ask`)),
      branch(`${id}_no`, 'Отказ', null, record(`${id}_lost`, 'update', o.base, target, o.lost(ref(`data.${id}_why`))), end(`${id}_end`, 'Отказ'))),
    count(`${id}_eve`, 'Накануне выезда', 'date', eve),
    condition(`${id}_far`, 'До выезда больше дня?',
      branch(`${id}_yes`, 'Да', far,
        untilDay(`${id}_wait`, `data.${id}_eve`), pause(`${id}_morning`, hours(10)), { ...count(`${id}_eve`, 'Накануне выезда', 'date', eve), id: `${id}_look` },
        condition(`${id}_still`, 'Выезд завтра?',
          branch(`${id}_moved`, 'День перенесли', far, back(`${id}_wait_more`, `${id}_far`)),
          branch(`${id}_sure`, 'Да', null, tell(`${id}_say`, o.client, o.remind,
            task(`${id}_call`, o.desk, o.call, { n: 4, unit: 'hour', work: true }, [field(`${id}_ready`, 'Что ответил клиент', 'list', { ...must, options: [choice('yes', 'Ждёт', 'green'), choice('none', 'Не дозвонились', 'slate'), choice('move', 'Нужно перенести', 'gold')] })]),
            condition(`${id}_shift`, 'Нужно перенести?', branch(`${id}_shift_yes`, 'Да', all(when(`data.${id}_ready`, 'eq', 'move')), ...anew(id, 'shift', o)), branch(`${id}_shift_no`, 'Нет', null)))))),
      branch(`${id}_soon`, 'Нет', null)),
    // Срок задачи того, кто едет: до конца следующего дня.
    count(`${id}_late`, 'Отчёт о выезде до', 'date', { expr: `плюсдней({${row}.${o.at}}; 1)` }),
  ];
}

// ——— Расчёт и ответ клиента ———

export interface Offer {
  base: string;
  desk: Executor;
  client: Ref;
  /** Поля заказа: статус, сумма, файл расчёта, причина отказа. Варианты статуса: count, sent, lost. */
  status: string;
  sum: string;
  file: string;
  why: string;
  /** Задача посчитать, её поля и срок. */
  action: string;
  due?: Due;
  form: [sum: string, file: string];
  /** Что получит клиент. */
  text: string;
  /** Писать некуда: сотрудник отправляет сам. */
  send: string;
  /** Узнать ответ. Сумму сюда не пишут: историю заявки открывает и тот, кто ездил на замер. */
  ask: string;
  /** Клиент согласен. */
  agreed: Step[];
}
/** Расчёт уходит клиенту, и ему звонят, пока он не ответит: согласен, думает, просит изменить или отказался. */
export function offer(id: string, o: Offer): Step[] {
  const said = `${id}_said`;
  const answered = (x: string) => all(when(`data.${said}`, 'eq', x));
  const step = (key: string, status: string, more: Values = {}) => record(`${id}_${key}`, 'update', o.base, 'source', { [o.status]: val(status), ...more });
  return [
    step('count', 'count'),
    task(`${id}_make`, o.desk, o.action, o.due ?? workdays(2), [field(`${id}_sum`, o.form[0], 'money', { ...must, default: ref(`row.${o.sum}`) }), field(`${id}_file`, o.form[1], 'file')], { late: 'lead' }),
    step('sent', 'sent', { [o.sum]: ref(`data.${id}_sum`), [o.file]: ref(`data.${id}_file`) }),
    { ...tell(`${id}_say`, o.client, o.text, task(`${id}_send`, o.desk, o.send, { n: 4, unit: 'hour', work: true })), files: [`data.${id}_file`] } as Step,
    task(`${id}_ask`, o.desk, o.ask, workdays(2), [
      field(said, 'Что решил клиент', 'list', { ...must, options: [choice('yes', 'Согласен', 'green'), choice('think', 'Думает', 'gold'), choice('change', 'Просит изменить', 'blue'), choice('no', 'Отказ', 'red')] }),
      field(`${id}_day`, 'Когда спросить снова', 'date', onlyFor(said, 'think')), field(`${id}_wish`, 'Что изменить', 'long', onlyFor(said, 'change')), field(`${id}_why`, 'Почему отказ', 'list', { ...onlyFor(said, 'no'), options: REFUSED }),
    ], { late: 'lead' }),
    condition(`${id}_what`, 'Что решил клиент?',
      branch(`${id}_think`, 'Думает', answered('think'), untilDay(`${id}_wait`, `data.${id}_day`), back(`${id}_again`, `${id}_ask`)),
      branch(`${id}_change`, 'Просит изменить', answered('change'), back(`${id}_redo`, `${id}_count`)),
      branch(`${id}_no`, 'Отказ', answered('no'), step('lost', 'lost', { [o.why]: ref(`data.${id}_why`) }), end(`${id}_end`, 'Отказ')),
      branch(`${id}_yes`, 'Согласен', null, ...o.agreed)),
  ];
}

// ——— Расходы по заказу ———

export interface Spending {
  /** База заказа, подпись поля и какие заказы ещё в работе. */
  base: string;
  label: string;
  where: Filter;
  /** Поле, где складываются расходы, и поле с планом, если его ведут. */
  total: string;
  plan?: string;
  /** С чем сравнить, если плана нет: сумма договора, ставка. Больше неё без согласия тоже не уйдёт: так ловят и опечатку в чеке. */
  cap: string;
  /** На что тратят и в какую статью это идёт. Последний вариант берёт всё остальное. */
  kinds: { id: string; label: string; color: string; category: string }[];
  boss: string;
}
/** Чек сразу попадает и в заказ, и в финансы. Вышли за план: решает управляющий. Заплатили свои: деньги вернут. */
export function spendOn(o: Spending): ProcessDef {
  const spend = (k: Spending['kinds'][number]) => money(`spd_${k.id}_out`, 'expense', k.category, ACCOUNT, ref('data.spd_sum'), '{{data.spd_what}}: {{data.spd_for}}');
  return def({
    title: '{{data.spd_what}}: {{data.spd_for}}',
    form: [
      field('spd_for', o.label, 'link', { ...must, linkBaseId: o.base, where: o.where }), field('spd_what', 'На что потратили', 'text', must),
      field('spd_kind', 'Вид расхода', 'list', { ...must, options: o.kinds.map((k) => choice(k.id, k.label, k.color)) }), field('spd_sum', 'Сумма', 'money', must), field('spd_bill', 'Фото чека', 'file'),
      field('spd_own', 'Заплатили свои деньги, нужно вернуть', 'bool'),
    ],
    steps: [
      condition('spd_right', 'Сумма больше нуля?', branch('spd_right_yes', 'Да', all(when('data.spd_sum', 'gt', 0))), branch('spd_right_no', 'Нет', null, end('spd_stop', 'Сумма должна быть больше нуля'))),
      count('spd_after', 'Потрачено вместе с этим', 'money', { expr: `{data.spd_for.${o.total}} + {data.spd_sum}` }),
      condition('spd_over', 'Больше, чем планировали?',
        branch('spd_over_yes', 'Да', { match: 'any', items: [
          ...(o.plan ? [all(when(`data.spd_for.${o.plan}`, 'filled'), when('data.spd_after', 'gt', { ref: `data.spd_for.${o.plan}` }))] : []),
          all(...(o.plan ? [when(`data.spd_for.${o.plan}`, 'empty')] : []), when(`data.spd_for.${o.cap}`, 'filled'), when('data.spd_after', 'gt', { ref: `data.spd_for.${o.cap}` })),
        ] }, approval('spd_ok', role(o.boss), 'согласует расход сверх плана: {{data.spd_what}}, {{data.spd_sum}}, {{data.spd_for}}', workdays(1))),
        branch('spd_over_no', 'Нет', null)),
      condition('spd_back', 'Вернуть деньги сотруднику?',
        branch('spd_back_yes', 'Да', all(when('data.spd_own', 'eq', true)), task('spd_pay', role(o.boss), 'возвращает деньги: {{req.starter}}, {{data.spd_sum}}, {{data.spd_what}}', workdays(2)), notify('spd_tell', starter, 'Деньги вернули: {{data.spd_what}}, {{data.spd_sum}}')),
        branch('spd_back_no', 'Нет', null)),
      { id: 'spd_add', kind: 'record', op: 'update', baseId: o.base, target: 'ref:data.spd_for', filter: all(), set: [{ fieldId: o.total, op: 'add', value: ref('data.spd_sum') }] },
      condition('spd_type', 'Вид расхода?', ...o.kinds.map((k, i) => branch(`spd_${k.id}`, k.label, i < o.kinds.length - 1 ? all(when('data.spd_kind', 'eq', k.id)) : null, spend(k)))),
    ],
  });
}
/** Ошиблись в чеке: лишнее уходит из расходов заказа сразу, а операцию в финансах правит управляющий. Убавить больше, чем записано, нельзя. */
export const spendFix = (o: Pick<Spending, 'base' | 'label' | 'where' | 'total' | 'boss'>): ProcessDef => def({
  title: 'Исправить расход: {{data.spx_for}}, {{data.spx_sum}}',
  form: [
    field('spx_for', o.label, 'link', { ...must, linkBaseId: o.base, where: o.where }), field('spx_sum', 'Сколько записали лишнего', 'money', { ...must, hint: 'Вписали 5 000 вместо 500? Здесь 4 500. Расхода не было совсем? Вся его сумма' }), field('spx_why', 'Что случилось', 'text', must),
  ],
  steps: [
    condition('spx_right', 'Сумма больше нуля?', branch('spx_right_yes', 'Да', all(when('data.spx_sum', 'gt', 0))), branch('spx_right_no', 'Нет', null, end('spx_stop', 'Сумма должна быть больше нуля'))),
    {
      id: 'spx_cut', kind: 'record', op: 'update', baseId: o.base, target: 'ref:data.spx_for', filter: all(), set: [{ fieldId: o.total, op: 'sub', value: ref('data.spx_sum'), min: val(0) }],
      branches: [branch('spx_enough', 'Хватило', null), branch('spx_short', 'Не хватило', null, end('spx_much', 'Столько по этому заказу не записано. Проверьте сумму'))],
    },
    task('spx_fix', role(o.boss), 'исправляет расход в финансах: {{data.spx_for}}, лишние {{data.spx_sum}}. {{data.spx_why}}', workdays(1), [field('spx_done', 'В финансах исправлено', 'bool', { ...must, onlyYes: true, hint: 'Отмените неверную операцию. Часть суммы верна? Запишите её заново' })], { late: 'lead' }),
  ],
});
