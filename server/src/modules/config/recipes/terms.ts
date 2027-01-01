// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Условия и деньги по ним: клиент отвечает сам по ссылке или говорит ответ сотруднику, а сумма раскладывается на предоплату и платежи по месяцам.
import type { Filter, ListOption } from '@crm/shared/fields';
import type { Executor, FormField, Operand, Ref, Step, TaskStep } from '@crm/shared/process';
import { all, any, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { PAYMENTS } from '../templates/common.ts';
import { bill, count, REFUSED, untilDay } from './orders.ts';
import { tell, unless } from './steps.ts';

type Values = Record<string, Operand | typeof CLEAR>;

/**
 * Сообщение клиенту перед задачей сотруднику. Ушло ли оно, сказано в самой задаче: {{data.<id>_how}}. Так у сотрудника одна задача, а не две,
 * и в первый день, без почты и мессенджеров, он видит, что писать придётся самому.
 */
export function say(id: string, client: Ref, text: string, files: Ref[] = [], alone: Step[] = []): Step {
  const how = (key: string, by: { expr: string }): Step => ({ ...count(`${id}_how`, 'Как сообщили клиенту', 'text', by), id: `${id}_how_${key}` });
  return {
    ...tell(`${id}_say`, client, text), files,
    branches: [branch(`${id}_sent`, 'Отправлено', null, how('yes', { expr: '"Сообщение клиенту ушло."' })), branch(`${id}_no_way`, 'Не вышло', null, how('no', { expr: '"Написать клиенту некуда, свяжитесь с ним сами."' }), ...alone)],
  } as Step;
}
export interface Reply {
  /** Кто говорит с клиентом. */
  who: Executor;
  /** Строка клиента: туда уйдёт сообщение. */
  client: Ref;
  text: string;
  files?: Ref[];
  /** Что клиент прочитает на странице, где отвечает. Кроме этой строки и вопроса там ничего нет. */
  page: string;
  /** Задача сотруднику: узнать ответ и записать его. Ушло ли сообщение, говорит {{data.<id>_how}}: поставьте его в конец. */
  ask: string;
  /** Клиент ответил сам: что узнает сотрудник. */
  news: string;
  /** Сообщение не ушло: сказать об этом ещё и уведомлением. Нужно, когда задачу ставит не тот, кто говорит с клиентом. */
  alone?: string;
  options: (ListOption & { form?: FormField[] })[];
}
/**
 * Клиент нажимает ответ по личной ссылке, или его слова записывает сотрудник: кто первый, тот и ответил, вторая задача закроется сама.
 * Поэтому согласие есть и в первый день, когда ни почты, ни мессенджеров ещё нет: ссылку из заявки отправляют любым способом. Ответ лежит в data.<id>_said.
 */
export function reply(id: string, o: Reply): Step[] {
  const said = `${id}_said`;
  const form = (staff: boolean): FormField[] => {
    // «Не отвечают» говорит о клиенте сотрудник, самому клиенту такой причины не показывают.
    const shown = ({ options, ...f }: FormField): FormField => ({ ...f, ...(options ? { options: staff ? options : options.filter((x) => x.id !== 'quiet') } : {}) });
    return [
      field(said, 'Ответ', 'list', { ...must, options: o.options.map(({ id: key, label, color }) => choice(key, label, color)) }),
      ...o.options.flatMap((x) => (x.form ?? []).map(({ required, ...f }) => ({ ...shown(f), showWhen: all(when(said, 'eq', x.id)), ...(required ? { requiredWhen: all(when(said, 'eq', x.id)) } : {}) }))),
      ...(staff ? [field(`${id}_proof`, 'Снимок переписки или подпись', 'file', { hint: 'Пригодится, если потом возникнет спор' })] : []),
    ];
  };
  return [
    say(id, o.client, o.text, o.files, o.alone ? [notify(`${id}_alone`, o.who, o.alone)] : []),
    {
      id: `${id}_both`, kind: 'parallel', join: 'first', branches: [
        branch(`${id}_staff`, 'Ответ записал сотрудник', null, task(`${id}_ask`, o.who, o.ask, workdays(2), form(true), { late: 'lead' })),
        branch(`${id}_self`, 'Клиент ответил по ссылке', null, { ...task(`${id}_link`, { kind: 'external', label: 'Клиент' }, o.page, workdays(5), form(false)), due: null } as TaskStep, notify(`${id}_news`, o.who, o.news)),
      ],
    },
  ];
}

export interface Terms extends Omit<Reply, 'options'> {
  /** Шаг, где условия пишут заново. Пожелание клиента лежит в data.<id>_wish. */
  redo: string;
  /** Подпись согласия. */
  agree?: string;
  yes: Step[];
  /** Причина лежит в data.<id>_why. Дальше заявка закрывается отказом. */
  no: Step[];
  /** Дело отменили, пока клиент думал: вопрос снимается, и поздний ответ его уже не оживит. Пишется как у unless. */
  gone?: { asked: string; when: Filter };
}
/** Условия уходят клиенту, и к разговору возвращаются, пока он не ответит: согласен, думает, просит изменить или не подходит. */
export function terms(id: string, { redo, agree = 'Согласен', yes, no, gone, ...o }: Terms): Step[] {
  const answered = (x: string) => all(when(`data.${id}_said`, 'eq', x));
  const [told, asked] = reply(id, {
      ...o, options: [
        { ...choice('yes', agree, 'green') }, { ...choice('think', 'Нужно подумать', 'gold'), form: [field(`${id}_day`, 'Когда вернуться к разговору', 'date', must)] },
        { ...choice('change', 'Нужно изменить', 'blue'), form: [field(`${id}_wish`, 'Что изменить', 'long', must)] }, { ...choice('no', 'Не подходит', 'red'), form: [field(`${id}_why`, 'Почему', 'list', { ...must, options: REFUSED })] },
      ],
    });
  return [
    told, gone ? unless(`${id}_live`, gone.asked, gone.when, [asked], { then: [end(`${id}_gone`, gone.asked, 'ok')] }) : asked,
    condition(`${id}_what`, 'Что ответил клиент?',
      branch(`${id}_think`, 'Нужно подумать', answered('think'), untilDay(`${id}_wait`, `data.${id}_day`), back(`${id}_again`, gone ? `${id}_live` : `${id}_both`)),
      branch(`${id}_change`, 'Нужно изменить', answered('change'), back(`${id}_redo`, redo)),
      branch(`${id}_no`, 'Не подходит', answered('no'), ...no, end(`${id}_end`, 'Клиент отказался')),
      branch(`${id}_yes`, agree, null, ...yes)),
  ];
}

// ——— Предоплата и платежи по месяцам ———

/** Сколько стоит и как платят. Дальше right и split с тем же id. */
export const price = (id: string, sum: string, more: Partial<FormField> = {}): FormField[] => [
  field(`${id}_sum`, sum, 'money', { ...must, ...more }), field(`${id}_first`, 'Предоплата', 'money', { hint: 'Пусто, если её нет' }),
  field(`${id}_count`, 'На сколько платежей разбить остаток', 'number', { default: val(1), hint: 'По одному в месяц, до 24' }), field(`${id}_day`, 'Когда первый из них', 'date', { ...must, default: { expr: 'плюсдней(сегодня(); 30)' } }),
];
/** Числа не сходятся: задача возвращается с подсказкой. Подсказка лежит в data.<id>_note, поставьте её в текст задачи. */
export const right = (id: string, to: string): Step => condition(`${id}_right`, 'Суммы сходятся?',
  branch(`${id}_right_no`, 'Нет', any(when(`data.${id}_sum`, 'lte', 0), when(`data.${id}_first`, 'gt', { ref: `data.${id}_sum` }), when(`data.${id}_first`, 'lt', 0), when(`data.${id}_count`, 'gt', 24), when(`data.${id}_count`, 'lt', 1)),
    count(`${id}_note`, 'Подсказка', 'text', { expr: '"Проверьте числа: предоплата не больше всей суммы, платежей от 1 до 24."' }), back(`${id}_fix`, to)),
  branch(`${id}_right_yes`, 'Да', null));
export interface Split {
  /** За что платят: ссылка на название. */
  what: Ref;
  client: Ref;
  /** Свои поля строки «Оплаты»: проект, дело. */
  more?: Values;
}
/** Предоплату ждём через три дня, остаток по одному платежу в месяц. Каждый платёж это доля того, что осталось, поэтому вместе они дают ровно всю сумму. */
export function split(id: string, o: Split): Step[] {
  const x = { no: `data.${id}_no`, rest: `data.${id}_rest`, times: `data.${id}_times`, part: `data.${id}_part` };
  return [
    count(`${id}_rest`, 'Осталось заплатить', 'money', { expr: `{data.${id}_sum} - {data.${id}_first}` }), count(`${id}_times`, 'Всего платежей', 'number', { expr: `макс({data.${id}_count}; 1)` }),
    condition(`${id}_ahead`, 'Есть предоплата?', branch(`${id}_ahead_yes`, 'Да', all(when(`data.${id}_first`, 'gt', 0)), bill(`${id}_bill`, { what: { expr: `текст({${o.what}}; ": предоплата")` }, client: o.client, sum: `data.${id}_first`, more: o.more })), branch(`${id}_ahead_no`, 'Нет', null)),
    condition(`${id}_after`, 'Есть остаток?',
      branch(`${id}_after_yes`, 'Да', all(when(x.rest, 'gt', 0)),
        count(`${id}_no`, 'Платёж по счёту', 'number', { expr: `{${x.no}} + 1` }),
        count(`${id}_part`, 'Сумма платежа', 'money', { expr: `если({${x.no}} >= {${x.times}}; {${x.rest}}; округлить({${x.rest}} / ({${x.times}} - {${x.no}} + 1); 2))` }),
        count(`${id}_until`, 'Срок платежа', 'date', { expr: `плюсмесяцев({data.${id}_day}; {${x.no}} - 1)` }),
        record(`${id}_next`, 'create', PAYMENTS, 'source', {
          pm_what: { expr: `если({${x.times}} > 1; текст({${o.what}}; ": "; {${x.no}}; " из "; {${x.times}}); если({data.${id}_first} > 0; текст({${o.what}}; ": остаток"); {${o.what}}))` },
          pm_client: ref(o.client), pm_sum: ref(x.part), pm_until: ref(`data.${id}_until`), pm_status: val('wait'), ...o.more,
        }),
        { ...count(`${id}_rest`, 'Осталось заплатить', 'money', { expr: `{${x.rest}} - {${x.part}}` }), id: `${id}_carry` },
        condition(`${id}_more`, 'Есть ещё платежи?', branch(`${id}_more_yes`, 'Да', all(when(x.no, 'lt', { ref: x.times })), back(`${id}_loop`, `${id}_no_step`)), branch(`${id}_more_no`, 'Нет', null))),
      branch(`${id}_after_no`, 'Нет', null)),
  ];
}

/**
 * Как платить, одной фразой: её ставят в сообщение и на страницу, где клиент соглашается, {{data.<id>_pay}}. Шаг стоит после right. Фраза кончается сокращённым месяцем, поэтому точку после неё не ставят, а продолжают запятой.
 * Клиент должен знать о предоплате и частях до согласия, а не из напоминания о долге.
 */
export function howToPay(id: string): Step {
  const [sum, first, times, day] = ['sum', 'first', 'count', 'day'].map((x) => `{data.${id}_${x}}`);
  // Под именем expr слова формулы попадают в словарь переводов.
  const parts = { expr: `текст("частями раз в месяц, всего частей: "; ${times}; ", первая до "; когда(${day}))` };
  return count(`${id}_pay`, 'Как платить', 'text', {
    expr: `если(${first} > 0; текст("Предоплата "; деньги(${first}); " в течение трёх дней"; если(${sum} > ${first}; текст(", остаток "; деньги(${sum} - ${first}); " "; если(${times} > 1; ${parts.expr}; текст("до "; когда(${day})))); "")); если(${times} > 1; текст("Оплата "; ${parts.expr}); текст("Оплатить нужно до "; когда(${day}))))`,
  });
}
/** Клиент согласился: сколько и до какого дня внести первым. Писать некуда? Попросит сотрудник. Шаги стоят после split. says: тексты целиком, с {{data.<id>_start}} и {{data.<id>_by}}. */
export function firstPay(id: string, o: { client: Ref; who: Executor; says: { client: string; who: string } }): Step[] {
  const [sum, first, times, day] = ['sum', 'first', 'count', 'day'].map((x) => `{data.${id}_${x}}`);
  return [
    count(`${id}_start`, 'Первый платёж', 'money', { expr: `если(${first} > 0; ${first}; если(${times} > 1; округлить(${sum} / ${times}; 2); ${sum}))` }),
    count(`${id}_by`, 'Первый платёж до', 'date', { expr: `если(${first} > 0; плюсдней(сегодня(); 3); ${day})` }),
    tell(`${id}_thanks`, o.client, o.says.client, task(`${id}_ring`, o.who, o.says.who, workdays(1))),
  ];
}

// ——— Каждый месяц ———

/**
 * Следующая дата через месяц или несколько. 31 число после февраля остаётся 31-м: день отсчитывают от первой даты (from), а не от прошлой.
 * Дату поменяли руками: дальше считают от новой. Прежняя дата лежит в data.<id>_at, новая в data.<id>_next, первая в data.<id>_from.
 * past: пропущенные месяцы не повторять, сразу взять ближайшую будущую дату.
 */
export function nextMonth(id: string, o: { date: Ref; from: Ref; months?: Ref; past?: boolean }): Step[] {
  const [now, first] = [`data.${id}_now`, `data.${id}_from`];
  return [
    count(`${id}_at`, 'За какую дату', 'date', { expr: `{${o.date}}` }), count(`${id}_now`, 'Считаем от', 'date', { expr: `{${o.date}}` }),
    count(`${id}_from`, 'Первая дата', 'date', { expr: `если(пусто({${o.from}}); {${o.date}}; если(плюсмесяцев({${o.from}}; округлить(дней({${o.from}}; {${o.date}}) / 30.4368; 0)) = {${o.date}}; {${o.from}}; {${o.date}}))` }),
    // Сколько месяцев прошло от первой даты. Число округляется, поэтому разная длина месяцев не мешает.
    count(`${id}_next`, 'Следующая дата', 'date', o.months ? { expr: `плюсмесяцев({${first}}; округлить(дней({${first}}; {${now}}) / 30.4368; 0) + макс({${o.months}}; 1))` } : { expr: `плюсмесяцев({${first}}; округлить(дней({${first}}; {${now}}) / 30.4368; 0) + 1)` }),
    ...(o.past ? [condition(`${id}_old`, 'Эта дата тоже прошла?', branch(`${id}_old_yes`, 'Да', all(when(`data.${id}_next`, 'lte', { ref: 'today' })), { ...count(`${id}_now`, 'Считаем от', 'date', { expr: `{data.${id}_next}` }), id: `${id}_skip` }, back(`${id}_more_months`, `${id}_next_step`)), branch(`${id}_old_no`, 'Нет', null))] : []),
  ];
}
