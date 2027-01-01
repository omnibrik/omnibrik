// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Вещь оставили мастеру: приняли, осмотрели, назвали цену, получили согласие, сделали, отдали и взяли оплату. Из этих кусков собраны автосервис и сервисный центр.
// Поля базы заказа называются одинаково, меняется только приставка: aor_status и wr_status, aor_work и wr_work.
import type { FieldDef, ListOption } from '@crm/shared/fields';
import type { Due, Executor, FormField, Operand, ProcessDef, Ref, Step, TaskStep } from '@crm/shared/process';
import { all, any, back, branch, choice, CLEAR, condition, end, field, money, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { def } from '../templates/common.ts';
import { ACCOUNT } from '../templates/kit.ts';
import { cash, count, dropPay, onlyFor, owedFields, owes, REFUSED, selfRow, settle, settleForm, someone, targetOf, toPay, untilDay } from './orders.ts';
import { howMany, tell } from './steps.ts';
import { reply, type Reply } from './terms.ts';

type Values = Record<string, Operand | typeof CLEAR>;
/** Рабочие часы: ночью и в выходные срок не идёт. */
export const workHours = (n: number): Due => ({ n, unit: 'hour', work: true });

// ——— База заказа ———

/** Общие статусы. Свои варианты, например «Записан», шаблон ставит рядом. */
export const HOW: ListOption[] = [choice('look', 'Сначала осмотр и цена', 'gold'), choice('known', 'Цена уже известна', 'green')];
/** Поля, на которых держится путь заказа. until: до какого дня или часа обещали отдать, sum: поле с итогом. В «Оплаты» добавьте paidFor: по нему считается, сколько уже пришло. */
export const fixFields = (key: string, o: { base: string; until: 'date' | 'datetime'; sum: FieldDef }): FieldDef[] => [
  field(`${key}_how`, 'Как договорились о цене', 'list', { options: HOW }), field(`${key}_master`, 'Мастер', 'user', { owner: true, people: { roles: ['roles.master'] } }),
  field(`${key}_todo`, 'Что нужно сделать', 'long'), field(`${key}_work`, 'Работа', 'money', { hint: 'С этой суммы мастеру считается процент' }), field(`${key}_parts`, 'Запчасти и материалы', 'money'), o.sum,
  ...owedFields(o.sum.id, { paid: `${key}_paid`, left: `${key}_left`, link: `${key}_pay` }),
  field(`${key}_until`, 'Обещали отдать', o.until), field(`${key}_did`, 'Что сделано', 'long'), field(`${key}_photo`, 'Фото при приёме', 'file'),
];

/** Поле «Оплат» со ссылкой на заказ. */
export const paidFor = (key: string, base: string, name: string): FieldDef => field(`${key}_pay`, name, 'link', { linkBaseId: base });
/** Деньги вперёд, например за дорогую запчасть: доход записан сразу, а при выдаче останется взять меньше. */
export const advance = (id: string, o: { base: string; key: string; sum: string; label: string; open: string[]; title: string; client: string }): ProcessDef => def({
  title: o.title, form: [field(`${id}_for`, o.label, 'link', { ...must, linkBaseId: o.base, where: all(when(`${o.key}_status`, 'in', o.open)) }), field(`${id}_sum`, 'Сколько взяли', 'money', must)],
  steps: [
    condition(`${id}_right`, 'Сумма подходит?',
      branch(`${id}_wrong`, 'Нет', { match: 'any', items: [when(`data.${id}_sum`, 'lte', 0), all(when(`data.${id}_for.${o.sum}`, 'filled'), when(`data.${id}_sum`, 'gt', { ref: `data.${id}_for.${o.key}_left` }))] }, end(`${id}_stop`, 'Взять можно больше нуля и не больше, чем осталось заплатить. Проверьте сумму')), branch(`${id}_ok`, 'Да', null)),
    cash(`${id}_in`, { what: { expr: `текст("Предоплата: "; {data.${id}_for.${o.key}_name})` }, client: `data.${id}_for.${o.client}`, sum: `data.${id}_sum`, more: { [`${o.key}_pay`]: ref(`data.${id}_for`) } }),
  ],
});

// ——— Приёмка ———

export interface Intake {
  base: string;
  key: string;
  sum: string;
  until: 'date' | 'datetime';
}
/** Как договорились о цене и к какому сроку. more: что осмотреть и записать, у машины пробег, у телефона внешний вид. only: при каком ответе всё это спрашивать. */
export function intake(id: string, o: Pick<Intake, 'until'>, more: FormField[], only?: { said: string; is: string | boolean }): FormField[] {
  const asked = only ? [when(only.said, 'eq', only.is)] : [];
  const show = (f: FormField): FormField => ({
    ...f, ...(only ? { showWhen: { match: 'all', items: [...asked, ...(f.showWhen ? [f.showWhen] : [])] }, ...(f.required ? { required: undefined, requiredWhen: all(...asked) } : {}) } : {}),
  });
  return [
    ...more, field(`${id}_how`, 'Как договорились о цене', 'list', { ...must, options: HOW }),
    field(`${id}_price`, 'Цена работы', 'money', { showWhen: all(when(`${id}_how`, 'eq', 'known')), hint: 'Столько возьмёте, когда отдадите. Не знаете? Оставьте пустым и впишите при выдаче' }),
    field(`${id}_until`, 'Когда обещаете отдать', o.until), field(`${id}_master`, 'Мастер', 'user', { hint: 'Пусто: возьмёт любой мастер' }),
  ].map(show);
}
/** Карточка заказа после приёмки. Статус меняется последним: с него начинается весь путь. price: обычная цена, если свою не вписали. */
export const accepted = (id: string, o: Intake, target: string, set: Values = {}, price?: Ref): Step[] => {
  const x = (name: string) => `${o.key}_${name}`;
  const agreed: Operand = price ? { expr: `если(пусто({data.${id}_price}); {${price}}; {data.${id}_price})` } : ref(`data.${id}_price`);
  return [
    condition(`${id}_priced`, 'Цена уже известна?', branch(`${id}_priced_yes`, 'Да', all(when(`data.${id}_how`, 'eq', 'known')), record(`${id}_worth`, 'update', o.base, target, { [x('work')]: agreed, [o.sum]: agreed })), branch(`${id}_priced_no`, 'Нет', null)),
    record(`${id}_in`, 'update', o.base, target, { [x('how')]: ref(`data.${id}_how`), [x('until')]: ref(`data.${id}_until`), [x('master')]: ref(`data.${id}_master`), ...set, [x('status')]: val('new') }),
  ];
};

// ——— Осмотр, согласие, работа, выдача ———

export interface Fix extends Intake {
  /** Кто говорит с клиентом и берёт деньги. */
  desk: Executor;
  client: Ref;
  /** Название заказа: им подписаны оплаты. */
  name: Ref;
  /** Задачи: осмотреть, посчитать цену, сделать, позвонить «готово», отдать, вернуть после отказа. В выдачу и цену поставьте подсказку {{data.<id>_note}}. */
  see: string;
  price: string;
  work: string;
  call: string;
  hand: string;
  refund: string;
  /** Мастеру: от дополнительной работы клиент отказался, делаем то, о чём договорились. */
  stop: string;
  /** Отказ поставили в карточке, пока шла работа: какие это статусы, что сказать мастеру и что спросить, если деньги уже взяли. */
  off: { statuses: string[]; news: string; ask: string; back: string };
  /** Клиенту: согласны ли на цену и что всё готово. */
  offer: Pick<Reply, 'text' | 'page' | 'ask' | 'news' | 'alone'>;
  ready: string;
  /** Вложенный процесс «Нужна запчасть»: его ключ и поля формы. */
  part: { process: string; order: string; what: string };
  /** Что ещё спросить при выдаче и что записать, когда вещь отдали. */
  out: { form: FormField[]; steps: Step[]; set?: Values };
  /** Клиент отказался от работы: что спросить, когда вещь возвращают, и что записать. */
  no: { form: FormField[]; steps: Step[]; set?: Values };
  /** Часть работ клиент отложил. Его слова лежат в data.<id>_ok_rest. */
  later: Step[];
}
/**
 * Путь заказа от приёмки до выдачи, по строке базы. Без согласия мастер не начнёт, а нашёл ещё работу: цену согласуют снова, и отказ от неё прежнюю работу не отменяет.
 * Заказ отменили прямо в карточке: задача мастера снимается, и отменённое само не оживёт. Взяли меньше, чем договорились: остаток не теряется.
 * Отдать дороже, чем согласовали, задача не даст. Работа без запчастей лежит в data.<id>_share: с неё правило «Мотивации» считает процент исполнителю шага <id>_fix.
 */
export function fixFlow(id: string, o: Fix): Step[] {
  const x = (name: string) => `${o.key}_${name}`;
  const row = (name: string) => `row.${x(name)}`;
  const data = (name: string) => `data.${id}_${name}`;
  const set = (name: string, values: Values) => record(`${id}_${name}`, 'update', o.base, 'source', values);
  const his = someone(row('master'), 'master');
  const more = all(when(data('said'), 'eq', 'more'));
  const answered = (key: string) => all(when(data('ok_said'), 'eq', key));
  const what: Operand = { ref: o.name };
  return [{
    id: `${id}_race`, kind: 'parallel', join: 'first', branches: [
      branch(`${id}_off`, 'Клиент отказался', null,
        { id: `${id}_watch`, kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when(x('status'), 'in', o.off.statuses)) }, notify(`${id}_halt`, his, o.off.news)),
      branch(`${id}_alive`, 'Заказ в работе', null,
          condition(`${id}_gate`, 'Нужно согласовать цену?',
            branch(`${id}_gate_yes`, 'Да', any(when(row('how'), 'eq', 'look'), when(data('said'), 'eq', 'more')),
              condition(`${id}_saw`, 'Уже осмотрели?',
                branch(`${id}_saw_yes`, 'Да', more),
                branch(`${id}_saw_no`, 'Нет', null,
                  task(`${id}_see`, his, o.see, workHours(4), [
                    field(`${id}_todo`, 'Что нужно сделать', 'long', { ...must, hint: 'Простыми словами: это прочитает клиент' }), field(`${id}_need`, 'Какие запчасти заказать', 'text', { hint: 'Пусто, если всё есть' }), field(`${id}_seen`, 'Фото', 'file'),
                  ], { late: 'lead' }),
                  set('found', { [x('todo')]: ref(data('todo')), [x('master')]: ref(`step.${id}_see.@by`) }))),
              task(`${id}_price`, o.desk, o.price, workHours(2), [
                field(`${id}_work`, 'Работа', 'money', { ...must, default: ref(row('work')) }), field(`${id}_parts`, 'Запчасти и материалы', 'money', { default: ref(row('parts')), hint: 'Цена для клиента. Пусто, если их нет' }),
                field(`${id}_until`, 'Когда будет готово', o.until, { ...must, default: ref(row('until')) }),
              ], { late: 'lead' }),
              count(`${id}_cost`, 'Цена вместе с запчастями', 'money', { expr: `{${data('work')}} + {${data('parts')}}` }), set('ask', { [x('status')]: val('ask') }),
              ...reply(`${id}_ok`, {
                ...o.offer, who: o.desk, client: o.client,
                options: [
                  { ...choice('yes', 'Согласен', 'green') }, { ...choice('part', 'Сделать только часть', 'gold'), form: [field(`${id}_ok_rest`, 'Что пока не делать', 'long', must)] },
                  { ...choice('no', 'Не нужно', 'red'), form: [field(`${id}_ok_why`, 'Почему', 'list', { ...must, options: REFUSED })] },
                ],
              }),
              condition(`${id}_what`, 'Что ответил клиент?',
                branch(`${id}_part`, 'Сделать только часть', answered('part'), ...o.later, { ...count(`${id}_note`, 'Подсказка', 'text', { expr: `текст("Клиент просит пока не делать: "; {${data('ok_rest')}})` }), id: `${id}_hint` }, back(`${id}_redo`, `${id}_price`)),
                branch(`${id}_no`, 'Не нужно', answered('no'),
                  condition(`${id}_still`, 'Работа уже начата?',
                    branch(`${id}_still_yes`, 'Да', more, set('same', { [x('status')]: val('work') }), notify(`${id}_stop`, his, o.stop), back(`${id}_go_on`, `${id}_fix`)),
                    branch(`${id}_still_no`, 'Нет', null,
                      set('refused', { [x('status')]: val('refused'), [x('why')]: ref(data('ok_why')) }), back(`${id}_leave`, `${id}_refused_row`)))),
                branch(`${id}_yes`, 'Согласен', null, set('agreed', { [x('work')]: ref(data('work')), [x('parts')]: ref(data('parts')), [o.sum]: ref(data('cost')), [x('until')]: ref(data('until')) })))),
            branch(`${id}_gate_no`, 'Нет', null)),
          set('go', { [x('status')]: val('work') }),
          condition(`${id}_lack`, 'Нужно заказать запчасти?',
            branch(`${id}_lack_yes`, 'Да', all(when(data('need'), 'filled'), when(data('need'), 'ne', { ref: data('ordered') })),
              count(`${id}_ordered`, 'Уже заказали', 'text', { expr: `{${data('need')}}` }),
              { id: `${id}_buy`, kind: 'subprocess', processId: o.part.process, wait: true, inputs: [{ fieldId: o.part.order, value: ref(`step.${id}_go.rowId`) }, { fieldId: o.part.what, value: ref(data('need')) }] }),
            branch(`${id}_lack_no`, 'Нет', null)),
          count(`${id}_due`, 'Сделать до', 'date', { expr: `если(пусто({${row('until')}}); сегодня(); плюсдней({${row('until')}}; 0))` }),
          { ...task(`${id}_fix`, his, o.work, workdays(1), [
            field(`${id}_said`, 'Чем закончилось', 'list', { ...must, options: [choice('done', 'Готово', 'green'), choice('more', 'Нужна ещё работа, спросите клиента', 'gold')] }),
            field(`${id}_did`, 'Что сделано', 'long', { ...onlyFor(`${id}_said`, 'done'), hint: 'Останется в истории' }), field(`${id}_extra`, 'Что ещё нужно сделать', 'long', onlyFor(`${id}_said`, 'more')),
            field(`${id}_need`, 'Какие запчасти заказать', 'text', { showWhen: all(when(`${id}_said`, 'eq', 'more')), hint: 'Пусто, если всё есть' }), field(`${id}_after`, 'Фото', 'file'),
          ], { late: 'lead' }), due: { ref: data('due') } } as TaskStep,
          condition(`${id}_more`, 'Нужна ещё работа?', branch(`${id}_more_yes`, 'Да', more, set('plus', { [x('todo')]: { expr: `если(пусто({${row('todo')}}); {${data('extra')}}; текст({${row('todo')}}; ". "; {${data('extra')}}))` } }), back(`${id}_again`, `${id}_gate`)), branch(`${id}_more_no`, 'Нет', null)),
          set('done', { [x('status')]: val('ready'), [x('did')]: ref(data('did')), [x('ready')]: ref('today'), [x('master')]: ref(`step.${id}_fix.@by`) }),
          ...toPay(id, row('left')), tell(`${id}_say`, o.client, o.ready, task(`${id}_call`, o.desk, o.call, workHours(2))),
          count(`${id}_note`, 'Подсказка', 'text', { expr: '""' }),
          { ...owes(id, row('left')), id: `${id}_due_now` }, task(`${id}_hand`, o.desk, o.hand, workdays(5), [...settleForm(id, row('left'), { always: true, hint: 'Вместе с запчастями. Больше, чем согласовали, взять нельзя' }), ...o.out.form]),
          condition(`${id}_money`, 'Больше, чем согласовали?',
            branch(`${id}_over`, 'Да', all(when(data('paid'), 'in', ['now', 'later']), when(`row.${o.sum}`, 'filled'), when(data('total'), 'gt', { ref: row('left') })),
              { ...count(`${id}_note`, 'Подсказка', 'text', { expr: '"Сумма больше, чем согласовали с клиентом. Проверьте её."' }), id: `${id}_warn` }, back(`${id}_check`, `${id}_due_now`)),
            branch(`${id}_fits`, 'Нет', null)),
          ...settle(id, { base: o.base, target: 'source', order: `step.${id}_go.rowId`, sum: o.sum, worth: `row.${o.sum}`, link: x('pay'), what, client: o.client }),
          // Процент считается от цены, о которой договорились, а не от того, сколько взяли сегодня.
          count(`${id}_share`, 'Работа без запчастей', 'money', { expr: `макс({row.${o.sum}} - {${row('parts')}}; 0)` }), set('got', { [x('work')]: ref(data('share')) }),
          set('out', { [x('status')]: val('out'), ...o.out.set }), ...o.out.steps, end(`${id}_given`, 'Отдали клиенту', 'ok')),
    ],
  },
  // Сюда приходят только с отказом: вещь нужно вернуть, а за взятые деньги решить.
  selfRow(`${id}_refused_row`, o.base), task(`${id}_back`, o.desk, o.refund, workdays(1), [field(`${id}_fee`, 'Взяли за осмотр', 'money', { hint: 'Пусто, если осмотр бесплатный' }), ...o.no.form]),
  condition(`${id}_fee_any`, 'Осмотр платный?', branch(`${id}_fee_yes`, 'Да', all(when(data('fee'), 'gt', 0)), cash(`${id}_fee_in`, { what, client: o.client, sum: data('fee') })), branch(`${id}_fee_no`, 'Нет', null)),
  ...(o.no.set ? [set('gone', o.no.set)] : []), ...o.no.steps, ...dropPay(`${id}d`, { order: `step.${id}_refused_row.rowId`, link: x('pay'), who: o.desk, ask: o.off.ask, comment: o.off.back }), end(`${id}_end`, 'Клиент отказался')];
}

// ——— Запчасть под заказ ———

export const partFields = (key: string, order: { base: string; name: string }): FieldDef[] => [
  field(`${key}_name`, 'Что заказать', 'text', must), field(`${key}_order`, order.name, 'link', { linkBaseId: order.base }),
  field(`${key}_status`, 'Статус', 'list', { initial: { value: 'need' }, options: [choice('need', 'Нужно заказать', 'red'), choice('way', 'Заказали', 'gold'), choice('here', 'Приехала', 'green'), choice('off', 'Не нашли или не нужна', 'slate')] }),
  field(`${key}_until`, 'Когда приедет', 'date'), field(`${key}_cost`, 'Закупка', 'money', { hint: 'Сколько заплатили поставщику' }), field(`${key}_from`, 'У кого заказали', 'text'),
];
export interface Part {
  base: string;
  key: string;
  /** Заказ: база, приставка полей, подпись в форме. */
  order: { base: string; key: string; label: string; client: string; until: 'date' | 'datetime' };
  desk: Executor;
  title: string;
  /** Задачи: заказать и принять. */
  buy: string;
  take: string;
  /** Клиенту, если из-за запчасти срок сдвинулся, и задача позвонить. */
  text: string;
  call: string;
  /** Мастеру. */
  news: string;
  lost: string;
  /** За что расход в финансах. */
  comment: string;
}
/** Запчасть заказали, она не потерялась в дороге, клиент знает новый срок, а мастер, что можно продолжать. Расход пишется, когда её приняли. */
export function partFlow(id: string, o: Part): ProcessDef {
  const y = (name: string) => `${o.key}_${name}`;
  const z = (name: string) => `data.${id}_for.${o.order.key}_${name}`;
  const data = (name: string) => `data.${id}_${name}`;
  const card = (name: string, set: Values) => record(`${id}_${name}`, 'update', o.base, `step:${id}_card`, set);
  const order = (name: string, set: Values) => record(`${id}_${name}`, 'update', o.order.base, targetOf(`data.${id}_for`), set);
  const his: Executor = someone(z('master'), 'master');
  const moved = (n: 1 | 2): Step => condition(`${id}_moved${n}`, 'Срок для клиента сдвинулся?',
    branch(`${id}_moved${n}_yes`, 'Да', all(when(data('new'), 'filled')), order(`shift${n}`, { [`${o.order.key}_until`]: ref(data('new')) }), tell(`${id}_say${n}`, o.order.client, o.text, task(`${id}_call${n}`, o.desk, o.call, workHours(2)))),
    branch(`${id}_moved${n}_no`, 'Нет', null));
  const late = field(`${id}_new`, 'Новый срок для клиента', o.order.until, { hint: 'Пусто: срок прежний. Клиенту напишут сами' });
  const lost = (n: 1 | 2): Step[] => [card(`off${n}`, { [y('status')]: val('off') }), notify(`${id}_lost${n}`, his, o.lost)];
  return def({
    title: o.title,
    form: [field(`${id}_for`, o.order.label, 'link', { ...must, linkBaseId: o.order.base, where: all(when(`${o.order.key}_status`, 'in', ['work', 'part'])) }), field(`${id}_what`, 'Что нужно', 'text', must)],
    steps: [
      record(`${id}_card`, 'create', o.base, 'source', { [y('name')]: ref(data('what')), [y('order')]: ref(data('for')), [y('status')]: val('need') }), order('hold', { [`${o.order.key}_status`]: val('part') }),
      task(`${id}_buy`, o.desk, o.buy, workHours(2), [
        field(`${id}_said`, 'Чем закончилось', 'list', { ...must, options: [choice('way', 'Заказали', 'green'), choice('here', 'Есть на месте', 'blue'), choice('off', 'Не нашли или не нужна', 'red')] }),
        field(`${id}_until`, 'Когда приедет', 'date', onlyFor(`${id}_said`, 'way')), field(`${id}_cost`, 'Закупка', 'money', { showWhen: all(when(`${id}_said`, 'eq', 'way')), hint: 'Сколько заплатите поставщику' }), field(`${id}_from`, 'У кого', 'text', { showWhen: all(when(`${id}_said`, 'eq', 'way')) }),
        { ...late, showWhen: all(when(`${id}_said`, 'eq', 'way')) },
      ], { late: 'lead' }),
      condition(`${id}_got`, 'Заказали?',
        branch(`${id}_way`, 'Да', all(when(data('said'), 'eq', 'way')),
          card('ordered', { [y('status')]: val('way'), [y('until')]: ref(data('until')), [y('cost')]: ref(data('cost')), [y('from')]: ref(data('from')) }), moved(1), untilDay(`${id}_wait`, data('until')),
          task(`${id}_take`, o.desk, o.take, workdays(1), [
            field(`${id}_came`, 'Приехала?', 'list', { ...must, options: [choice('yes', 'Приехала', 'green'), choice('late', 'Ещё нет, назвали новый день', 'gold'), choice('no', 'Не привезут', 'red')] }), field(`${id}_day`, 'Когда приедет', 'date', onlyFor(`${id}_came`, 'late')),
            { ...late, showWhen: all(when(`${id}_came`, 'eq', 'late')) },
          ], { late: 'lead' }),
          condition(`${id}_there`, 'Приехала?',
            branch(`${id}_late`, 'Ещё нет', all(when(data('came'), 'eq', 'late')),
              card('again', { [y('until')]: ref(data('day')) }), moved(2), { ...count(`${id}_until`, 'Когда приедет', 'date', { expr: `{${data('day')}}` }), id: `${id}_next` } as Step, back(`${id}_more`, `${id}_wait`)),
            branch(`${id}_none`, 'Не привезут', all(when(data('came'), 'eq', 'no')), ...lost(1)),
            branch(`${id}_yes`, 'Приехала', null,
              card('here', { [y('status')]: val('here') }),
              condition(`${id}_paid`, 'Закупка платная?', branch(`${id}_paid_yes`, 'Да', all(when(data('cost'), 'gt', 0)), money(`${id}_money`, 'expense', 'categories.purchases', ACCOUNT, ref(data('cost')), o.comment)), branch(`${id}_paid_no`, 'Нет', null))))),
        branch(`${id}_have`, 'Есть на месте', all(when(data('said'), 'eq', 'here')), card('own', { [y('status')]: val('here') })),
        branch(`${id}_miss`, 'Не нашли', null, ...lost(2))),
      howMany(`${id}_open`, 'Чего ещё ждём', o.base, all(when(y('order'), 'eq', { ref: data('for') }), when(y('status'), 'in', ['need', 'way']))),
      condition(`${id}_all`, 'Ждать больше нечего?',
        branch(`${id}_all_yes`, 'Да', all(when(data('open'), 'eq', 0), when(z('status'), 'eq', 'part')), order('go', { [`${o.order.key}_status`]: val('work') }), notify(`${id}_tell`, his, o.news)), branch(`${id}_all_no`, 'Нет', null)),
    ],
  });
}
