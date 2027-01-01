// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { Condition, Filter } from '@crm/shared/fields';
import type { Executor, FormField, Operand, Ref, Step } from '@crm/shared/process';
import { all, any, approval, back, branch, choice, CLEAR, condition, end, field, money as operation, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { categories, clientBase, CLIENTS, clients, def, kinds, paymentBase, PAYMENTS, payments, roles } from '../templates/common.ts';
import { ACCOUNT, CORE, role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { fromLimit, LIMIT, tell, unless } from './steps.ts';

const fields = { clients: clients(), payments: payments() };
const status = (id: string, value: string, more = {}) => record(id, 'update', PAYMENTS, 'source', { pm_status: val(value), ...more });

export interface MoneyOptions {
  /** Роль, которая напоминает клиентам об оплате. Каждый ведёт только своих? Тогда тот, чья это оплата: mineOr('manager'). Чужого должника остальные не увидят. */
  asks?: string | Executor;
  /** Роль, которая согласует расходы и узнаёт об отказе платить. */
  boss?: string;
  /** Роль, которая проводит оплаты. */
  pays?: string;
  /** Статья дохода для процесса «Оплата пришла». */
  category?: string;
  /** Что ещё сделать, когда платить отказались: освободить место на курсе. */
  refused?: Step[];
  /** Свои поля оплаты, которые переходят на вторую строку, если заплатили часть: за какой курс, за какое занятие. */
  carry?: string[];
  /** Суммы в строке оплаты, которые делятся вместе с ней: доля собственника. */
  parts?: string[];
}
/** Ответственный за строку, с которой началась заявка, а если его нет, любой человек роли. */
export const mineOr = (key: string): Executor => ({ kind: 'ref', ref: 'row.@owner', otherwise: { kind: 'role', roleId: `roles.${key}`, team: 'any' } });
/** Как заплатили: одни и те же варианты в конце визита и при продаже абонемента. */
export const HOW_PAID = [choice('now', 'Оплатил сейчас', 'green'), choice('part', 'Заплатил часть', 'blue'), choice('later', 'Оплатит позже', 'gold')];
/** Поля к ответу «часть» и «позже». Сам ответ лежит в <id>_paid, вся сумма в <id>_sum. more: то же правило видимости, что у суммы. */
export const restForm = (id: string, more: Partial<FormField> = {}): FormField[] => {
  const only = (...x: string[]): Partial<FormField> => ({ showWhen: all(when(`${id}_paid`, 'in', x)), requiredWhen: all(when(`${id}_paid`, 'in', x)) });
  return [field(`${id}_part`, 'Сколько взяли сейчас', 'money', { ...more, ...only('part') }), field(`${id}_until`, 'Оплатить до', 'date', { ...more, ...only('part', 'later') })];
};
/** Строки в «Оплатах» по этому ответу: оплачено, ждём или и то и другое. Сумма ноль: оплаты нет, и строки тоже. */
export function taken(id: string, o: { what: Operand; client: Ref; more?: Record<string, Operand>; owner?: Executor }): Step {
  const [paid, sum, part] = [`data.${id}_paid`, `data.${id}_sum`, `data.${id}_part`];
  const row = (key: string, amount: Operand, done: boolean): Step => ({ ...record(`${id}_${key}`, 'create', PAYMENTS, 'source', { pm_what: o.what, pm_client: ref(o.client), pm_sum: amount, ...(done ? { pm_status: val('paid'), pm_paid: ref('today') } : { pm_until: ref(`data.${id}_until`), pm_status: val('wait') }), ...o.more }), ...(o.owner ? { owner: o.owner } : {}) });
  const some = (...items: Filter['items']): Filter => ({ match: 'all', items: [when(sum, 'gt', 0), ...items] });
  return condition(`${id}_money`, 'Как с оплатой?',
    branch(`${id}_now`, 'Оплатил сейчас', some({ match: 'any', items: [when(paid, 'eq', 'now'), all(when(paid, 'eq', 'part'), when(part, 'gte', { ref: sum }))] }), row('income', ref(sum), true)),
    branch(`${id}_some`, 'Заплатил часть', some(when(paid, 'eq', 'part'), when(part, 'gt', 0)), row('first', ref(part), true), row('rest', { expr: `{${sum}} - {${part}}` }, false)),
    branch(`${id}_later`, 'Оплатит позже', some(when(paid, 'in', ['later', 'part'])), row('debt', ref(sum), false)),
    branch(`${id}_free`, 'Остальное', null));
}
/**
 * По счёту заплатили часть. Оплаченное становится своей строкой с теми же связями, и доход по ней запишется сам, а счёт ждёт остаток.
 * ids: id двух шагов. at: где лежит счёт: row, step.<шаг> или data.<поле>. rest: что ещё записать в счёт, например новый срок.
 */
export function partPaid(ids: [got: string, left: string], o: { at: 'row' | `step.${string}` | `data.${string}`; part: Ref; rest?: Record<string, Operand>; owner?: Executor } & Pick<MoneyOptions, 'carry' | 'parts'>): Step[] {
  const of = (k: string): Ref => `${o.at}.${k}`;
  const share = (k: string) => ({ expr: `округлить({${of(k)}} * {${o.part}} / {${of('pm_sum')}}; 2)` });
  const each = (list: string[] = [], f: (k: string) => Operand): Record<string, Operand> => Object.fromEntries(list.map((k) => [k, f(k)]));
  return [
    { ...record(ids[0], 'create', PAYMENTS, 'source', { pm_what: ref(of('pm_what')), pm_client: ref(of('pm_client')), pm_sum: ref(o.part), pm_status: val('paid'), pm_paid: ref('today'), ...each(o.carry, (k) => ref(of(k))), ...each(o.parts, share) }), ...(o.owner ? { owner: o.owner } : {}) } as Step,
    record(ids[1], 'update', PAYMENTS, o.at === 'row' ? 'source' : `ref:${o.at}${o.at.startsWith('step.') ? '.rowId' : ''}`, { pm_sum: { expr: `{${of('pm_sum')}} - {${o.part}}` }, ...each(o.parts, (k) => ({ expr: `{${of(k)}} - ${share(k).expr}` })), ...o.rest }),
  ];
}

export interface CallOff {
  /** По какому условию оплата относится к этому делу: when('tr_of', 'has', { ref: 'step.tx_mark.rowId' }). */
  bills: Condition;
  /** База отменённого дела и её поле «Вернули клиенту», вид «Деньги». По нему видно, сколько ещё можно вернуть, и те же деньги второй раз не попросят. */
  base: string;
  gave: string;
  /** Кто решает, сколько вернуть, и кто отдаёт деньги. */
  who: Executor;
  pays: Executor;
  /** Тексты с названием дела целиком: задача решить, с {{data.<id>_left}} и {{data.<id>_note}}, задача вернуть, с {{data.<id>_sum}}, и запись в финансах. */
  says: { ask: string; give: string; paid: string };
}
/**
 * Дело отменили: неоплаченные счета закрываются, и просить деньги больше никто не будет, а о полученных деньгах решает человек.
 * Заявку запускает сама строка дела. Нужны статьи categories('refunds').
 */
export function callOff(id: string, o: CallOff): Step[] {
  const [sum, left] = [`data.${id}_sum`, `data.${id}_left`];
  const his = (...s: string[]): Filter => all(o.bills, when('pm_status', 'in', s));
  return [
    { ...record(`${id}_bills`, 'update', PAYMENTS, 'filter', { pm_status: val('cancel') }), filter: his('wait', 'late') } as Step,
    { id: `${id}_got_step`, kind: 'total', baseId: PAYMENTS, filter: his('paid'), op: 'sum', of: 'pm_sum', field: field(`${id}_got`, 'Клиент заплатил', 'money') },
    count(`${id}_left`, 'Ещё не вернули', 'money', { expr: `{data.${id}_got} - {row.${o.gave}}` }),
    condition(`${id}_paid`, 'У нас остались деньги клиента?',
      branch(`${id}_paid_yes`, 'Да', all(when(left, 'gt', 0)),
        task(`${id}_back`, o.who, o.says.ask, workdays(2), [field(`${id}_sum`, 'Возвращаем', 'money', { ...must, hint: 'Ноль, если по договору ничего' }), field(`${id}_why`, 'Почему столько', 'text')], { late: 'lead' }),
        condition(`${id}_right`, 'Не больше, чем осталось?', branch(`${id}_right_no`, 'Нет', any(when(sum, 'gt', { ref: left }), when(sum, 'lt', 0)), count(`${id}_note`, 'Подсказка', 'text', { expr: '"Вернуть можно не больше этой суммы, проверьте число."' }), back(`${id}_fix`, `${id}_back`)), branch(`${id}_right_yes`, 'Да', null)),
        condition(`${id}_some`, 'Есть что вернуть?',
          branch(`${id}_some_yes`, 'Да', all(when(sum, 'gt', 0)),
            task(`${id}_do`, o.pays, o.says.give, workdays(2), [field(`${id}_doc`, 'Подтверждение оплаты', 'file')], { late: 'lead' }),
            operation(`${id}_money`, 'expense', 'categories.refunds', ACCOUNT, ref(sum), o.says.paid),
            { id: `${id}_gave`, kind: 'record', op: 'update', baseId: o.base, target: 'source', filter: all(), set: [{ fieldId: o.gave, op: 'add', value: ref(sum) }] }),
          branch(`${id}_some_no`, 'Нет', null))),
      branch(`${id}_paid_no`, 'Нет', null)),
  ];
}
const count = (id: string, name: string, type: 'number' | 'money' | 'date' | 'text', by: { expr: string }): Step => ({ id: `${id}_step`, kind: 'calc', field: field(id, name, type), ...by });

export const moneyRecipes = ({ asks = 'manager', boss = 'owner', pays = 'accountant', category = 'categories.service', refused = [], carry = [], parts = [] }: MoneyOptions = {}): Record<string, Recipe> => {
  const who = typeof asks === 'string' ? role(asks) : asks;
  return {
  payment_ok: {
    name: 'Согласование платежа', about: 'Крупный платёж не уйдёт без согласия: управляющий видит, кому и за что, бухгалтер платит и прикладывает подтверждение. С какой суммы спрашивать, решаете вы.', icon: 'receipt', kind: 'payments', words: 'оплатить счёт поставщику расход деньги разрешение заявка на оплату',
    asks: { limit: LIMIT('po_big') },
    def: def({
      title: 'Платёж: {{data.po_what}}, {{data.po_sum}}',
      form: [field('po_what', 'За что платим', 'text', must), field('po_sum', 'Сумма', 'money', must), field('po_who', 'Кому', 'text'), field('po_until', 'Оплатить до', 'date'), field('po_bill', 'Счёт⟨документ⟩', 'file')],
      steps: [
        fromLimit('po_big', 'data.po_sum', approval('po_ok', role(boss), 'согласует платёж на {{data.po_sum}}', workdays(1))),
        task('po_pay', role(pays), 'оплачивает и прикладывает подтверждение', workdays(1), [field('po_doc', 'Подтверждение оплаты', 'file')], { late: 'lead' }),
        operation('po_money', 'expense', 'categories.prochie_rashody', ACCOUNT, ref('data.po_sum'), '{{data.po_what}}'),
        notify('po_tell', starter, 'Оплачено: {{data.po_what}}'),
      ],
    }),
  },
  payment_bill: {
    name: 'Выставить счёт', about: 'Счёт доведён до оплаты, а не просто отправлен: клиент получает его сразу, а срок виден в «Оплатах».', icon: 'send', kind: 'payments', words: 'счёт клиенту на оплату инвойс запросить предоплату аванс выставление',
    def: def({
      title: 'Счёт: {{data.pb_client}}, {{data.pb_sum}}', form: [field('pb_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('pb_what', 'За что', 'text', must), field('pb_sum', 'Сумма', 'money', must), field('pb_until', 'Оплатить до', 'date', must), field('pb_file', 'Счёт⟨документ⟩', 'file')],
      steps: [
        record('pb_card', 'create', PAYMENTS, 'source', { pm_what: ref('data.pb_what'), pm_client: ref('data.pb_client'), pm_sum: ref('data.pb_sum'), pm_until: ref('data.pb_until'), pm_file: ref('data.pb_file'), pm_status: val('wait') }),
        { ...tell('pb_say', 'data.pb_client', 'Здравствуйте! Счёт на {{data.pb_sum}}: {{data.pb_what}}. Оплатить можно до {{data.pb_until}}. Вопросы? Просто ответьте на это сообщение.', task('pb_call', typeof asks === 'string' ? role(asks) : starter, 'отправляет счёт: {{data.pb_client}}, {{data.pb_what}}, {{data.pb_sum}} до {{data.pb_until}}', workdays(1))), files: ['data.pb_file'] } as Step,
      ],
    }),
  },
  payment_remind: {
    name: 'Напомнить об оплате', about: 'Заранее, до срока оплаты, клиент получает вежливое напоминание. Писать некуда? Задачу напомнить получает сотрудник. Просить самому не приходится.', icon: 'bell', kind: 'payments', words: 'счёт срок оплаты предупредить клиента вовремя заплатить не забыть',
    asks: { days: { name: 'За сколько дней до срока напомнить', at: 'start.shift.n', max: 60 } },
    def: def({
      start: { kind: 'date', baseId: PAYMENTS, field: 'pm_until', shift: { n: 3, unit: 'day', dir: 'before' }, time: '10:00', filter: all(when('pm_status', 'eq', 'wait'), when('pm_until', 'gte', { ref: 'today' })) }, title: 'Скоро оплата: {{row.pm_what}}, {{row.pm_sum}}',
      steps: [tell('pn_say', 'row.pm_client', 'Здравствуйте! Напоминаем об оплате: {{row.pm_what}}, {{row.pm_sum}}. Оплатить нужно до {{row.pm_until}}. Уже оплатили? Тогда спасибо, и просто ответьте на это сообщение.',
        task('pn_call', who, 'напоминает об оплате до {{row.pm_until}}: {{row.pm_client}}, {{row.pm_what}}, {{row.pm_sum}}', workdays(1), [field('pn_note', 'Что ответил клиент', 'text')]))],
    }),
  },
  payment_parts: {
    name: 'Оплата частями', about: 'Впишите сумму, первый взнос и число платежей: система сама разложит остаток по месяцам. О каждом платеже напомнят в срок.', icon: 'receipt', kind: 'payments', words: 'рассрочка предоплата аванс взнос график платежей остаток долями',
    def: def({
      title: 'Оплата частями: {{data.pp_what}}, {{data.pp_total}}',
      form: [
        field('pp_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('pp_what', 'За что', 'text', must), field('pp_total', 'Вся сумма', 'money', must), field('pp_first', 'Заплатили сразу', 'money', { hint: 'Пусто, если ещё ничего' }),
        field('pp_count', 'На сколько платежей разбить остаток', 'number', { ...must, default: val(1), hint: 'По одному в месяц, до 24' }), field('pp_day', 'Когда первый из них', 'date', must),
      ],
      steps: [
        count('pp_left', 'Осталось заплатить', 'money', { expr: '{data.pp_total} - {data.pp_first}' }),
        condition('pp_right', 'Суммы сходятся?', branch('pp_yes', 'Да', all(when('data.pp_left', 'gt', 0), when('data.pp_count', 'gte', 1), when('data.pp_count', 'lte', 24))), branch('pp_no', 'Нет', null, end('pp_stop', 'Первый взнос должен быть меньше всей суммы, а платежей от 1 до 24. Подайте заявку ещё раз'))),
        condition('pp_some', 'Что-то заплатили сразу?',
          branch('pp_paid', 'Да', all(when('data.pp_first', 'gt', 0)), record('pp_now', 'create', PAYMENTS, 'source', { pm_what: { expr: 'текст({data.pp_what}; ": первый взнос")' }, pm_client: ref('data.pp_client'), pm_sum: ref('data.pp_first'), pm_status: val('paid'), pm_paid: ref('today') })), branch('pp_none', 'Нет', null)),
        // Каждый платёж это доля того, что осталось, поэтому вместе они дают ровно остаток, до последней копейки.
        count('pp_no', 'Платёж по счёту', 'number', { expr: '{data.pp_no} + 1' }),
        count('pp_part', 'Сумма платежа', 'money', { expr: 'если({data.pp_no} >= {data.pp_count}; {data.pp_left}; округлить({data.pp_left} / ({data.pp_count} - {data.pp_no} + 1); 2))' }),
        count('pp_when', 'Срок платежа', 'date', { expr: 'плюсмесяцев({data.pp_day}; {data.pp_no} - 1)' }),
        record('pp_next', 'create', PAYMENTS, 'source', { pm_what: { expr: 'текст({data.pp_what}; ": "; {data.pp_no}; " из "; {data.pp_count})' }, pm_client: ref('data.pp_client'), pm_sum: ref('data.pp_part'), pm_until: ref('data.pp_when'), pm_status: val('wait') }),
        count('pp_rest', 'Останется', 'money', { expr: '{data.pp_left} - {data.pp_part}' }),
        condition('pp_more', 'Есть ещё платежи?', branch('pp_go', 'Да', all(when('data.pp_no', 'lt', { ref: 'data.pp_count' })), { ...count('pp_left', 'Осталось заплатить', 'money', { expr: '{data.pp_rest}' }), id: 'pp_carry' }, back('pp_again', 'pp_no_step')), branch('pp_all', 'Нет', null)),
      ],
    }),
  },
  payment_late: {
    name: 'Оплата просрочена', about: 'Срок прошёл, а денег нет: приходит задача спросить клиента, когда он заплатит, и записать новую дату. Обещали и снова не заплатили? Напоминание повторится.', icon: 'bell', kind: 'payments', words: 'долг должник не заплатил задолженность напомнить дебиторка',
    asks: { days: { name: 'Через сколько дней после срока звонить', at: 'start.shift.n', min: 1, max: 60 } },
    def: def({
      start: { kind: 'date', baseId: PAYMENTS, field: 'pm_until', shift: { n: 1, unit: 'day', dir: 'after' }, time: '10:00', missed: true, filter: all(when('pm_status', 'in', ['wait', 'late'])) },
      title: 'Не оплачено: {{row.pm_what}}, {{row.pm_sum}}',
      steps: [
        status('pl_mark', 'late'),
        // Оплату отметили, срок перенесли или счёт отменили: спрашивать уже не о чем, и открытая задача снимается.
        unless('pl_open', 'Вопрос решился сам', all(when('pm_status', 'ne', 'late')), [
          task('pl_ask', who, 'узнаёт, когда придёт оплата: {{row.pm_client}}, {{row.pm_what}}, {{row.pm_sum}}', workdays(1), [
            field('pl_said', 'Что ответили', 'list', { ...must, options: [choice('paid', 'Уже оплатили', 'green'), choice('part', 'Оплатили часть', 'blue'), choice('promise', 'Назвали новую дату', 'gold'), choice('no', 'Платить не будут', 'red')] }),
            field('pl_part', 'Сколько оплатили', 'money', { showWhen: all(when('pl_said', 'eq', 'part')), requiredWhen: all(when('pl_said', 'eq', 'part')) }),
            field('pl_day', 'Когда обещают заплатить', 'date', { showWhen: all(when('pl_said', 'in', ['promise', 'part'])), requiredWhen: all(when('pl_said', 'in', ['promise', 'part'])) }),
          ], { late: 'lead' }),
          condition('pl_what', 'Что ответили?',
            branch('pl_paid', 'Уже оплатили', { match: 'any', items: [when('data.pl_said', 'eq', 'paid'), all(when('data.pl_said', 'eq', 'part'), when('data.pl_part', 'gte', { ref: 'row.pm_sum' }))] }, status('pl_done', 'paid')),
            // Оплаченное становится своей строкой, а эта ждёт остаток: в финансах видно обе суммы.
            branch('pl_some', 'Оплатили часть', all(when('data.pl_said', 'eq', 'part'), when('data.pl_part', 'gt', 0)),
              ...partPaid(['pl_got', 'pl_left'], { at: 'row', part: 'data.pl_part', carry, parts, rest: { pm_status: val('wait'), pm_promise: ref('data.pl_day'), pm_until: ref('data.pl_day') }, ...(typeof asks === 'string' ? {} : { owner: asks }) })),
            branch('pl_promise', 'Назвали новую дату', all(when('data.pl_said', 'in', ['promise', 'part'])), status('pl_wait', 'wait', { pm_promise: ref('data.pl_day'), pm_until: ref('data.pl_day') })),
            // Счёт, по которому платить не будут, сам не закроется: вместе с ним навсегда встал бы и заказ. Поэтому решает управляющий.
            branch('pl_no', 'Платить не будут', null, ...refused,
              task('pl_boss', role(boss), 'решает, что с долгом: клиент отказался платить. {{row.pm_client}}, {{row.pm_what}}, {{row.pm_sum}}', workdays(2), [
                field('pl_plan', 'Что решили', 'list', { ...must, options: [choice('wait', 'Ждём дальше', 'gold'), choice('off', 'Больше не ждём: счёт отменить', 'red')] }),
                field('pl_next', 'Когда напомнить', 'date', { showWhen: all(when('pl_plan', 'eq', 'wait')), requiredWhen: all(when('pl_plan', 'eq', 'wait')) }),
              ], { late: 'lead' }),
              condition('pl_then', 'Ждём дальше?', branch('pl_hope', 'Да', all(when('data.pl_plan', 'eq', 'wait')), status('pl_again', 'wait', { pm_until: ref('data.pl_next') })), branch('pl_drop', 'Нет', null, status('pl_off', 'cancel'), end('pl_end', 'Не заплатили'))))),
        ], { then: [end('pl_came', 'Вопрос решился сам', 'ok')] }),
      ],
    }),
  },
  payment_some: {
    name: 'Оплатили часть счёта', about: 'Клиент заплатил не всё: пришедшее сразу попадает в доход, а счёт остаётся на остаток и со своим сроком. Ждать просрочки для этого не нужно.', icon: 'wallet', kind: 'payments', words: 'частичная оплата по частям доплата остаток аванс',
    def: def({
      title: 'Часть оплаты: {{data.ps_bill}}, {{data.ps_sum}}',
      form: [field('ps_bill', 'Какой счёт', 'link', { ...must, linkBaseId: PAYMENTS, where: all(when('pm_status', 'in', ['wait', 'late'])) }), field('ps_sum', 'Сколько пришло', 'money', must), field('ps_until', 'Остаток ждём до', 'date', must)],
      steps: [
        condition('ps_right', 'Это только часть счёта?', branch('ps_wrong', 'Нет', any(when('data.ps_sum', 'lte', 0), when('data.ps_sum', 'gte', { ref: 'data.ps_bill.pm_sum' })), end('ps_stop', 'Сумма должна быть меньше счёта. Пришло всё? Поставьте ему «Оплачено»')), branch('ps_ok', 'Да', null)),
        ...partPaid(['ps_got', 'ps_left'], { at: 'data.ps_bill', part: 'data.ps_sum', carry, parts, rest: { pm_until: ref('data.ps_until'), pm_status: val('wait') }, owner: { kind: 'ref', ref: 'data.ps_bill.@owner', otherwise: starter } }),
      ],
    }),
  },
  payment_in: {
    name: 'Оплата пришла', about: 'Отметили «Оплачено», и доход сам попал в финансы тем днём, когда заплатили. Один раз, кто бы и откуда ни поставил отметку.', icon: 'wallet', kind: 'payments', words: 'поступление доход деньги получили заплатили',
    def: def({
      start: { kind: 'row', baseId: PAYMENTS, on: 'change', filter: all(when('pm_status', 'eq', 'paid'), when('pm_booked', 'empty'), when('pm_sum', 'gt', 0)) }, title: 'Оплата: {{row.pm_what}}, {{row.pm_sum}}',
      steps: [
        record('pi_mark', 'update', PAYMENTS, 'source', { pm_booked: ref('row.pm_sum') }),
        condition('pi_when', 'Дату оплаты уже вписали?', branch('pi_known', 'Да', all(when('row.pm_paid', 'filled'))), branch('pi_empty', 'Нет', null, record('pi_day', 'update', PAYMENTS, 'source', { pm_paid: ref('today') }))),
        { ...operation('pi_money', 'income', category, ACCOUNT, ref('row.pm_booked'), '{{row.pm_what}}'), day: ref('row.pm_paid') } as Step,
      ],
    }),
  },
  payment_fix: {
    name: 'Оплату исправили', about: 'Доход уже в финансах, а сумму в «Оплатах» поменяли или оплату отменили: управляющий получает задачу поправить и финансы. Отчёты не разойдутся.', icon: 'circle-x', kind: 'payments', words: 'ошибка в сумме отменить оплату вернули деньги исправить доход сторно',
    def: def({
      start: { kind: 'row', baseId: PAYMENTS, on: 'change', filter: { match: 'all', items: [when('pm_booked', 'filled'), { match: 'any', items: [when('pm_status', 'ne', 'paid'), when('pm_sum', 'ne', { ref: 'row.pm_booked' })] }] } }, title: 'Оплату исправили: {{row.pm_what}}',
      steps: [
        task('pf_fix', role(boss), 'исправляет доход: {{row.pm_what}}. В финансах {{row.pm_booked}}, а в оплате теперь {{row.pm_sum}}, {{row.pm_status}}', workdays(1), [
          field('pf_done', 'В финансах исправлено', 'bool', { ...must, onlyYes: true, hint: 'Ошиблись? В «Финансах» отмените прежний доход и запишите верный. Вернули деньги клиенту? Запишите там расход' }),
        ], { late: 'lead' }),
        condition('pf_what', 'Оплата осталась?', branch('pf_yes', 'Да', all(when('row.pm_status', 'eq', 'paid')), record('pf_sum', 'update', PAYMENTS, 'source', { pm_booked: ref('row.pm_sum') })), branch('pf_no', 'Нет', null, record('pf_clear', 'update', PAYMENTS, 'source', { pm_booked: CLEAR }))),
      ],
    }),
  },
  };
};
export const money = book('money', () => moneyRecipes(), fields, () => ({
  accounts: CORE.accounts, categories: { prochie_rashody: CORE.categories.prochie_rashody, ...categories('service') }, kinds: kinds('payments'), roles: roles('owner', 'accountant', 'manager'),
  bases: { clients: clientBase(fields.clients), payments: paymentBase(fields.payments) },
}));
