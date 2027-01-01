// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Деньги, которые уходят: возмещение, под отчёт, счёт поставщика, регулярный платёж. Каждый расход попадает в финансы один раз.
import type { FieldDef } from '@crm/shared/fields';
import type { Ref, Step } from '@crm/shared/process';
import { all, approval, branch, choice, condition, end, field, money as operation, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { categories, def, kinds, roles } from '../templates/common.ts';
import { ACCOUNT, base, CORE, role } from '../templates/kit.ts';
import { book } from './book.ts';
import { board, calendar, count, fromLimit, LIMIT } from './steps.ts';
import { supplierBase, SUPPLIERS, suppliers } from './suppliers.ts';
import { nextMonth } from './terms.ts';

const OTHER = 'categories.prochie_rashody';
/** Остаток, который сотрудник вернул. Без своей статьи он смешался бы с настоящим доходом. */
export const GIVEN_BACK = { advance_back: { name: 'Возврат выданных денег', kind: 'income' } };
/**
 * Деньги выдали вперёд, человек отчитался: закрыть разницу. given: сколько выдали, spent: сколько потратил.
 * Остаток вернулся доходом, перерасход доплатили расходом, поэтому в финансах остаётся ровно потраченное.
 */
export const settle = (id: string, given: Ref, spent: Ref): Step[] => [
  count('stl_left', 'Остаток', 'money', `{${given}} - {${spent}}`),
  condition(`${id}_diff`, 'Что с остатком?',
    branch(`${id}_more`, 'Остались деньги', all(when('data.stl_left', 'gt', 0)),
      task(`${id}_take`, role('accountant'), 'принимает остаток {{data.stl_left}}: {{req.starter}}', workdays(2)), operation(`${id}_in`, 'income', 'categories.advance_back', ACCOUNT, ref('data.stl_left'), 'Вернули остаток: {{req.starter}}')),
    branch(`${id}_less`, 'Потрачено больше', all(when('data.stl_left', 'lt', 0)),
      count('stl_over', 'Доплатить', 'money', `{${spent}} - {${given}}`),
      task(`${id}_add`, role('accountant'), 'доплачивает {{data.stl_over}}: {{req.starter}}', workdays(2)), operation(`${id}_out`, 'expense', OTHER, ACCOUNT, ref('data.stl_over'), 'Доплатили: {{req.starter}}')),
    branch(`${id}_even`, 'Сошлось', null)),
];

const CASH = 'bases.cash_given';
const cash: FieldDef[] = [
  field('csg_what', 'На что выдали', 'text', must), field('csg_who', 'Кому', 'user'), field('csg_sum', 'Выдали', 'money'), field('csg_until', 'Отчитаться до', 'date'), field('csg_spent', 'Потрачено', 'money'),
  field('csg_status', 'Статус', 'list', { initial: { value: 'out' }, options: [choice('out', 'Ждём отчёт', 'gold'), choice('done', 'Закрыто', 'green')] }),
];
const BILLS = 'bases.supplier_bills';
const bills: FieldDef[] = [
  field('sbl_no', 'Номер счёта', 'text', must), field('sbl_supplier', 'Поставщик', 'link', { linkBaseId: SUPPLIERS }), field('sbl_what', 'За что', 'text'), field('sbl_sum', 'Сумма', 'money'), field('sbl_until', 'Оплатить до', 'date'),
  field('sbl_status', 'Статус', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Согласуем', 'gold'), choice('pay', 'К оплате', 'blue'), choice('paid', 'Оплачен', 'green'), choice('no', 'Не платим', 'red')] }), field('sbl_file', 'Файл', 'file'),
];
const bill = (id: string, value: string) => record(id, 'update', BILLS, 'step:sbp_card', { sbl_status: val(value) });
const REGULAR = 'bases.regular_payments';
const regular: FieldDef[] = [
  field('rgl_what', 'За что платим', 'text', { ...must, hint: 'Аренда, связь, подписка' }), field('rgl_who', 'Кому', 'text'), field('rgl_sum', 'Сумма', 'money', must), field('rgl_next', 'Следующая оплата', 'date', must),
  field('rgl_months', 'Раз в сколько месяцев', 'number', { ...must, initial: { value: 1 }, hint: '1: каждый месяц, 12: раз в год' }),
  field('rgl_days', 'Напомнить за, дней', 'number', { initial: { value: 3 } }), field('rgl_ask', 'Когда напомнить', 'formula', { resultType: 'date', expr: 'плюсдней({rgl_next}; 0 - {rgl_days})' }), field('rgl_from', 'Дату считаем от', 'date', { hint: 'Ставит система, чтобы 31 число не стало 28-м' }), field('rgl_boss', 'Кто решает, нужно ли ещё', 'user'),
  field('rgl_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Платим', 'green'), choice('off', 'Отключили', 'slate')] }),
];
const fields = { suppliers, cash_given: cash, supplier_bills: bills, regular_payments: regular };

export const spending = book('money', () => ({
  expense_back: {
    name: 'Возмещение расходов', about: 'Сотрудник потратил свои деньги и прикладывает чек. Видно, на каком шаге заявка, а расход попадает в финансы сам.', icon: 'receipt', kind: 'payments', every: true, words: 'компенсация чек потратил свои деньги такси бензин вернуть сотруднику авансовый отчёт',
    asks: { limit: LIMIT('exb_big') },
    def: def({
      title: 'Возмещение: {{data.exb_what}}, {{data.exb_sum}}', form: [field('exb_what', 'На что потратили', 'text', must), field('exb_sum', 'Сумма', 'money', must), field('exb_day', 'Когда', 'date', { ...must, default: ref('today') }), field('exb_file', 'Чек', 'file', must)],
      steps: [
        fromLimit('exb_big', 'data.exb_sum', approval('exb_ok', role('owner'), 'согласует возмещение: {{req.starter}}, {{data.exb_what}}, {{data.exb_sum}}', workdays(2))),
        task('exb_pay', role('accountant'), 'возвращает деньги: {{req.starter}}, {{data.exb_what}}, {{data.exb_sum}}', workdays(3), [field('exb_doc', 'Подтверждение оплаты', 'file')], { late: 'lead' }),
        operation('exb_money', 'expense', OTHER, ACCOUNT, ref('data.exb_sum'), 'Возмещение: {{data.exb_what}}'),
        notify('exb_tell', starter, 'Вам вернули {{data.exb_sum}}: {{data.exb_what}}'),
      ],
    }),
  },
  cash_out: {
    name: 'Деньги под отчёт', about: 'Видно, кому выдали деньги и кто ещё не отчитался. Остаток возвращают, перерасход доплачивают, и в финансах остаётся ровно потраченное.', icon: 'wallet', kind: 'payments', every: true, words: 'подотчёт наличные выдать сотруднику аванс на расходы чеки отчитаться командировка',
    asks: { limit: LIMIT('csh_big') },
    def: def({
      title: 'Под отчёт: {{data.csh_what}}, {{data.csh_sum}}', form: [field('csh_what', 'На что', 'text', must), field('csh_sum', 'Сколько нужно', 'money', must), field('csh_until', 'Когда отчитаетесь', 'date', must)],
      steps: [
        fromLimit('csh_big', 'data.csh_sum', approval('csh_ok', role('owner'), 'разрешает выдать деньги: {{req.starter}}, {{data.csh_what}}, {{data.csh_sum}}', workdays(1))),
        task('csh_give', role('accountant'), 'выдаёт деньги: {{req.starter}}, {{data.csh_what}}, {{data.csh_sum}}', workdays(1), [], { late: 'lead' }),
        operation('csh_spend', 'expense', OTHER, ACCOUNT, ref('data.csh_sum'), 'Под отчёт: {{data.csh_what}}'),
        record('csh_card', 'create', CASH, 'source', { csg_what: ref('data.csh_what'), csg_who: ref('req.starter'), csg_sum: ref('data.csh_sum'), csg_until: ref('data.csh_until'), csg_status: val('out') }),
        { ...task('csh_report', starter, 'отчитывается за {{data.csh_sum}}: сколько потрачено и чеки', workdays(1), [field('csh_spent', 'Сколько потратили', 'money', must), field('csh_files', 'Чеки', 'file', must)], { late: 'lead' }), due: { ref: 'data.csh_until' } },
        approval('csh_check', role('accountant'), 'проверяет чеки: {{req.starter}}, потрачено {{data.csh_spent}} из {{data.csh_sum}}', workdays(2), 'csh_report'),
        ...settle('csh', 'data.csh_sum', 'data.csh_spent'),
        record('csh_done', 'update', CASH, 'step:csh_card', { csg_spent: ref('data.csh_spent'), csg_status: val('done') }),
      ],
    }),
  },
  supplier_bill: {
    name: 'Счёт поставщика', about: 'Счёт не потеряется и не будет оплачен дважды: повтор система увидит по номеру. Оплата к сроку, расход в финансах.', icon: 'receipt', kind: 'payments', words: 'входящий счёт оплатить поставщику кредиторка накладная подрядчик услуги',
    asks: { limit: LIMIT('sbp_big') },
    def: def({
      title: 'Счёт {{data.sbp_no}}: {{data.sbp_supplier}}, {{data.sbp_sum}}',
      form: [
        field('sbp_supplier', 'Поставщик', 'link', { ...must, linkBaseId: SUPPLIERS, where: all(when('spl_status', 'ne', 'no')) }), field('sbp_no', 'Номер счёта', 'text', must), field('sbp_what', 'За что', 'text', must),
        field('sbp_sum', 'Сумма', 'money', must), field('sbp_until', 'Оплатить до', 'date', must), field('sbp_file', 'Файл', 'file'),
      ],
      steps: [
        { id: 'sbp_find', kind: 'record', op: 'find', baseId: BILLS, target: 'filter', filter: all(when('sbl_no', 'eq', { ref: 'data.sbp_no' }), when('sbl_supplier', 'eq', { ref: 'data.sbp_supplier' }), when('sbl_status', 'ne', 'no')), set: [] },
        condition('sbp_twice', 'Такой счёт уже есть?', branch('sbp_old', 'Да', all(when('step.sbp_find.rowId', 'filled')), end('sbp_stop', 'Счёт с этим номером от этого поставщика уже есть')), branch('sbp_new', 'Нет', null)),
        record('sbp_card', 'create', BILLS, 'source', { sbl_no: ref('data.sbp_no'), sbl_supplier: ref('data.sbp_supplier'), sbl_what: ref('data.sbp_what'), sbl_sum: ref('data.sbp_sum'), sbl_until: ref('data.sbp_until'), sbl_file: ref('data.sbp_file'), sbl_status: val('wait') }),
        fromLimit('sbp_big', 'data.sbp_sum', {
          ...approval('sbp_ok', role('owner'), 'согласует счёт на {{data.sbp_sum}}: {{data.sbp_supplier}}, {{data.sbp_what}}', workdays(1)), branches: [branch('sbp_yes', 'Подтверждено', null), branch('sbp_no_pay', 'Отказ', null, bill('sbp_off', 'no'))],
        }),
        bill('sbp_go', 'pay'),
        { ...task('sbp_pay', role('accountant'), 'оплачивает счёт {{data.sbp_no}} до {{data.sbp_until}}: {{data.sbp_supplier}}, {{data.sbp_sum}}', workdays(1), [field('sbp_doc', 'Подтверждение оплаты', 'file')], { late: 'lead' }), due: { ref: 'data.sbp_until' } },
        bill('sbp_paid', 'paid'),
        operation('sbp_money', 'expense', 'categories.purchases', ACCOUNT, ref('data.sbp_sum'), 'Счёт {{data.sbp_no}}: {{data.sbp_what}}'),
      ],
    }),
  },
  regular_payment: {
    name: 'Регулярный платёж', about: 'Аренда, связь и подписки оплачены вовремя, а за ненужное вы больше не платите: каждый раз кто-то подтверждает, что это ещё нужно. Следующая дата ставится сама.', icon: 'repeat', kind: 'payments', words: 'аренда интернет подписка абонентская плата каждый месяц ежемесячный платёж коммунальные',
    def: def({
      // Дата прошла, пока процесс стоял или строку только завели? За неё тоже спросят, и цепочка не оборвётся.
      start: { kind: 'date', baseId: REGULAR, field: 'rgl_ask', shift: { n: 0, unit: 'day', dir: 'after' }, time: '10:00', missed: true, filter: all(when('rgl_status', 'eq', 'on')) }, title: 'Платёж: {{row.rgl_what}}, {{row.rgl_sum}}',
      steps: [
        task('rgp_ask', { kind: 'ref', ref: 'row.rgl_boss', otherwise: { kind: 'role', roleId: 'roles.owner', team: 'any' } }, 'решает, платить ли дальше: {{row.rgl_what}}, {{row.rgl_sum}} до {{row.rgl_next}}', workdays(1), [
          field('rgp_said', 'Ещё нужно?', 'list', { ...must, options: [choice('yes', 'Да, платим', 'green'), choice('no', 'Больше не нужно', 'slate')] }), field('rgp_sum', 'Сколько в этот раз', 'money', { default: ref('row.rgl_sum'), showWhen: all(when('rgp_said', 'eq', 'yes')), requiredWhen: all(when('rgp_said', 'eq', 'yes')) }),
        ], { late: 'lead' }),
        condition('rgp_what', 'Платим дальше?',
          branch('rgp_no', 'Нет', all(when('data.rgp_said', 'eq', 'no')), record('rgp_off', 'update', REGULAR, 'source', { rgl_status: val('off') }), end('rgp_end', 'Больше не платим', 'ok')),
          branch('rgp_yes', 'Да', null)),
        { ...task('rgp_pay', role('accountant'), 'оплачивает {{data.rgp_sum}} до {{row.rgl_next}}: {{row.rgl_what}}, {{row.rgl_who}}', workdays(1), [field('rgp_doc', 'Подтверждение оплаты', 'file')], { late: 'lead' }), due: { ref: 'row.rgl_next' } },
        operation('rgp_money', 'expense', OTHER, ACCOUNT, ref('data.rgp_sum'), '{{row.rgl_what}}'),
        // Новая дата заведёт этот же процесс снова.
        ...nextMonth('rgn', { date: 'row.rgl_next', from: 'row.rgl_from', months: 'row.rgl_months' }),
        record('rgp_next', 'update', REGULAR, 'source', { rgl_next: ref('data.rgn_next'), rgl_from: ref('data.rgn_from') }),
      ],
    }),
  },
}), fields, () => ({
  accounts: CORE.accounts, categories: { prochie_rashody: CORE.categories.prochie_rashody, ...GIVEN_BACK, ...categories('purchases') }, kinds: kinds('payments'), roles: roles('owner', 'accountant'),
  bases: {
    suppliers: supplierBase(), cash_given: { ...base('Деньги под отчётом', 'wallet', 'Кому выдали и кто ещё не отчитался', cash), views: board('csg_status') },
    supplier_bills: { ...base('Счета поставщиков', 'receipt', 'Что и до какого числа оплатить', bills), views: { ...board('sbl_status'), ...calendar('sbl_until') } },
    regular_payments: { ...base('Регулярные платежи', 'repeat', 'За что платите каждый месяц или год', regular), views: calendar('rgl_next') },
  },
}));
