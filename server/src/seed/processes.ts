// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Готовые процессы. Это обычные записи: их можно менять, копировать и удалять в конструкторе.
import type { Condition, FieldDef, Filter, Json, ListOption } from '@crm/shared/fields';
import { toMinor } from '@crm/shared/money';
import type { ActionStep, ApprovalStep, Branch, Due, Executor, Fallback, FormField, IssueStep, MoneyStep, Operand, ProcessDef, RecordStep, Step, StepDue, TaskStep } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { NO_BASE, type Access, type BaseGrant, type ProcessGrant, type Scope } from '@crm/shared/rights';
import { emit } from '../core/events.ts';
import type { Db, Sql } from '../db.ts';
import { loadWorld } from '../modules/processes/world.ts';
import { tr } from '@crm/shared/i18n';
import { trDeep } from '@crm/shared/translate';

// ——— Короткая запись ———

export const val = (value: Json): Operand => ({ value });
export const ref = (r: string): Operand => ({ ref: r });
export const hours = (n: number): Due => ({ n, unit: 'hour' });
export const minutes = (n: number): Due => ({ n, unit: 'min' });
export const workdays = (n: number): Due => ({ n, unit: 'workday' });

export const when = (field: string, op: Condition['op'], value?: Condition['value']): Condition => ({ id: `${op}:${field}`, field, op, ...(value === undefined ? {} : { value }) });
export const all = (...items: Condition[]): Filter => ({ match: 'all', items });
export const any = (...items: Condition[]): Filter => ({ match: 'any', items });

export const field = (id: string, name: string, type: FieldDef['type'], extra: Partial<FormField> = {}): FormField => ({ id, name, type, ...extra });
export const must = { required: true };
export const choice = (id: string, label: string, color?: string): ListOption => ({ id, label, ...(color ? { color } : {}) });

export const task = (id: string, who: Executor, action: string, due: StepDue, form: FormField[] = [], extra: Partial<TaskStep> = {}): TaskStep => ({ id, kind: 'task', who, action, form, due, late: 'remind', watchers: [], ...extra });
export const approval = (id: string, who: Executor, action: string, due: Due, reject: string | null = null): ApprovalStep => ({ id, kind: 'approval', who, action, form: [], mode: 'one', due, reject, watchers: [] });
export const issue = (id: string, baseId: string, who: Executor, filter: Filter, extra: Partial<IssueStep>): IssueStep => ({
  id, kind: 'issue', baseId, filter, who, perTake: 10, perDay: null, repeat: 'scoped', scope: [], cooldownDays: null, order: 'new', returnHours: 24, short: 'partial', exclusive: true, editable: [], ...extra,
});
/** Вместо значения поля: сделать его пустым. */
export const CLEAR = 'clear';
export const record = (id: string, op: 'create' | 'update', baseId: string, target: string, set: Record<string, Operand | typeof CLEAR>): RecordStep => ({
  id, kind: 'record', op, baseId, target, filter: all(), set: Object.entries(set).map(([fieldId, value]) => (value === CLEAR ? { fieldId, op: CLEAR, value: val(null) } : { fieldId, value })),
});
export const branch = (id: string, label: string, rule: Filter | null, ...steps: Step[]): Branch => ({ id, label, rule, steps });
export const condition = (id: string, question: string, ...branches: Branch[]): Step => ({ id, kind: 'condition', question, branches });
const parallel = (id: string, ...branches: Branch[]): Step => ({ id, kind: 'parallel', branches, join: 'all' });
const wait = (id: string, due: Due): Step => ({ id, kind: 'wait', mode: 'time', due, until: null, filter: all() });
export const notify = (id: string, who: Executor, text: string): Step => ({ id, kind: 'notify', who, text });
const action = (id: string, name: string, title: string, inputs: Record<string, Operand>): ActionStep => ({ id, kind: 'action', action: name, title, inputs });
export const back = (id: string, target: string): Step => ({ id, kind: 'goto', target });
export const end = (id: string, label: string, outcome: 'ok' | 'fail' = 'fail'): Step => ({ id, kind: 'end', label, outcome });
/** Конец, который прочитает и тот, кто подал заявку по ссылке. */
export const say = (id: string, label: string, outcome: 'ok' | 'fail' = 'ok'): Step => ({ id, kind: 'end', label, outcome, show: true });

export const starter: Executor & Fallback = { kind: 'starter' };

export interface Ids {
  base: (key: string) => string;
  role: (key: string, team?: string) => Executor;
  roleId: (key: string) => string;
  category: (keyOrName: string) => string;
  account: string;
  rateSet: (key: string) => string;
  process: (key: string) => string;
  fieldOptions: (fieldId: string) => ListOption[];
}
interface SeedProcess {
  key: string;
  kind: string;
  name: string;
  about: string;
  icon: string;
  def: (ids: Ids) => ProcessDef;
}

// ——— Процессы. Порядок важен: продажа запускает согласование платежа ———

export const SEED_PROCESSES: SeedProcess[] = [
  {
    key: 'payment', kind: 'finance', name: 'Согласование платежа', icon: 'receipt',
    about: 'Крупные платежи подтверждает финансовый директор, остальные сразу идут финансисту.',
    def: ({ role, category, account }) => ({
      start: { kind: 'button' }, form: [], title: 'Платёж: {{data.pay_what}}', teams: null,
      steps: [
        task('pay_request', starter, 'заполняет заявку на оплату', hours(1), [
          field('pay_sum', 'Сумма', 'money', must), field('pay_what', 'За что платим', 'text', must), field('pay_bill', 'Счёт⟨документ⟩', 'file'), field('pay_until', 'Когда нужно оплатить', 'date'),
        ]),
        condition('pay_big', 'Сумма больше 100 000?',
          branch('pay_big_yes', 'Да', all(when('data.pay_sum', 'gt', toMinor(100_000))), approval('pay_approve', role('findir'), 'подтверждает платёж', workdays(1), 'pay_request')),
          branch('pay_big_no', 'Нет', null)),
        task('pay_do', role('finance'), 'оплачивает и прикладывает подтверждение', workdays(1), [field('pay_doc', 'Платёжный документ', 'file')]),
        money('pay_money', 'expense', category('Прочие расходы'), account, ref('data.pay_sum'), '{{data.pay_what}}'),
      ],
    }),
  },
  {
    key: 'service_testing', kind: 'services', name: 'Тестирование сервиса', icon: 'clipboard-check',
    about: 'Новый сервис проверяют до того, как по нему начнутся задачи.',
    def: ({ base, role, roleId, fieldOptions }) => ({
      start: { kind: 'button' }, title: 'Проверка: {{data.sv_title}}', teams: null,
      form: [
        field('sv_title', 'Название сервиса', 'text', must), field('sv_url', 'Ссылка', 'url'), field('sv_country', 'Страна', 'list', { ...must, options: fieldOptions('srv_country') }),
        field('sv_reward', 'Оплата за задачу', 'money', { ...must, hint: 'Столько получит джун за каждую принятую задачу' }), field('sv_note', 'Что проверить', 'long'),
      ],
      steps: [
        record('sv_create', 'create', base('services'), 'source', {
          srv_name: ref('data.sv_title'), srv_url: ref('data.sv_url'), srv_country: ref('data.sv_country'), srv_reward: ref('data.sv_reward'), srv_note: ref('data.sv_note'), srv_status: val('testing'),
        }),
        issue('sv_accounts', base('accounts'), role('tester'), all(when('acc_status', 'eq', 'active')), { perTake: 5, perDay: 15, scope: ['data.sv_title'], editable: ['acc_status', 'acc_note'] }),
        task('sv_check', role('tester'), 'проходит проверку по чек-листу', workdays(1), [
          field('sv_login', 'Вход работает', 'bool'), field('sv_pay', 'Оплата услуги работает', 'bool'), field('sv_errors', 'Какие ошибки нашли', 'long'),
          field('sv_result', 'Итог', 'list', { ...must, options: [choice('works', 'Работает', 'green'), choice('errors', 'Есть ошибки', 'gold'), choice('no', 'Не подходит', 'red')] }),
        ], { watchers: [roleId('lead')] }),
        condition('sv_what', 'Итог проверки?',
          branch('sv_works', 'Работает', all(when('data.sv_result', 'eq', 'works')),
            approval('sv_launch', role('lead', 'request'), 'подтверждает запуск сервиса', hours(4), 'sv_check'),
            record('sv_ready', 'update', base('services'), 'step:sv_create', { srv_status: val('ready') })),
          branch('sv_broken', 'Есть ошибки', all(when('data.sv_result', 'eq', 'errors')), wait('sv_pause', { n: 3, unit: 'day' }), back('sv_retry', 'sv_check')),
          branch('sv_bad', 'Не подходит', null, record('sv_reject', 'update', base('services'), 'step:sv_create', { srv_status: val('rejected') }), end('sv_end', 'Сервис отклонён'))),
        notify('sv_tell', role('junior', 'request'), 'Сервис «{{data.sv_title}}» проверен, по нему можно брать задачи'),
      ],
    }),
  },
  {
    key: 'service_tasks', kind: 'services', name: 'Задачи по сервису', icon: 'list-checks',
    about: 'Джун выбирает проверенный сервис, получает аккаунты и выполняет задачу. Тестировщик проверяет результат.',
    def: ({ base, role, roleId }) => ({
      start: { kind: 'button' }, title: 'Задача: {{data.jt_service}}', teams: null,
      form: [field('jt_service', 'Сервис', 'link', { ...must, linkBaseId: base('services'), hint: 'Подойдёт только сервис со статусом «Проверен»' })],
      steps: [
        condition('jt_allowed', 'Сервис проверен?',
          branch('jt_yes', 'Да', all(when('data.jt_service.srv_status', 'eq', 'ready'))),
          branch('jt_no', 'Нет', null, end('jt_stop', 'Сервис ещё не проверен'))),
        issue('jt_accounts', base('accounts'), starter, all(when('acc_status', 'eq', 'active'), when('acc_country', 'eq', { ref: 'data.jt_service.srv_country' })), {
          perTake: 20, perDay: 60, scope: ['data.jt_service'], editable: ['acc_status', 'acc_note'],
        }),
        task('jt_do', starter, 'выполняет задачу на сервисе', hours(8), [
          field('jt_result', 'Результат', 'long', must), field('jt_screen', 'Скриншот', 'file'), field('jt_comment', 'Комментарий', 'long'),
        ], { late: 'return', watchers: [roleId('tester'), roleId('lead')] }),
        task('jt_check', role('tester'), 'проверяет результат', hours(4), [
          field('jt_mark', 'Оценка', 'list', { ...must, options: [choice('ok', 'Принято', 'green'), choice('redo', 'На доработку', 'gold'), choice('broken', 'Сервис сломался', 'red')] }),
          field('jt_notes', 'Замечания', 'long'),
        ], { watchers: [roleId('lead')] }),
        condition('jt_what', 'Что решил тестировщик?',
          branch('jt_ok', 'Принято', all(when('data.jt_mark', 'eq', 'ok')), { ...money('jt_pay', 'accrual', null, null, ref('data.jt_service.srv_reward'), 'Задача по сервису {{data.jt_service}}'), who: starter }),
          branch('jt_redo', 'На доработку', all(when('data.jt_mark', 'eq', 'redo')), back('jt_again', 'jt_do')),
          branch('jt_broken', 'Сервис сломался', null, notify('jt_alarm', role('lead', 'request'), 'Сервис «{{data.jt_service}}» не работает: {{data.jt_notes}}'), end('jt_end', 'Задача остановлена'))),
        notify('jt_tell', starter, 'Задача по сервису «{{data.jt_service}}» принята'),
      ],
    }),
  },
  {
    key: 'assignment', kind: 'services', name: 'Поручение', icon: 'clipboard-check',
    about: 'Любое разовое дело для сотрудника. Автор принимает результат или возвращает его на доработку.',
    def: () => ({
      start: { kind: 'button' }, title: 'Поручение: {{data.as_what}}', teams: null,
      form: [
        field('as_who', 'Кому', 'user', must), field('as_what', 'Что сделать', 'long', must),
        field('as_until', 'Срок', 'date'), field('as_files', 'Файлы', 'file'),
      ],
      steps: [
        { ...task('as_do', { kind: 'ref', ref: 'data.as_who' }, 'выполняет поручение: {{data.as_what}}', workdays(1), [
          field('as_result', 'Что сделано', 'long', must), field('as_proof', 'Файлы с результатом', 'file'),
        ]), due: { ref: 'data.as_until' }, late: 'lead' },
        approval('as_accept', starter, 'принимает результат', workdays(1), 'as_do'),
        notify('as_tell', { kind: 'ref', ref: 'data.as_who' }, 'Поручение принято: {{data.as_what}}'),
      ],
    }),
  },
  {
    key: 'digital_sale', kind: 'sales', name: 'Продажа цифрового товара', icon: 'shopping-cart',
    about: 'От заказа до выдачи товара покупателю. Каждый товар продаётся только один раз.',
    def: ({ base, role, category, account, process }) => ({
      start: { kind: 'row', baseId: base('orders'), on: 'create', filter: all() }, form: [], title: 'Заказ: {{row.ord_buyer}}', teams: null,
      steps: [
        task('sl_check', role('sales', 'request'), 'проверяет оплату заказа', minutes(30), [
          field('sl_paid', 'Оплата', 'list', { ...must, options: [choice('yes', 'Получена', 'green'), choice('no', 'Ещё не пришла', 'gold')] }),
        ]),
        condition('sl_what', 'Оплата пришла?',
          branch('sl_yes', 'Да', all(when('data.sl_paid', 'eq', 'yes')),
            issue('sl_goods', base('goods'), role('sales', 'request'), all(when('good_type', 'eq', { ref: 'row.ord_type' }), when('good_status', 'eq', 'stock')), {
              perTake: 1, repeat: 'once', order: 'old', returnHours: 2, short: 'wait',
            }),
            task('sl_send', role('sales', 'request'), 'отправляет товар покупателю', minutes(15), [field('sl_receipt', 'Чек', 'file'), field('sl_comment', 'Комментарий', 'text')]),
            record('sl_sold', 'update', base('goods'), 'issued', { good_status: val('sold') }),
            record('sl_order', 'update', base('orders'), 'source', { ord_payment: val('paid') }),
            money('sl_income', 'income', category('sales'), account, ref('row.ord_amount'), 'Заказ: {{row.ord_buyer}}')),
          branch('sl_no', 'Нет', null, wait('sl_pause', { n: 1, unit: 'day' }), notify('sl_remind', role('sales', 'request'), 'Напомните покупателю {{row.ord_buyer}} об оплате'), back('sl_again', 'sl_check'))),
        wait('sl_after', { n: 3, unit: 'day' }),
        condition('sl_complaint', 'Покупатель пожаловался?',
          branch('sl_bad', 'Да', all(when('row.ord_complaint', 'eq', true)), { id: 'sl_refund', kind: 'subprocess', title: 'Согласовать возврат денег', processId: process('payment'), wait: true, inputs: [] }),
          branch('sl_good', 'Нет', null)),
      ],
    }),
  },
  {
    key: 'p2p_deal', kind: 'p2p', name: 'P2P-сделка', icon: 'arrow-left-right',
    about: 'Обмен с человеком снаружи: курс фиксируется, вторая сторона подтверждает оплату по ссылке, спор решает руководитель команды.',
    def: ({ role, category, account }) => {
      const total = field('p2_total', 'Сумма по курсу', 'money', { currencyField: 'p2_to' });
      const used = field('p2_used', 'Курс сделки', 'number');
      const convert = (id: string, rate: Operand): Step => ({
        id, kind: 'convert', amount: ref('data.p2_sum'), from: null, to: ref('data.p2_to'), rate: { kind: 'value', value: rate }, markup: 0, field: total, rateField: used,
      });
      // Продать доллары за евро это то же, что купить евро, поэтому выгодным бывает и другой набор. Из двух берётся тот, что в нашу пользу.
      const market = (id: string, title: string, expr: string): Step => ({ id, kind: 'calc', title, field: field('p2_market', 'Курс из наборов', 'number'), expr });
      const both = 'rate({data.p2_from}; {data.p2_to}; "sell"); rate({data.p2_from}; {data.p2_to}; "buy")';
      const partner = (id: string, action: string): Step => task(id, { kind: 'external', label: 'Вторая сторона' }, action, minutes(15), [
        field('p2_state', 'Оплата', 'list', { ...must, options: [choice('paid', 'Оплачено', 'green'), choice('problem', 'Есть проблема', 'red')] }),
        field('p2_receipt', 'Чек', 'file'), field('p2_note', 'Комментарий', 'long'),
      ], { late: 'lead' });
      const buying = all(when('data.p2_side', 'eq', 'buy'));
      return {
        start: { kind: 'button' }, title: 'Сделка: {{data.p2_sum}} за {{data.p2_to}}, {{data.p2_partner}}', teams: null,
        form: [
          field('p2_side', 'Наша сторона', 'list', { ...must, options: [choice('sell', 'Продаём', 'green'), choice('buy', 'Покупаем', 'blue')], default: val('sell') }),
          field('p2_from', 'Валюта сделки', 'currency', { ...must, hint: 'Что продаём или покупаем' }), field('p2_sum', 'Сумма сделки', 'money', { ...must, currencyField: 'p2_from' }),
          field('p2_to', 'Валюта оплаты', 'currency', { ...must, hint: 'Чем платит вторая сторона' }), field('p2_rate', 'Свой курс', 'number', { hint: 'Оставьте пустым: система возьмёт курс из наборов «Покупка» и «Продажа»' }),
          field('p2_fee', 'Комиссия, %', 'number', { ...must, default: val(1) }), field('p2_partner', 'Вторая сторона', 'text', { ...must, hint: 'Имя или ник' }),
          field('p2_details', 'Куда платить', 'long', { ...must, hint: 'Реквизиты увидит вторая сторона' }),
        ],
        steps: [
          condition('p2_which', 'Курс вписали сами?',
            branch('p2_own', 'Да', all(when('data.p2_rate', 'filled')), convert('p2_convert_own', ref('data.p2_rate'))),
            branch('p2_set', 'Нет', null,
              condition('p2_which_side', 'Покупаем?',
                branch('p2_set_buy', 'Да', buying, market('p2_market_buy', 'Взять курс покупки', `min(${both})`)),
                branch('p2_set_sell', 'Нет', null, market('p2_market_sell', 'Взять курс продажи', `max(${both})`))),
              convert('p2_convert', ref('data.p2_market')))),
          { id: 'p2_calc_fee', kind: 'calc', field: field('p2_commission', 'Наша комиссия', 'money', { currencyField: 'p2_to' }), expr: '{data.p2_total} * {data.p2_fee} / 100' },
          condition('p2_who_pays', 'Что переводит вторая сторона?',
            branch('p2_pays_coins', 'Валюту сделки: мы покупаем', buying,
              { id: 'p2_calc_give', kind: 'calc', field: field('p2_give', 'Отдаём второй стороне', 'money', { currencyField: 'p2_to' }), expr: '{data.p2_total} - {data.p2_commission}' },
              partner('p2_partner_send', 'переводит {{data.p2_sum}} по реквизитам «{{data.p2_details}}», подтверждает оплату и получает {{data.p2_give}}')),
            branch('p2_pays_money', 'Оплату: мы продаём', null,
              { id: 'p2_calc_pay', kind: 'calc', field: field('p2_pay', 'К оплате', 'money', { currencyField: 'p2_to' }), expr: '{data.p2_total} + {data.p2_commission}' },
              partner('p2_partner_pay', 'переводит {{data.p2_pay}} по реквизитам «{{data.p2_details}}» и подтверждает оплату'))),
          task('p2_verify', starter, 'проверяет, что деньги пришли', minutes(15), [
            field('p2_got', 'Деньги', 'list', { ...must, options: [choice('yes', 'Пришли', 'green'), choice('no', 'Не пришли', 'red')] }),
          ], { late: 'lead' }),
          condition('p2_dispute', 'Есть спор?',
            branch('p2_dispute_yes', 'Да', any(when('data.p2_state', 'eq', 'problem'), when('data.p2_got', 'eq', 'no')),
              task('p2_judge', role('lead', 'request'), 'разбирается в споре и решает', hours(1), [
                field('p2_verdict', 'Решение', 'list', { ...must, options: [choice('go', 'Сделка состоялась', 'green'), choice('stop', 'Отменить сделку', 'red')] }), field('p2_reason', 'Почему', 'long', must),
              ]),
              condition('p2_judged', 'Что решил руководитель команды?',
                branch('p2_cancel', 'Отменить', all(when('data.p2_verdict', 'eq', 'stop')), notify('p2_tell_cancel', starter, 'Сделка отменена: {{data.p2_reason}}'), end('p2_end', 'Сделка отменена')),
                branch('p2_go', 'Состоялась', null))),
            branch('p2_dispute_no', 'Нет', null)),
          condition('p2_we_pay', 'Мы покупали?',
            branch('p2_we_pay_yes', 'Да', buying, task('p2_send', starter, 'переводит второй стороне {{data.p2_give}}', minutes(15), [field('p2_sent', 'Чек перевода', 'file')], { late: 'lead' })),
            branch('p2_we_pay_no', 'Нет', null)),
          condition('p2_has_fee', 'Есть комиссия?',
            branch('p2_fee_yes', 'Да', all(when('data.p2_fee', 'gt', 0)), money('p2_income', 'income', category('Комиссия за сделки'), account, ref('data.p2_commission'), 'Сделка с {{data.p2_partner}}')),
            branch('p2_fee_no', 'Нет', null)),
          notify('p2_done', starter, 'Сделка с {{data.p2_partner}} завершена'),
        ],
      };
    },
  },
  {
    key: 'payroll', kind: 'finance', name: 'Выплата зарплат', icon: 'banknote',
    about: 'Ведомость собирается сама, руководители команд и HR проверяют, финансовый директор утверждает.',
    def: ({ role, roleId, account }) => ({
      start: { kind: 'schedule', every: 'month', day: 5, time: '10:00' }, form: [], title: 'Зарплата', teams: null,
      steps: [
        action('pr_create', 'payroll.create', 'Собрать ведомость за месяц', {}),
        parallel('pr_checks',
          // Руководители команд проверяют по очереди, каждый свою команду. Замечание: финансист правит, и руководители смотрят снова.
          branch('pr_teams', 'Команды', null, {
            ...approval('pr_lead', role('lead'), 'проверяет задачи, премии и штрафы своей команды', workdays(1)), mode: 'all', form: [field('pr_lead_note', 'Замечания руководителя команды', 'long')],
            branches: [branch('pr_lead_yes', 'Подтверждено', null), branch('pr_lead_no', 'Отказ', null, task('pr_fix', role('finance'), 'исправляет ведомость по замечанию руководителя команды: {{data.pr_lead_note}}', workdays(1)), back('pr_again', 'pr_lead'))],
          }),
          branch('pr_people', 'Кадры', null, task('pr_hr', role('hr'), 'проверяет ставки, отпуска и новых людей', workdays(1), [field('pr_hr_note', 'Замечания HR', 'long')]))),
        task('pr_count', role('finance'), 'сверяет ведомость и общую сумму', workdays(1), [
          field('pr_total', 'Итоговая сумма', 'money', { ...must, default: ref('step.pr_create.total') }), field('pr_note', 'Комментарий финансиста', 'long'),
        ]),
        { ...approval('pr_approve', role('findir'), 'утверждает выплату зарплат', workdays(1), 'pr_count'), watchers: [roleId('finance')] },
        action('pr_mark', 'payroll.approve', 'Отметить ведомость утверждённой', { payrollId: ref('step.pr_create.payrollId') }),
        task('pr_send', role('finance'), 'отправляет выплаты', workdays(1), [field('pr_doc', 'Документ о выплате', 'file')]),
        action('pr_pay', 'payroll.pay', 'Записать выплату в финансы', { payrollId: ref('step.pr_create.payrollId'), accountId: val(account) }),
      ],
    }),
  },
  {
    key: 'advance', kind: 'finance', name: 'Аванс сотруднику', icon: 'wallet',
    about: 'Сотрудник просит часть зарплаты вперёд. Выплаченное вычтут из ближайшей ведомости, а чего не хватит, перенесут на следующий месяц.',
    def: ({ role, account }) => ({
      start: { kind: 'button' }, title: 'Аванс: {{req.starter}}', teams: null,
      form: [
        field('ad_currency', 'Валюта', 'currency', { hint: 'Пусто: основная' }), field('ad_sum', 'Сколько нужно', 'money', { ...must, currencyField: 'ad_currency' }),
        field('ad_why', 'Для чего', 'long'),
      ],
      steps: [
        approval('ad_lead', role('lead', 'request'), 'решает, можно ли дать аванс', workdays(1)),
        approval('ad_findir', role('findir'), 'утверждает аванс', workdays(1)),
        task('ad_send', role('finance'), 'отправляет деньги', workdays(1), [field('ad_doc', 'Документ о выплате', 'file')]),
        action('ad_pay', 'payroll.advance', 'Записать выплату аванса', { userId: ref('req.starter'), currency: ref('data.ad_currency'), amount: ref('data.ad_sum'), accountId: val(account), comment: ref('data.ad_why') }),
      ],
    }),
  },
  {
    key: 'hiring', kind: 'hr', name: 'Приём на работу', icon: 'user',
    about: 'HR ведёт кандидата от анкеты до доступов. Личные данные видят только HR и администратор.',
    def: ({ base, role }) => ({
      start: { kind: 'button' }, title: 'Приём: {{data.hr_name}}', teams: null,
      form: [
        field('hr_name', 'ФИО', 'text', must), field('hr_phone', 'Телефон', 'phone'), field('hr_docs', 'Документы', 'file'), field('hr_job', 'Должность', 'text', must),
        field('hr_team', 'Команда', 'team', must), field('hr_rate', 'Ставка в месяц', 'money', must), field('hr_date', 'Дата выхода', 'date', must),
        field('hr_role', 'Роль в CRM', 'text', { ...must, pick: 'role' }),
      ],
      steps: [
        approval('hr_lead', { kind: 'lead', of: 'data.hr_team' }, 'берёт человека в свою команду', workdays(1)),
        condition('hr_high', 'Ставка больше 100 000?',
          branch('hr_high_yes', 'Да', all(when('data.hr_rate', 'gt', toMinor(100_000))), approval('hr_findir', role('findir'), 'утверждает ставку', workdays(1))),
          branch('hr_high_no', 'Нет', null)),
        record('hr_card', 'create', base('staff'), 'source', {
          st_name: ref('data.hr_name'), st_status: val('works'), st_job: ref('data.hr_job'), st_team: ref('data.hr_team'), st_hired: ref('data.hr_date'),
          st_rate: ref('data.hr_rate'), st_phone: ref('data.hr_phone'), st_docs: ref('data.hr_docs'),
        }),
        parallel('hr_both',
          branch('hr_papers', 'Документы', null, task('hr_contract', role('hr'), 'оформляет договор', workdays(2), [field('hr_contract_file', 'Договор', 'file')])),
          branch('hr_access', 'Доступы', null,
            action('hr_user', 'user.create', 'Создать вход в CRM', { name: ref('data.hr_name'), roleId: ref('data.hr_role'), teamId: ref('data.hr_team') }),
            record('hr_link', 'update', base('staff'), 'step:hr_card', { st_user: ref('step.hr_user.userId') }))),
        notify('hr_tell', starter, 'Новый сотрудник {{data.hr_name}} готов к работе'),
      ],
    }),
  },
  {
    key: 'dismissal', kind: 'hr', name: 'Увольнение', icon: 'briefcase',
    about: 'Доступы закрываются сразу, строки и задачи сотрудника возвращаются команде. Расчёт система считает сама, а если входа в CRM у человека не было, это делает финансист.',
    def: ({ base, role, roleId, account, category }) => ({
      start: { kind: 'button' }, title: 'Увольнение: {{data.ds_person}}', teams: null,
      form: [field('ds_person', 'Сотрудник', 'link', { ...must, linkBaseId: base('staff') }), field('ds_reason', 'Причина', 'long', must), field('ds_last', 'Последний день', 'date', must)],
      steps: [
        condition('ds_login', 'Есть вход в CRM?',
          // Человек в систему не входил: закрывать нечего, дел его она не знает, и расчёт по ним не посчитать.
          branch('ds_login_no', 'Нет', all(when('data.ds_person.st_user', 'empty')),
            task('ds_hands', role('finance'), 'считает и выплачивает окончательный расчёт: {{data.ds_person}}. Входа в CRM у этого человека нет, поэтому система расчёт не посчитает', workdays(2), [field('ds_given', 'Сколько выплатили', 'money', { ...must, hint: 'Ноль, если платить не за что' })], { watchers: [roleId('hr')] }),
            condition('ds_owed', 'Была выплата?', branch('ds_owed_yes', 'Да', all(when('data.ds_given', 'gt', 0)), money('ds_out', 'expense', category('salary'), account, ref('data.ds_given'), 'Расчёт: {{data.ds_person}}')), branch('ds_owed_no', 'Нет', null))),
          branch('ds_login_yes', 'Да', null,
            parallel('ds_both',
              branch('ds_access', 'Доступы', null, action('ds_block', 'user.block', 'Закрыть вход в CRM', { userId: ref('data.ds_person.st_user') })),
              branch('ds_work', 'Дела', null, task('ds_hand', { kind: 'lead', of: 'data.ds_person.st_team' }, 'передаёт задачи и строки команде', workdays(1), [field('ds_to', 'Кому передано', 'user')], { watchers: [roleId('hr')] }))),
            // Отдельно или вместе с ведомостью: выбирают в настройках финансов.
            action('ds_final', 'payroll.final', 'Посчитать расчёт', { userId: ref('data.ds_person.st_user'), lastDay: ref('data.ds_last') }),
            condition('ds_how', 'Платим отдельно от ведомости?',
              branch('ds_apart', 'Отдельно', all(when('step.ds_final.separate', 'eq', true)),
                task('ds_count', role('finance'), 'сверяет окончательный расчёт', workdays(1), [
                  field('ds_how_much', 'Как посчитала система', 'long', { personal: true, default: ref('step.ds_final.text') }),
                  field('ds_sum', 'Сумма расчёта', 'money', { ...must, default: ref('step.ds_final.total') }),
                ], { watchers: [roleId('hr')] }),
                condition('ds_changed', 'Сумму поправили?',
                  branch('ds_other', 'Да', all(when('data.ds_sum', 'ne', { ref: 'step.ds_final.total' })), task('ds_explain', role('finance'), 'объясняет, почему сумма другая', workdays(1), [field('ds_why', 'Почему сумма отличается от расчёта', 'long', must)])),
                  branch('ds_same', 'Нет', null)),
                { ...approval('ds_approve', role('findir'), 'утверждает расчёт', workdays(1), 'ds_count'), form: [field('ds_check', 'Расчёт системы', 'long', { personal: true, default: ref('step.ds_final.text') })] },
                action('ds_pay', 'payroll.settle', 'Выплатить расчёт', { userId: ref('data.ds_person.st_user'), lastDay: ref('data.ds_last'), amount: ref('data.ds_sum'), accountId: val(account), basis: ref('step.ds_final.basis') })),
              branch('ds_with', 'В ведомости', null)))),
        record('ds_card', 'update', base('staff'), 'ref:data.ds_person', { st_status: val('dismissed'), st_left: ref('data.ds_last') }),
      ],
    }),
  },
  {
    key: 'promotion', kind: 'hr', name: 'Повышение', icon: 'award',
    about: 'Запускается само, когда сотрудник выполнил условия следующего уровня в разделе «Мотивация». Руководитель команды решает, система назначает уровень.',
    def: () => ({
      start: { kind: 'button' }, title: 'Повышение: {{data.pm_user}}, {{data.pm_to}}', teams: null,
      form: [
        field('pm_user', 'Сотрудник', 'user', must), field('pm_from', 'Нынешний уровень', 'text', { pick: 'grade' }), field('pm_to', 'Новый уровень', 'text', { ...must, pick: 'grade' }),
        field('pm_facts', 'Показатели', 'long', { hint: 'Что сотрудник сделал, чтобы получить уровень' }),
      ],
      steps: [
        approval('pm_lead', { kind: 'lead' }, 'решает, повысить ли сотрудника', workdays(3)),
        action('pm_set', 'grade.set', 'Назначить новый уровень', { userId: ref('data.pm_user'), gradeId: ref('data.pm_to'), reason: ref('data.pm_facts') }),
      ],
    }),
  },
  {
    key: 'profile_change', kind: 'hr', name: 'Изменение данных сотрудника', icon: 'id-card',
    about: 'Запускается само, когда сотрудник меняет в личном кабинете то, что подтверждает HR. После согласия система записывает новое в его карточку.',
    def: ({ role }) => ({
      start: { kind: 'button' }, title: 'Изменение данных: {{data.pc_user}}', teams: null,
      form: [
        field('pc_user', 'Сотрудник', 'user', must), field('pc_text', 'Что меняется', 'long', { personal: true, hint: 'Заполняет личный кабинет' }),
        field('pc_files', 'Новые файлы', 'file', { personal: true }),
      ],
      steps: [
        approval('pc_check', role('hr'), 'проверяет новые данные сотрудника', workdays(2)),
        action('pc_apply', 'profile.apply', 'Записать новые данные', {}),
      ],
    }),
  },
];

export function money(id: string, op: MoneyStep['op'], categoryId: string | null, accountId: string | null, amount: Operand, comment: string): MoneyStep {
  return { id, kind: 'money', op, categoryId, accountId, amount, who: null, comment };
}

const watching = (watch: Scope): ProcessGrant => ({ start: true, watch, edit: false });
/** Права на отдельные процессы и базы сверх тех, что даны ролям на виды. */
export const SEED_GRANTS: { role: string; group: 'processes' | 'bases'; key: string; rights: ProcessGrant | BaseGrant }[] = [
  // Джун сам запускает задачу и выбирает сервис из списка.
  { role: 'junior', group: 'processes', key: 'service_tasks', rights: watching('own') },
  { role: 'junior', group: 'bases', key: 'services', rights: { ...NO_BASE, view: 'all' } },
  // Поручение даёт любой, кроме джуна, а видят его участники: тестировщику чужие поручения незачем, хотя за сервисами он следит целиком.
  ...([['tester', 'own'], ['lead', 'team'], ['sales', 'own'], ['finance', 'own'], ['findir', 'all'], ['hr', 'own']] as const).map(([role, watch]) => ({ role, group: 'processes' as const, key: 'assignment', rights: watching(watch) })),
  // Попросить аванс может каждый. Финансисту и финдиректору его открывают права на вид «Финансы».
  ...([['junior', 'own'], ['tester', 'own'], ['lead', 'team'], ['sales', 'own'], ['hr', 'own']] as const).map(([role, watch]) => ({ role, group: 'processes' as const, key: 'advance', rights: watching(watch) })),
  // Руководитель решает о повышении, но сам его не запускает: иначе он повысил бы любого без выполненных условий.
  { role: 'lead', group: 'processes', key: 'promotion', rights: { ...watching('team'), start: false } },
  // Заявку создаёт личный кабинет: запускать её руками незачем.
  { role: 'hr', group: 'processes', key: 'profile_change', rights: { start: false, watch: 'all', edit: true } },
];

const SYSTEM: Access = { userId: '', teamId: null, roles: [{ roleId: '', admin: true, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {} }] };

async function publishSeed(db: Db, id: string): Promise<boolean> {
  const [p] = await db<{ name: string; draft: ProcessDef }[]>`select name, draft from processes where id = ${id} for update`;
  const { def, issues } = checkDef(p.draft, await loadWorld(db, SYSTEM, id));
  if (issues.some((i) => !i.warn)) return false;
  await db`insert into process_versions (process_id, version, name, def) values (${id}, 1, ${p.name}, ${db.json(def as never)})`;
  await db`update processes set published = 1, draft = ${db.json(def as never)} where id = ${id}`;
  await emit(db, 'process_published', { processId: id });
  return true;
}

export async function seedProcesses(db: Db): Promise<void> {
  const [currency] = await db`select value from settings where key = 'currency'`;
  const [account] = await db<{ id: string }[]>`insert into accounts (name, currency) values (${tr('Основной')}, ${(currency?.value as string | null) ?? 'USD'}) returning id`;
  await db`insert into categories (name, kind) values (${tr('Комиссия за сделки')}, 'income')`;

  const byKey = async (table: 'bases' | 'roles' | 'process_kinds' | 'rate_sets' | 'categories') => {
    const list = await db<{ id: string; key: string | null; name: string }[]>`select id, key, name from ${db(table)}`;
    return (key: string): string => {
      const found = list.find((x) => x.key === key || x.name === key || x.name === tr(key));
      if (!found) throw new Error(`Посев процессов: нет «${key}» в ${table}`);
      return found.id;
    };
  };
  const [base, roleId, kind, rateSet, category] = await Promise.all([byKey('bases'), byKey('roles'), byKey('process_kinds'), byKey('rate_sets'), byKey('categories')]);
  const fields = await db<{ id: string; config: { options?: ListOption[] } }[]>`select id, config from fields`;
  const ready = new Map<string, string>();
  const ids: Ids = {
    base, roleId, rateSet, category, account: account.id,
    role: (key, team = 'any') => ({ kind: 'role', roleId: roleId(key), team }),
    process: (key) => ready.get(key)!,
    fieldOptions: (id) => fields.find((f) => f.id === id)?.config.options ?? [],
  };
  for (const seed of SEED_PROCESSES) {
    const s = { ...seed, name: tr(seed.name), about: tr(seed.about), def: trDeep(seed.def(ids)) };
    const [{ id }] = await db<{ id: string }[]>`insert into processes (key, kind_id, name, about, icon, draft)
      values (${s.key}, ${kind(s.kind)}, ${s.name}, ${s.about}, ${s.icon}, ${db.json(s.def as never)}) returning id`;
    ready.set(s.key, id);
    await publishSeed(db, id);
  }

  const targets = { processes: ['process', (key: string) => ready.get(key)!], bases: ['base', base] } as const;
  for (const g of SEED_GRANTS) {
    const [object, idOf] = targets[g.group];
    await db`insert into grants (role_id, object, object_id, rights) values (${roleId(g.role)}, ${object}, ${idOf(g.key)}, ${db.json(g.rights as never)}) on conflict do nothing`;
  }
}

/** Заводит готовый процесс, которому не нужны базы и счета, в системе, которую собрали раньше или из шаблона без него. Возвращает id. */
export async function addSeed(db: Db, key: 'promotion' | 'profile_change', userId: string | null): Promise<string> {
  const s = SEED_PROCESSES.find((p) => p.key === key)!;
  const roles = await db<{ id: string; key: string | null; is_admin: boolean }[]>`select id, key, is_admin from roles order by position`;
  // Роли с таким ключом в системе может не быть: тогда решает администратор.
  const roleId = (k: string) => (roles.find((r) => r.key === k) ?? roles.find((r) => r.is_admin)!).id;
  // В чужой вид не кладём: процесс получил бы права, которые роли выданы на работу этого вида.
  const [kind] = await db<{ id: string }[]>`select id from process_kinds where archived_at is null and (key = ${s.kind} or lower(name) = lower(${tr('Кадры')})) order by (key is not distinct from ${s.kind}) desc limit 1`;
  const kindId = kind?.id ?? (await db<{ id: string }[]>`insert into process_kinds (key, name, icon, color, position) select case when exists (select from process_kinds where key = ${s.kind}) then null else ${s.kind} end, ${tr('Кадры')}, 'users', 'pink', (select coalesce(max(position), -1) + 1 from process_kinds) returning id`)[0].id;
  const [{ id }] = await db<{ id: string }[]>`insert into processes (key, kind_id, name, about, icon, draft, created_by) values (${s.key}, ${kindId}, ${tr(s.name)}, ${tr(s.about)}, ${s.icon}, ${db.json(trDeep(s.def({ roleId, role: (k, team = 'any') => ({ kind: 'role', roleId: roleId(k), team }) } as Ids)) as never)}, ${userId}) returning id`;
  await publishSeed(db, id);
  return id;
}

/**
 * Процессы с системными действиями остаются черновиками, пока нет модуля с этими действиями.
 * Как только он появился, публикуем их при запуске, если черновик никто не трогал.
 */
export async function publishSeeds(sql: Sql): Promise<void> {
  await sql.begin(async (tx) => {
    const list = await tx<{ id: string }[]>`select id from processes where key = any(${SEED_PROCESSES.map((s) => s.key)})
      and published is null and draft_rev = 1 and archived_at is null for update skip locked`;
    for (const p of list) await publishSeed(tx, p.id);
  });
}
