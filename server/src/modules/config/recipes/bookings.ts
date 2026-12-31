// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Бронь по дням: клиент выбирает место и дни сам или звонит, предоплату ждут до срока, отмена отпускает дни. Из этих кусков собраны прокат и посуточная аренда.
// Поля базы броней называются одинаково, меняется только приставка: rnl_from и sty_from, rnl_place и sty_place.
import type { FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, FormField, Operand, ProcessDef, Ref, Step } from '@crm/shared/process';
import { newStay } from '@crm/shared/slots';
import { all, any, back, branch, choice, CLEAR, condition, end, field, money, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { CLIENTS, def, PAYMENTS } from '../templates/common.ts';
import { ACCOUNT } from '../templates/kit.ts';
import { workHours } from './fixing.ts';
import { bill, count, onlyFor, pause } from './orders.ts';
import { callMe, whoIs } from './pipeline.ts';
import { howMany, tell, withClient } from './steps.ts';

type Values = Record<string, Operand | typeof CLEAR>;

export interface Days {
  base: string;
  key: string;
  /** Что бронируют: база, подпись поля, её поле с ценой за день и какие строки можно брать. */
  place: { base: string; label: string; price: string; where: Filter };
  /** Последний день свободен для следующего: выезд и заезд в один день. Нет: он тоже занят, и цена считается за каждый день. */
  turn: boolean;
  max: number;
  from: string;
  until: string;
  desk: Executor;
}
/** Поле «Оплат», по которому видно, за какую бронь платят. */
export const payFor = (o: Pick<Days, 'base' | 'key'>, name: string): FieldDef => field(`${o.key}_pay`, name, 'link', { linkBaseId: o.base });
/** Поля, на которых держится бронь. sum: подпись суммы, paid: что уже пришло, считается по «Оплатам». */
export const bookFields = (o: Days, sum: string): FieldDef[] => {
  const x = (name: string) => `${o.key}_${name}`;
  return [
    field(x('place'), o.place.label, 'link', { linkBaseId: o.place.base }), field(x('from'), o.from, 'date', { stay: { ...newStay(x('until')), by: x('place'), where: o.place.where, turn: o.turn, max: o.max } }), field(x('until'), o.until, 'date'),
    field(x('sum'), sum, 'money', { hint: 'Цена за день, умноженная на число дней. Можно поправить' }), field(x('pre'), 'Предоплата', 'money', { hint: 'Сколько ждём заранее. Пусто: бронь без предоплаты' }), field(x('hold'), 'Ждём предоплату до', 'date'),
    field(x('paid'), 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: x('pay'), op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field(x('left'), 'Осталось заплатить', 'formula', { resultType: 'money', expr: `{${x('sum')}} - {${x('paid')}}` }),
    field(x('was'), 'С какого дня была бронь', 'date', { hint: 'Ставит отмена: сами дни снова свободны' }), field(x('note'), 'Пожелания', 'long'),
  ];
};
/** Оплата по брони попадает в «Оплаты» вместе со ссылкой на неё. row: шаг, который нашёл или изменил бронь. */
export const forBooking = (o: Pick<Days, 'key'>, row: string): Values => ({ [`${o.key}_pay`]: ref(`step.${row}.rowId`) });
const nights = (o: Days, from: string, until: string) => ({ expr: o.turn ? `макс(дней({${from}}; {${until}}); 1)` : `макс(дней({${from}}; {${until}}) + 1; 1)` }).expr;
/** Место и дни в форме. Занятые дни не предлагаются ни клиенту, ни сотруднику. */
const pick = (id: string, o: Days, outside: boolean): FormField[] => [
  field(`${id}_place`, o.place.label, 'link', { linkBaseId: o.place.base, ...(outside ? {} : { ...must, where: o.place.where }) }),
  field(`${id}_from`, o.from, 'date', { ...must, stay: { ...newStay(`${id}_until`), same: `${o.base}.${o.key}_from`, by: `${id}_place` } }), field(`${id}_until`, o.until, 'date', must),
];

export interface Book {
  title: string;
  /** Свои вопросы и куда их записать. Ключи начинаются с id процесса. */
  ask: FormField[];
  set: Values;
}
const card = (id: string, o: Days, b: Book, client: boolean): Step => {
  const x = (name: string) => `${o.key}_${name}`;
  const data = (name: string) => `data.${id}_${name}`;
  const place = `{${data('place')}.${o.place.price.replace(/_\w+$/, '_name')}}`;
  return record(`${id}_card`, 'create', o.base, 'source', {
    [x('name')]: { expr: client ? `текст(${place}; ", "; если(пусто({${data('client')}.cl_name}); {${data('name')}}; {${data('client')}.cl_name}))` : `текст(${place}; ", "; {${data('name')}})` },
    ...(client ? { [x('client')]: ref(data('client')) } : {}), [x('place')]: ref(data('place')), [x('from')]: ref(data('from')), [x('until')]: ref(data('until')), [x('note')]: ref(data('note')),
    [x('sum')]: { expr: `{${data('place')}.${o.place.price}} * ${nights(o, data('from'), data('until'))}` }, [x('status')]: val('new'), ...b.set,
  });
};
const found = (id: string, o: Days, email?: string): Step[] =>
  withClient(`${id}n`, { name: `data.${id}_name`, phone: `data.${id}_phone`, ...(email ? { email } : {}) }, (who, n) => [record(`${id}_who${n}`, 'update', o.base, `step:${id}_card`, { [`${o.key}_client`]: ref(who) })]);
/** Сколько ждать предоплату: спрашивают и по телефону, и когда подтверждают бронь с сайта. */
const prepay = (id: string, only?: { said: string; is: string }): FormField[] => {
  const asked = only ? [when(only.said, 'eq', only.is)] : [];
  const need = all(...asked, when(`${id}_pre`, 'gt', 0));
  return [
    field(`${id}_pre`, 'Предоплата', 'money', { ...(only ? { showWhen: all(...asked) } : {}), hint: 'Пусто: бронь без предоплаты' }), field(`${id}_hold`, 'Ждём предоплату до', 'date', { showWhen: need, requiredWhen: need, hint: 'Не придёт: вам предложат снять бронь' }),
  ];
};
/** Подтвердили: без предоплаты бронь стоит сразу, с предоплатой держится до срока. */
const settle = (id: string, o: Days): Step => condition(`${id}_paying`, 'Нужна предоплата?',
  branch(`${id}_paying_yes`, 'Да', all(when(`data.${id}_pre`, 'gt', 0)), record(`${id}_held`, 'update', o.base, `step:${id}_card`, { [`${o.key}_pre`]: ref(`data.${id}_pre`), [`${o.key}_hold`]: ref(`data.${id}_hold`), [`${o.key}_status`]: val('hold') })),
  branch(`${id}_paying_no`, 'Нет', null, record(`${id}_sure`, 'update', o.base, `step:${id}_card`, { [`${o.key}_status`]: val('sure') })));

/** Клиент бронирует сам. Дни держатся сразу, а сотрудник звонит, подтверждает и договаривается о предоплате. */
export const bookByLink = (id: string, o: Days, b: Book & { action: string }): ProcessDef => def({
  start: { kind: 'link' }, title: b.title, form: [...callMe(id), ...pick(id, o, true), ...b.ask, field(`${id}_note`, 'Пожелания', 'long')],
  steps: [
    card(id, o, b, false), ...found(id, o, `data.${id}_email`),
    task(`${id}_call`, o.desk, b.action, workHours(1), [
      field(`${id}_said`, 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Подтвердили', 'green'), choice('none', 'Не дозвонились', 'slate'), choice('no', 'Отказ', 'red')] }), ...prepay(id, { said: `${id}_said`, is: 'yes' }),
    ], { late: 'lead' }),
    condition(`${id}_what`, 'Чем закончилось?',
      branch(`${id}_yes`, 'Подтвердили', all(when(`data.${id}_said`, 'eq', 'yes')), settle(id, o)),
      branch(`${id}_none`, 'Не дозвонились', all(when(`data.${id}_said`, 'eq', 'none')), pause(`${id}_rest`, workHours(2)), back(`${id}_retry`, `${id}_call`)),
      branch(`${id}_no`, 'Отказ', null, record(`${id}_off`, 'update', o.base, `step:${id}_card`, { [`${o.key}_status`]: val('cancel') }), end(`${id}_lost`, 'Отказ'))),
  ],
});
/** Позвонили или пришли. now: что можно сделать сразу, если берут сегодня. */
export const bookByHand = (id: string, o: Days, b: Book & { now?: { label: string; status: string } }): ProcessDef => {
  const today = field(`${id}_now`, b.now?.label ?? '', 'bool');
  const go = all(when(`data.${id}_now`, 'eq', true));
  return def({
    title: b.title, form: [...whoIs(id), ...pick(id, o, false), ...b.ask, ...(b.now ? [today] : []), ...prepay(id).map((f) => (b.now ? { ...f, showWhen: { match: 'all' as const, items: [when(`${id}_now`, 'eq', false), ...(f.showWhen ? [f.showWhen] : [])] } } : f)), field(`${id}_note`, 'Пожелания', 'long')],
    steps: [
      card(id, o, b, true), condition(`${id}_who`, 'Клиент уже выбран?', branch(`${id}_who_yes`, 'Да', all(when(`data.${id}_client`, 'filled'))), branch(`${id}_who_no`, 'Нет', null, ...found(id, o))),
      ...(b.now ? [condition(`${id}_today`, 'Берут прямо сейчас?', branch(`${id}_today_yes`, 'Да', go, record(`${id}_give`, 'update', o.base, `step:${id}_card`, { [`${o.key}_status`]: val(b.now.status) })), branch(`${id}_today_no`, 'Нет', null, settle(id, o)))] : [settle(id, o)]),
    ],
  });
};

export interface Hold {
  title: string;
  /** Клиенту: сколько и до какого дня. */
  text: string;
  /** Писать некуда: попросить самому. */
  ask: string;
  /** Срок вышел, а денег нет. */
  late: string;
  /** За что платёж. */
  what: Operand;
  news: string;
}
/** Предоплату просят, ждут до срока и сами снимают вопрос, когда она пришла. Не пришла: сотрудник решает, подождать или снять бронь. */
export function holdFlow(id: string, o: Pick<Days, 'base' | 'key' | 'desk'>, h: Hold): ProcessDef {
  const x = (name: string) => `${o.key}_${name}`;
  const data = (name: string) => `data.${id}_${name}`;
  const row = (name: string) => `row.${x(name)}`;
  const pay = `step:${id}_bill`;
  return def({
    start: { kind: 'row', baseId: o.base, on: 'change', filter: all(when(x('status'), 'eq', 'hold'), when(x('pre'), 'gt', 0)) }, title: h.title,
    steps: [
      // Шаг ничего не меняет: по нему оплата узнаёт свою бронь.
      record(`${id}_self`, 'update', o.base, 'source', { [x('status')]: val('hold') }),
      bill(`${id}_bill`, { what: h.what, client: row('client'), sum: row('pre'), until: row('hold'), more: forBooking(o, `${id}_self`) }),
      count(`${id}_dead`, 'Ждём до конца дня', 'date', { expr: `плюсдней({${row('hold')}}; 1)` }),
      {
        id: `${id}_race`, kind: 'parallel', join: 'first', branches: [
          branch(`${id}_paid`, 'Предоплата пришла', null, { id: `${id}_see`, kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('pm_status', 'eq', 'paid')), baseId: PAYMENTS, target: pay }),
          // Заплатили раньше, чем менеджер успел попросить: просить уже не нужно, и его задача закроется сама.
          branch(`${id}_time`, 'Срок вышел', null, tell(`${id}_say`, row('client'), h.text, task(`${id}_ask`, o.desk, h.ask, workHours(2))), { id: `${id}_wait`, kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: data('dead'), filter: all() }, pause(`${id}_morning`, { n: 9, unit: 'hour' })),
          branch(`${id}_moved`, 'Бронь подтвердили или сняли', null, { id: `${id}_free`, kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when(x('status'), 'ne', 'hold')) }),
        ],
      },
      condition(`${id}_what`, 'Предоплата пришла?',
        branch(`${id}_yes`, 'Да', all(when(`step.${id}_bill.pm_status`, 'eq', 'paid'), when(row('status'), 'eq', 'hold')), record(`${id}_sure`, 'update', o.base, 'source', { [x('status')]: val('sure') }), { id: `${id}_tell`, kind: 'notify', who: o.desk, text: h.news }),
        branch(`${id}_off`, 'Бронь уже не ждёт', all(when(row('status'), 'ne', 'hold'))),
        branch(`${id}_no`, 'Нет', null,
          // О предоплате спрашивают здесь: без срока её не трогает общий процесс «Оплата просрочена», и второй такой же задачи нет.
          record(`${id}_quiet`, 'update', PAYMENTS, pay, { pm_until: CLEAR }),
          task(`${id}_late`, o.desk, h.late, workHours(4), [
            field(`${id}_said`, 'Что решили', 'list', { ...must, options: [choice('paid', 'Деньги пришли', 'green'), choice('more', 'Ждём ещё', 'gold'), choice('off', 'Снять бронь', 'red')] }), field(`${id}_day`, 'До какого дня', 'date', onlyFor(`${id}_said`, 'more')),
          ], { late: 'lead' }),
          condition(`${id}_then`, 'Что решили?',
            branch(`${id}_got`, 'Деньги пришли', all(when(data('said'), 'eq', 'paid')), record(`${id}_mark`, 'update', PAYMENTS, pay, { pm_status: val('paid') }), record(`${id}_ok`, 'update', o.base, 'source', { [x('status')]: val('sure') })),
            branch(`${id}_more`, 'Ждём ещё', all(when(data('said'), 'eq', 'more')), record(`${id}_shift`, 'update', o.base, 'source', { [x('hold')]: ref(data('day')) }), record(`${id}_later`, 'update', PAYMENTS, pay, { pm_until: ref(data('day')) }),
              { ...count(`${id}_dead`, 'Ждём до конца дня', 'date', { expr: `плюсдней({${data('day')}}; 1)` }), id: `${id}_next` } as Step, back(`${id}_again`, `${id}_race`)),
            branch(`${id}_drop`, 'Снять бронь', null, record(`${id}_cancel`, 'update', o.base, 'source', { [x('status')]: val('cancel') }))))),
    ],
  });
}
/**
 * Поставили «Отменена», и дни снова свободны, а какие были, видно в карточке. Неоплаченную предоплату больше не ждут. Уже заплатили: сотрудник решает, вернуть ли деньги.
 * statuses: какие ещё статусы отпускают дни, например «Не приехали».
 */
export function freeFlow(id: string, o: Days, t: { title: string; ask: string; back: string; statuses?: string[] }): ProcessDef {
  const x = (name: string) => `${o.key}_${name}`;
  return def({
    start: { kind: 'row', baseId: o.base, on: 'change', filter: all(when(x('status'), 'in', ['cancel', ...(t.statuses ?? [])]), when(x('from'), 'filled')) }, title: t.title,
    steps: [
      record(`${id}_free`, 'update', o.base, 'source', { [x('was')]: ref(`row.${x('from')}`), [x('from')]: CLEAR, [x('until')]: CLEAR }),
      { ...record(`${id}_stop`, 'update', PAYMENTS, 'filter', { pm_status: val('cancel') }), filter: all(when(x('pay'), 'eq', { ref: `step.${id}_free.rowId` }), when('pm_status', 'in', ['wait', 'late'])) } as Step,
      condition(`${id}_paid`, 'Клиент уже платил?',
        branch(`${id}_paid_yes`, 'Да', all(when(`row.${x('paid')}`, 'gt', 0)),
          task(`${id}_ask`, o.desk, t.ask, workdays(1), [field(`${id}_sum`, 'Сколько вернули', 'money', { hint: 'Пусто или ноль: не возвращаем' })], { late: 'lead' }),
          condition(`${id}_back`, 'Деньги вернули?', branch(`${id}_back_yes`, 'Да', all(when(`data.${id}_sum`, 'gt', 0)), money(`${id}_out`, 'expense', 'categories.refunds', ACCOUNT, ref(`data.${id}_sum`), t.back)), branch(`${id}_back_no`, 'Нет', null))),
        branch(`${id}_paid_no`, 'Нет', null)),
    ],
  });
}
/** Остаются дольше. День лежит в data.<id>_day. Дальше занято или день раньше прежнего: задача to вернётся с подсказкой data.<id>_note, и бронь следующего клиента цела. */
export function longer(id: string, o: Days, to: string): Step[] {
  const x = (name: string) => `${o.key}_${name}`;
  const day = `data.${id}_day`;
  return [
    howMany(`${id}_busy`, 'Сколько броней мешает', o.base, all(when(x('place'), 'eq', { ref: `row.${x('place')}` }), when(x('from'), o.turn ? 'gte' : 'gt', { ref: `row.${x('until')}` }), when(x('from'), o.turn ? 'lt' : 'lte', { ref: day }))),
    condition(`${id}_fits`, 'Эти дни свободны?',
      branch(`${id}_fits_no`, 'Нет', any(when(`data.${id}_busy`, 'gt', 0), when(day, 'lte', { ref: `row.${x('until')}` })), { ...count(`${id}_note`, 'Подсказка', 'text', { expr: '"Продлить не вышло: на эти дни уже есть бронь, или день раньше прежнего. Назовите другой."' }), id: `${id}_hint` }, back(`${id}_other`, to)),
      branch(`${id}_fits_yes`, 'Да', null,
        count(`${id}_plus`, 'Доплата за продление', 'money', { expr: `{row.${x('place')}.${o.place.price}} * дней({row.${x('until')}}; {${day}})` }),
        { ...record(`${id}_longer`, 'update', o.base, 'source', { [x('until')]: ref(day) }), set: [{ fieldId: x('until'), value: ref(day) }, { fieldId: x('sum'), op: 'add', value: ref(`data.${id}_plus`) }] } as Step)),
  ];
}
/** Взяли деньги по брони: сейчас или к сроку. id: приставка полей формы _paid, _total, _pay. row: шаг, который изменил бронь. */
export const takeForm = (id: string, o: Days, only: { said: string; is: string }): FormField[] => {
  const asked = when(only.said, 'eq', only.is);
  const priced = all(asked, when(`${id}_paid`, 'in', ['now', 'later']));
  const later = all(asked, when(`${id}_paid`, 'eq', 'later'));
  return [
    field(`${id}_paid`, 'Оплата', 'list', { showWhen: all(asked), requiredWhen: all(asked), options: [choice('now', 'Заплатили сейчас', 'green'), choice('later', 'Заплатят позже', 'gold'), choice('none', 'Уже оплачено', 'slate')] }),
    field(`${id}_total`, 'Сумма', 'money', { showWhen: priced, requiredWhen: priced, default: ref(`row.${o.key}_left`) }), field(`${id}_pay`, 'Заплатить до', 'date', { showWhen: later, requiredWhen: later }),
  ];
};
export const take = (id: string, o: Days, row: string): Step => {
  const paid = (key: string, status: 'paid' | 'wait') => record(`${id}_${key}_bill`, 'create', PAYMENTS, 'source', {
    pm_what: ref(`row.${o.key}_name`), pm_client: ref(`row.${o.key}_client`), pm_sum: ref(`data.${id}_total`), pm_status: val(status), ...(status === 'paid' ? { pm_paid: ref('today') } : { pm_until: ref(`data.${id}_pay`) }), ...forBooking(o, row),
  });
  return condition(`${id}_cash`, 'Как с оплатой?',
    branch(`${id}_now`, 'Заплатили сейчас', all(when(`data.${id}_paid`, 'eq', 'now'), when(`data.${id}_total`, 'gt', 0)), paid('now', 'paid')),
    branch(`${id}_later`, 'Заплатят позже', all(when(`data.${id}_paid`, 'eq', 'later'), when(`data.${id}_total`, 'gt', 0)), paid('later', 'wait')), branch(`${id}_none`, 'Остальное', null));
};
/** Клиент был сегодня: по этому дню видно, кто давно не возвращался. */
export const wasHere = (id: string, client: Ref): Step => condition(`${id}_known`, 'Клиент указан?', branch(`${id}_known_yes`, 'Да', all(when(client, 'filled')), record(`${id}_last`, 'update', CLIENTS, `ref:${client}`, { cl_last: ref('today') })), branch(`${id}_known_no`, 'Нет', null));
