// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import { all, approval, branch, choice, condition, end, field, money as operation, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { categories, clientBase, clients, def, kinds, paymentBase, PAYMENTS, payments, roles } from '../templates/common.ts';
import { ACCOUNT, CORE, role } from '../templates/kit.ts';
import { book } from './book.ts';

const fields = { clients: clients(), payments: payments() };
const status = (id: string, value: string, more = {}) => record(id, 'update', PAYMENTS, 'source', { pm_status: val(value), ...more });

export const money = book('money', () => ({
  payment_ok: {
    name: 'Согласование платежа', about: 'Ни один платёж не уходит без согласия: управляющий видит, кому и за что, бухгалтер платит и прикладывает подтверждение.', icon: 'receipt', kind: 'payments', words: 'оплатить счёт поставщику расход деньги разрешение заявка на оплату',
    def: def({
      title: 'Платёж: {{data.po_what}}, {{data.po_sum}}',
      form: [field('po_what', 'За что платим', 'text', must), field('po_sum', 'Сумма', 'money', must), field('po_who', 'Кому', 'text'), field('po_until', 'Оплатить до', 'date'), field('po_bill', 'Счёт⟨документ⟩', 'file')],
      steps: [
        approval('po_ok', role('owner'), 'согласует платёж на {{data.po_sum}}', workdays(1)),
        task('po_pay', role('accountant'), 'оплачивает и прикладывает подтверждение', workdays(1), [field('po_doc', 'Подтверждение оплаты', 'file')], { late: 'lead' }),
        operation('po_money', 'expense', 'categories.prochie_rashody', ACCOUNT, ref('data.po_sum'), '{{data.po_what}}'),
        notify('po_tell', starter, 'Оплачено: {{data.po_what}}'),
      ],
    }),
  },
  payment_late: {
    name: 'Оплата просрочена', about: 'На следующий день после срока менеджер узнаёт, кто не заплатил, и записывает новую дату. Обещали и снова не заплатили: напоминание повторится.', icon: 'bell', kind: 'payments', words: 'долг должник не заплатил задолженность напомнить дебиторка',
    def: def({
      start: { kind: 'date', baseId: PAYMENTS, field: 'pm_until', shift: { n: 1, unit: 'day', dir: 'after' }, time: '10:00', missed: true, filter: all(when('pm_status', 'in', ['wait', 'late'])) },
      title: 'Не оплачено: {{row.pm_what}}, {{row.pm_sum}}',
      steps: [
        status('pl_mark', 'late'),
        task('pl_ask', role('manager'), 'узнаёт у клиента, когда придёт оплата: {{row.pm_what}}, {{row.pm_sum}}', workdays(1), [
          field('pl_said', 'Что ответили', 'list', { ...must, options: [choice('paid', 'Уже оплатили', 'green'), choice('promise', 'Назвали новую дату', 'gold'), choice('no', 'Платить не будут', 'red')] }),
          field('pl_day', 'Когда обещают', 'date', { showWhen: all(when('pl_said', 'eq', 'promise')), requiredWhen: all(when('pl_said', 'eq', 'promise')) }),
        ], { late: 'lead' }),
        condition('pl_what', 'Что ответили?',
          branch('pl_paid', 'Уже оплатили', all(when('data.pl_said', 'eq', 'paid')), status('pl_done', 'paid')),
          branch('pl_promise', 'Назвали новую дату', all(when('data.pl_said', 'eq', 'promise')), status('pl_wait', 'wait', { pm_promise: ref('data.pl_day'), pm_until: ref('data.pl_day') })),
          branch('pl_no', 'Платить не будут', null, notify('pl_tell', role('owner'), 'Клиент отказался платить: {{row.pm_what}}, {{row.pm_sum}}'), end('pl_end', 'Не заплатили'))),
      ],
    }),
  },
  payment_in: {
    name: 'Оплата пришла', about: 'Отметили «Оплачено», и доход сам попал в финансы. Один раз, кто бы и откуда ни поставил отметку.', icon: 'wallet', kind: 'payments', words: 'поступление доход деньги получили заплатили',
    def: def({
      start: { kind: 'row', baseId: PAYMENTS, on: 'change', filter: all(when('pm_status', 'eq', 'paid'), when('pm_booked', 'eq', false)) }, title: 'Оплата: {{row.pm_what}}, {{row.pm_sum}}',
      steps: [
        record('pi_mark', 'update', PAYMENTS, 'source', { pm_booked: val(true) }),
        condition('pi_when', 'Дату оплаты уже вписали?', branch('pi_known', 'Да', all(when('row.pm_paid', 'filled'))), branch('pi_empty', 'Нет', null, record('pi_day', 'update', PAYMENTS, 'source', { pm_paid: ref('today') }))),
        operation('pi_money', 'income', 'categories.service', ACCOUNT, ref('row.pm_sum'), '{{row.pm_what}}'),
      ],
    }),
  },
}), fields, () => ({
  accounts: CORE.accounts, categories: { prochie_rashody: CORE.categories.prochie_rashody, ...categories('service') }, kinds: kinds('payments'), roles: roles('owner', 'accountant', 'manager'),
  bases: { clients: clientBase(fields.clients), payments: paymentBase(fields.payments) },
}));
