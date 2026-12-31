// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { Step } from '@crm/shared/process';
import { all, approval, back, branch, choice, condition, end, field, money as operation, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { categories, clientBase, CLIENTS, clients, def, kinds, paymentBase, PAYMENTS, payments, roles } from '../templates/common.ts';
import { ACCOUNT, CORE, role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { fromLimit, LIMIT, tell } from './steps.ts';

const fields = { clients: clients(), payments: payments() };
const status = (id: string, value: string, more = {}) => record(id, 'update', PAYMENTS, 'source', { pm_status: val(value), ...more });

export interface MoneyOptions {
  /** Роль, которая напоминает клиентам об оплате. */
  asks?: string;
  /** Роль, которая согласует расходы и узнаёт об отказе платить. */
  boss?: string;
  /** Роль, которая проводит оплаты. */
  pays?: string;
  /** Статья дохода для процесса «Оплата пришла». */
  category?: string;
  /** Что ещё сделать, когда платить отказались: освободить место на курсе. */
  refused?: Step[];
}
const count = (id: string, name: string, type: 'number' | 'money' | 'date', by: { expr: string }): Step => ({ id: `${id}_step`, kind: 'calc', field: field(id, name, type), ...by });

export const moneyRecipes = ({ asks = 'manager', boss = 'owner', pays = 'accountant', category = 'categories.service', refused = [] }: MoneyOptions = {}): Record<string, Recipe> => ({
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
        { ...tell('pb_say', 'data.pb_client', 'Здравствуйте! Счёт на {{data.pb_sum}}: {{data.pb_what}}. Оплатить можно до {{data.pb_until}}. Вопросы? Просто ответьте на это сообщение.', task('pb_call', role(asks), 'отправляет счёт: {{data.pb_client}}, {{data.pb_what}}, {{data.pb_sum}} до {{data.pb_until}}', workdays(1))), files: ['data.pb_file'] } as Step,
      ],
    }),
  },
  payment_remind: {
    name: 'Напомнить об оплате', about: 'Заранее, до срока оплаты, клиент получает вежливое напоминание. Писать некуда? Задачу напомнить получает сотрудник. Просить самому не приходится.', icon: 'bell', kind: 'payments', words: 'счёт срок оплаты предупредить клиента вовремя заплатить',
    asks: { days: { name: 'За сколько дней до срока напомнить', at: 'start.shift.n', max: 60 } },
    def: def({
      start: { kind: 'date', baseId: PAYMENTS, field: 'pm_until', shift: { n: 3, unit: 'day', dir: 'before' }, time: '10:00', filter: all(when('pm_status', 'eq', 'wait'), when('pm_until', 'gte', { ref: 'today' })) }, title: 'Скоро оплата: {{row.pm_what}}, {{row.pm_sum}}',
      steps: [tell('pn_say', 'row.pm_client', 'Здравствуйте! Напоминаем об оплате: {{row.pm_what}}, {{row.pm_sum}}. Оплатить нужно до {{row.pm_until}}. Уже оплатили? Тогда спасибо, и просто ответьте на это сообщение.',
        task('pn_call', role(asks), 'напоминает об оплате до {{row.pm_until}}: {{row.pm_client}}, {{row.pm_what}}, {{row.pm_sum}}', workdays(1), [field('pn_note', 'Что ответил клиент', 'text')]))],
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
        task('pl_ask', role(asks), 'узнаёт, когда придёт оплата: {{row.pm_client}}, {{row.pm_what}}, {{row.pm_sum}}', workdays(1), [
          field('pl_said', 'Что ответили', 'list', { ...must, options: [choice('paid', 'Уже оплатили', 'green'), choice('promise', 'Назвали новую дату', 'gold'), choice('no', 'Платить не будут', 'red')] }),
          field('pl_day', 'Когда обещают', 'date', { showWhen: all(when('pl_said', 'eq', 'promise')), requiredWhen: all(when('pl_said', 'eq', 'promise')) }),
        ], { late: 'lead' }),
        condition('pl_what', 'Что ответили?',
          branch('pl_paid', 'Уже оплатили', all(when('data.pl_said', 'eq', 'paid')), status('pl_done', 'paid')),
          branch('pl_promise', 'Назвали новую дату', all(when('data.pl_said', 'eq', 'promise')), status('pl_wait', 'wait', { pm_promise: ref('data.pl_day'), pm_until: ref('data.pl_day') })),
          branch('pl_no', 'Платить не будут', null, ...refused, notify('pl_tell', role(boss), 'Клиент отказался платить: {{row.pm_what}}, {{row.pm_sum}}'), end('pl_end', 'Не заплатили'))),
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
        operation('pi_money', 'income', category, ACCOUNT, ref('row.pm_sum'), '{{row.pm_what}}'),
      ],
    }),
  },
});
export const money = book('money', () => moneyRecipes(), fields, () => ({
  accounts: CORE.accounts, categories: { prochie_rashody: CORE.categories.prochie_rashody, ...categories('service') }, kinds: kinds('payments'), roles: roles('owner', 'accountant', 'manager'),
  bases: { clients: clientBase(fields.clients), payments: paymentBase(fields.payments) },
}));
