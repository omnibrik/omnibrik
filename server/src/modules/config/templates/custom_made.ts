// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Мебель, кухни, окна, двери на заказ: замер, расчёт, предоплата, изготовление, монтаж, остаток и гарантия. Цех видит размеры и срок, но не телефон и не цену.
import type { FieldDef } from '@crm/shared/fields';
import type { Operand, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { newSlot } from '@crm/shared/slots';
import { all, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { anew, arrange, bill, cash, count, dropPay, offer, onlyFor, orderByHand, orderByLink, owes, REFUSED, selfRow, settle, settleForm, someone, toPay, type NewOrder, type Visit } from '../recipes/orders.ts';
import { board, unless, weekly } from '../recipes/steps.ts';
import { reply } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, ROLES, roles, seen } from './common.ts';
import { owe } from './front.ts';
import { base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';

const ORDERS = 'bases.made_orders';
/** Время выезда: замер короткий, монтаж занимает полдня. Мастер один на оба, поэтому накладки между ними тоже не будет. */
const visitAt = (minutes: number, by = 'mko_who'): Partial<FieldDef> => ({ slot: { ...newSlot(), by, minutes, step: 30, hours: [{ days: [1, 2, 3, 4, 5, 6], from: '08:00', to: '20:00' }], ahead: 120 } });
const orders: FieldDef[] = [
  field('mko_name', 'Заказ', 'text', { ...must, hint: 'Кухня, окно в спальню, входная дверь' }), field('mko_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('mko_place', 'Адрес', 'text'), field('mko_phone', 'Телефон на месте', 'phone'),
  field('mko_status', 'Статус', 'list', {
    initial: { value: 'visit' },
    options: [
      choice('visit', 'Замер', 'slate'), choice('count', 'Считаем', 'violet'), choice('sent', 'Ждём ответа', 'gold'), choice('pay', 'Ждём предоплату', 'orange'), choice('check', 'Проверяем размеры', 'brown'), choice('make', 'Изготовление', 'blue'), choice('ready', 'Готов', 'teal'), choice('fit', 'Монтаж', 'pink'),
      choice('done', 'Закрыт', 'green'), choice('fix', 'По гарантии', 'cyan'), choice('lost', 'Отказ', 'red'),
    ],
  }),
  field('mko_manager', 'Кто ведёт', 'user'), field('mko_who', 'Кто едет', 'user', { owner: true, hint: 'Мастер, который едет на замер или монтаж. Он и видит заказ' }), field('mko_measure', 'Замер', 'datetime', visitAt(60)), field('mko_fit', 'Монтаж', 'datetime', visitAt(240)),
  field('mko_size', 'Размеры, материал, цвет', 'long'), field('mko_files', 'Фото и чертёж', 'file'), field('mko_sum', 'Цена', 'money'), field('mko_offer', 'Расчёт', 'file'), field('mko_contract', 'Договор', 'file'), field('mko_prepay', 'Предоплата', 'money'),
  field('mko_paid', 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: 'mko_pay', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field('mko_left', 'Осталось получить', 'formula', { resultType: 'money', expr: '{mko_sum} - {mko_paid}' }),
  field('mko_until', 'Обещали к', 'date', { hint: 'К этому дню заказ должен стоять у клиента' }), field('mko_proof', 'Фото готовой работы', 'file'), field('mko_months', 'Гарантия, месяцев', 'number', { initial: { value: 12 } }), field('mko_warranty', 'Гарантия до', 'date', { hint: 'Ставит процесс, когда заказ сдан' }),
  field('mko_fixes', 'Обращений по гарантии', 'number', { hint: 'Считает процесс «Гарантия»' }), field('mko_gwho', 'Кто едет по гарантии', 'user', { hint: 'Это может быть и другой мастер' }), field('mko_gat', 'Выезд по гарантии', 'datetime', visitAt(60, 'mko_gwho')), field('mko_why', 'Почему отказались', 'list', { options: REFUSED, showWhen: all(when('mko_status', 'eq', 'lost')) }),
];
const bases: Record<string, FieldDef[]> = { clients: clients(client.address, client.from), made_orders: orders, payments: payments(field('mko_pay', 'Заказ на изготовление', 'link', { linkBaseId: ORDERS })) };

const his = someone('row.mko_manager', 'manager');
/** Клиент передумал: открытые задачи по заказу снимаются, и закрытый заказ сам не оживёт. then: кому об этом сказать. */
const alive = (id: string, steps: Step[], then: Step[] = []): Step => unless(`${id}_alive`, 'Клиент отказался', all(when('mko_status', 'eq', 'lost')), steps, { then: [...then, end(`${id}_over`, 'Клиент отказался')] });
const status = (id: string, value: string, more: Record<string, Operand> = {}) => record(id, 'update', ORDERS, 'source', { mko_status: val(value), ...more });
const intake = (id: string, manager?: Operand): Omit<NewOrder, 'title'> => ({
  base: ORDERS, ask: [field(`${id}_what`, 'Что нужно сделать', 'text', { ...must, hint: 'Кухня, шкаф, окно, дверь' }), field(`${id}_place`, 'Адрес', 'text', must), field(`${id}_size`, 'Размеры и пожелания, если знаете', 'long')],
  set: ({ client, phone }) => ({ mko_name: ref(`data.${id}_what`), mko_client: ref(client), mko_phone: ref(phone), mko_place: ref(`data.${id}_place`), mko_size: ref(`data.${id}_size`), mko_status: val('visit'), ...(manager ? { mko_manager: manager } : {}) }),
});
/** Общее у замера и монтажа: база, мастер, отказ. */
const trip = { base: ORDERS, who: 'mko_who', lost: (why: Operand) => ({ mko_status: val('lost'), mko_why: why }) } satisfies Partial<Visit>;
const fitting = { base: ORDERS, at: 'mko_fit' };
/** Без согласия клиента цех не начинает. Он отвечает по ссылке или говорит менеджеру. Цены в тексте нет намеренно: историю заявки потом открывает и цех. */
const confirm: Step[] = [
  ...reply('mmk_ok', {
    who: his, client: 'row.mko_client', text: 'Здравствуйте! Проверьте, пожалуйста, заказ перед изготовлением: {{row.mko_name}}. {{row.mko_size}}. Всё верно? Ответьте на это сообщение: потом поменять размеры будет нельзя.',
    page: 'Проверьте заказ: {{row.mko_name}}. {{row.mko_size}}. После согласия запускаем в работу, и поменять размеры будет нельзя',
    ask: 'проверяет размеры вместе с клиентом: {{row.mko_name}}. {{row.mko_size}}. {{data.mmk_ok_how}} Ссылка, где он ответит сам, лежит в этой заявке', news: 'Клиент проверил размеры: {{row.mko_name}}. {{data.mmk_ok_said}}',
    options: [choice('yes', 'Всё верно', 'green'), { ...choice('fix', 'Нужно исправить', 'gold'), form: [field('mmk_ok_fix', 'Что исправить', 'long', must)] }],
  }),
  condition('mmk_sure', 'Размеры верны?',
    branch('mmk_sure_no', 'Нет', all(when('data.mmk_ok_said', 'eq', 'fix')),
      task('mmk_edit', his, 'исправляет размеры по замечанию клиента: {{row.mko_name}}. {{data.mmk_ok_fix}}', workdays(1), [field('mmk_size', 'Размеры, материал, цвет', 'long', { ...must, default: ref('row.mko_size') })], { late: 'lead' }), record('mmk_save', 'update', ORDERS, 'source', { mko_size: ref('data.mmk_size') }), back('mmk_check', 'mmk_ok_say')),
    branch('mmk_sure_yes', 'Да', null)),
];
const flows = () => ({
  made_link: process({
    group: null, name: 'Заявка на изделие', about: 'Клиент пишет по ссылке, что ему нужно, и заказ сразу появляется на доске. Ответить нужно за рабочий час.', icon: 'inbox', kind: 'sales', def: orderByLink('mln', { ...intake('mln'), title: 'Заявка: {{data.mln_what}}, {{data.mln_name}}' }),
  }, bases),
  made_new: process({
    group: null, name: 'Новый заказ на изделие', about: 'Позвонили или пришли в салон: впишите, что нужно, и система проведёт заказ от замера до монтажа. Постоянный клиент второй раз не заводится.', icon: 'shopping-cart', kind: 'sales', def: orderByHand('mnw', { ...intake('mnw', ref('req.starter')), title: 'Новый заказ: {{data.mnw_what}}' }),
  }, bases),
  made_deal: process({
    group: 'sales', gain: 'Каждый расчёт доходит до ответа: клиенту звонят, пока он не согласится или не откажется.',
    name: 'Замер и расчёт', about: 'Начинается сам, когда появился заказ. Менеджер договаривается о замере, мастер привозит размеры, клиент получает расчёт. Согласен: заказ ждёт предоплату.', icon: 'clipboard-check', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: ORDERS, on: 'create', filter: all(when('mko_status', 'eq', 'visit')) }, title: 'Заказ: {{row.mko_name}}',
      steps: [alive('mdl', [
        ...arrange('mdl', {
          ...trip, at: 'mko_measure', desk: his, client: 'row.mko_client', action: 'договаривается о замере: {{row.mko_name}}, {{row.mko_place}}, {{row.mko_phone}}. {{row.mko_size}}', go: 'Договорились о замере', when: 'Когда замер', set: { mko_manager: ref('step.mdl_ask.@by') },
          more: [{ id: 'skip', label: 'Замер не нужен, размеры есть', color: 'teal', set: { mko_manager: ref('step.mdl_ask.@by') } }], news: 'Вам замер {{data.mdl_at}}: {{row.mko_name}}, {{row.mko_place}}',
          remind: 'Здравствуйте! Напоминаем: приедем на замер {{row.mko_measure}}, {{row.mko_place}}. Если планы изменились, ответьте на это сообщение.', call: 'напоминает клиенту о замере: {{row.mko_measure}}, {{row.mko_place}}, {{row.mko_phone}}',
        }),
        condition('mdl_visit', 'Едем на замер?', branch('mdl_visit_no', 'Нет', all(when('data.mdl_said', 'eq', 'skip'))), branch('mdl_visit_yes', 'Да', null,
          task('mdl_measure', someone('row.mko_who', 'master'), 'едет на замер: {{row.mko_name}}, {{row.mko_place}}, {{row.mko_measure}}, {{row.mko_phone}}', workdays(1), [
            field('mdl_done', 'Как прошёл замер', 'list', { ...must, options: [choice('ok', 'Замер сделан', 'green'), choice('move', 'Не получилось, договориться снова', 'gold')] }),
            field('mdl_size', 'Размеры, материал, цвет', 'long', { ...onlyFor('mdl_done', 'ok'), default: ref('row.mko_size') }), field('mdl_files', 'Фото и чертёж', 'file', { showWhen: all(when('mdl_done', 'eq', 'ok')) }),
          ], { late: 'lead', due: { ref: 'data.mdl_late' }, view: ['row.mko_size'] }),
          condition('mdl_seen', 'Замер сделан?', branch('mdl_seen_no', 'Нет', all(when('data.mdl_done', 'eq', 'move')), ...anew('mdl', 'move', { base: ORDERS, at: 'mko_measure' })), branch('mdl_seen_yes', 'Да', null, record('mdl_card', 'update', ORDERS, 'source', { mko_size: ref('data.mdl_size'), mko_files: ref('data.mdl_files') }))))),
        ...offer('mof', {
          base: ORDERS, desk: his, client: 'row.mko_client', status: 'mko_status', sum: 'mko_sum', file: 'mko_offer', why: 'mko_why', form: ['Цена заказа', 'Расчёт'], due: workdays(1), action: 'считает цену: {{row.mko_name}}. {{row.mko_size}}',
          text: 'Здравствуйте! Посчитали ваш заказ «{{row.mko_name}}»: {{data.mof_sum}}. Посмотрите, пожалуйста, и напишите, что решили. Если сумма не подходит, подскажем, на чём можно сэкономить.', send: 'отправляет расчёт клиенту: {{row.mko_name}}, {{row.mko_phone}}',
          ask: 'узнаёт, что решил клиент: {{row.mko_name}}, {{row.mko_phone}}',
          agreed: [
            task('mdl_sign', his, 'оформляет заказ: {{row.mko_name}}', workdays(1), [
              field('mdl_until', 'К какому дню обещаем', 'date', must), field('mdl_prepay', 'Предоплата', 'money', { hint: 'Пусто, если её нет' }), field('mdl_months', 'Гарантия, месяцев', 'number', { ...must, default: ref('row.mko_months') }), field('mdl_doc', 'Договор', 'file'),
            ], { late: 'lead' }),
            status('mdl_pay', 'pay', { mko_until: ref('data.mdl_until'), mko_prepay: ref('data.mdl_prepay'), mko_months: ref('data.mdl_months'), mko_contract: ref('data.mdl_doc') }),
          ],
        }),
      ])],
    }),
  }, bases),
  made_make: process({
    group: 'quality', gain: 'В цех попадают только оплаченные заказы с размерами, которые подтвердил клиент.',
    name: 'Предоплата и изготовление', about: 'Дожидается предоплаты, клиент проверяет размеры по ссылке или по телефону, и только тогда заказ получает цех. Не успевают: клиента предупреждают заранее.', icon: 'package', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: ORDERS, on: 'change', filter: all(when('mko_status', 'eq', 'pay')) }, title: 'Изготовление: {{row.mko_name}}',
      steps: [alive('mmk', [
        condition('mmk_money', 'Есть предоплата?',
          branch('mmk_money_yes', 'Да', all(when('row.mko_prepay', 'gt', 0)),
            status('mmk_self', 'pay'), bill('mmk_bill', { what: { expr: 'текст("Предоплата: "; {row.mko_name})' }, client: 'row.mko_client', sum: 'row.mko_prepay', more: { mko_pay: ref('step.mmk_self.rowId') } }),
            { id: 'mmk_wait', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('pm_status', 'in', ['paid', 'cancel'])), baseId: PAYMENTS, target: 'step:mmk_bill', rows: 'all', within: null },
            { id: 'mmk_came', kind: 'record', op: 'find', baseId: PAYMENTS, target: 'filter', filter: all(when('mko_pay', 'has', { ref: 'step.mmk_self.rowId' }), when('pm_status', 'eq', 'cancel')), set: [] },
            condition('mmk_off', 'Предоплату отменили?', branch('mmk_off_yes', 'Да', all(when('step.mmk_came.rowId', 'filled')),
              task('mmk_think', his, 'решает, что с заказом: предоплаты не будет. {{row.mko_name}}', workdays(1), [field('mmk_plan', 'Что решили', 'list', { ...must, options: [choice('go', 'Делаем без предоплаты', 'green'), choice('off', 'Отказ', 'red')] })], { late: 'lead' }),
              condition('mmk_still', 'Делаем без предоплаты?', branch('mmk_still_no', 'Нет', all(when('data.mmk_plan', 'eq', 'off')), status('mmk_lost', 'lost'), end('mmk_stop', 'Предоплату отменили')), branch('mmk_still_yes', 'Да', null))), branch('mmk_off_no', 'Нет', null))),
          branch('mmk_money_no', 'Нет', null)),
        status('mmk_sizes', 'check'), ...confirm,
      ]), status('mmk_go', 'make'), alive('mmq', [
        count('mmk_due', 'Цеху закончить до', 'date', { expr: 'плюсдней({row.mko_until}; -2)' }),
        task('mmk_do', role('shopfloor'), 'изготавливает: {{row.mko_name}}. {{row.mko_size}}. Закончить до {{data.mmk_due}}', workdays(5), [
          field('mmk_said', 'Заказ готов?', 'list', { ...must, options: [choice('ready', 'Готов', 'green'), choice('late', 'Не успеваем', 'red')] }), field('mmk_photo', 'Фото', 'file', { showWhen: all(when('mmk_said', 'eq', 'ready')) }),
          field('mmk_day', 'Когда будет готов', 'date', onlyFor('mmk_said', 'late')), field('mmk_why', 'Почему задержка', 'text', onlyFor('mmk_said', 'late')),
        ], { late: 'lead', due: { ref: 'data.mmk_due' }, view: ['row.mko_size', 'row.mko_files', 'row.mko_until'] }),
        condition('mmk_what', 'Заказ готов?',
          branch('mmk_late', 'Нет', all(when('data.mmk_said', 'eq', 'late')),
            task('mmk_warn', his, 'предупреждает клиента о новом сроке: {{row.mko_name}}. Цех закончит {{data.mmk_day}}. Причина: {{data.mmk_why}}', { n: 4, unit: 'hour', work: true }, [field('mmk_until', 'К какому дню обещаем теперь', 'date', must)], { late: 'lead' }),
            record('mmk_move', 'update', ORDERS, 'source', { mko_until: ref('data.mmk_until') }), back('mmk_again', 'mmk_due_step')),
          branch('mmk_ready', 'Да', null, status('mmk_done', 'ready', { mko_proof: ref('data.mmk_photo') }))),
      ], [notify('mmk_halt', role('shopfloor'), 'Не делаем, клиент отказался: {{row.mko_name}}')])],
    }),
  }, bases),
  made_fit: process({
    group: 'quality', gain: 'Монтаж сделан, и остаток не забыли: его берут на месте или ставят в долг со сроком.',
    name: 'Монтаж и остаток оплаты', about: 'Заказ готов: менеджер договаривается о дне, клиенту напоминают, мастер ставит, фотографирует и отмечает оплату. Замечания возвращают заказ к менеджеру, гарантия считается с этого дня.', icon: 'wrench', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: ORDERS, on: 'change', filter: all(when('mko_status', 'eq', 'ready')) }, title: 'Монтаж: {{row.mko_name}}, {{row.mko_place}}',
      steps: [alive('mft', [
        ...arrange('mft', {
          ...trip, at: 'mko_fit', desk: his, client: 'row.mko_client', due: workdays(1), action: 'договаривается о монтаже: {{row.mko_name}}, {{row.mko_place}}, {{row.mko_phone}}', go: 'Договорились о монтаже', when: 'Когда монтаж', set: { mko_status: val('fit') },
          more: [{ id: 'self', label: 'Заберут сами', color: 'teal', set: { mko_who: ref('step.mft_ask.@by'), mko_fit: CLEAR } }], news: 'Вам монтаж {{data.mft_at}}: {{row.mko_name}}, {{row.mko_place}}',
          remind: 'Здравствуйте! Напоминаем: приедем на монтаж {{row.mko_fit}}, {{row.mko_place}}. Подготовьте, пожалуйста, место. Если планы изменились, ответьте на это сообщение.', call: 'напоминает клиенту о монтаже: {{row.mko_fit}}, {{row.mko_place}}, {{row.mko_phone}}',
          silent: 'Заказ готов, а до клиента не дозвониться: {{row.mko_name}}, {{row.mko_phone}}',
        }),
        owes('mfp', 'row.mko_left'), ...toPay('mfp', 'row.mko_left'),
        task('mft_do', someone('row.mko_who', 'master'), 'ставит или отдаёт заказ: {{row.mko_name}}, {{row.mko_place}}, {{row.mko_phone}}, {{row.mko_fit}}. {{data.mfp_word}} {{data.mfp_topay}}', workdays(1), [
          field('mft_done', 'Как прошло', 'list', { ...must, options: [choice('ok', 'Готово, клиент принял', 'green'), choice('fix', 'Есть замечания', 'red'), choice('move', 'Не получилось, договориться снова', 'gold')] }),
          field('mft_photo', 'Фото готовой работы', 'file', onlyFor('mft_done', 'ok')), field('mft_claim', 'Что исправить', 'long', onlyFor('mft_done', 'fix')),
          ...settleForm('mfp', 'row.mko_left', { only: when('mft_done', 'eq', 'ok'), firm: true, day: { expr: 'плюсдней(сегодня(); 3)' }, hint: 'Взяли меньше? Впишите, сколько есть: остальное станет долгом с вашим сроком' }),
        ], { late: 'lead', due: { ref: 'data.mft_late' }, view: ['row.mko_size', 'row.mko_files', 'row.mko_left'] }),
        condition('mft_what_now', 'Клиент принял работу?',
          branch('mft_fix', 'Есть замечания', all(when('data.mft_done', 'eq', 'fix')), task('mft_plan', his, 'решает, как исправить: {{data.mft_claim}}. {{row.mko_name}}, {{row.mko_phone}}', workdays(1), [field('mft_plan_note', 'Что решили', 'long', must)], { late: 'lead' }), ...anew('mft', 'redo', fitting)),
          branch('mft_move', 'Не получилось', all(when('data.mft_done', 'eq', 'move')), ...anew('mft', 'move', fitting)),
          branch('mft_ok', 'Да', null, status('mft_close', 'done', { mko_proof: ref('data.mft_photo'), mko_warranty: { expr: 'если({row.mko_months} > 0; плюсмесяцев(сегодня(); {row.mko_months}))' } }))),
        ...settle('mfp', { base: ORDERS, target: 'source', order: 'step.mft_close.rowId', sum: 'mko_sum', worth: 'row.mko_sum', link: 'mko_pay', what: { expr: 'текст("Остаток: "; {row.mko_name})' }, client: 'row.mko_client', firm: ['manager', 'owner'] }),
      ])],
    }),
  }, bases),
  made_off: process({
    group: null, name: 'Клиент отказался от заказа', about: 'Поставили «Отказ» на любом шаге: назначенный выезд снимается, и мастер об этом узнаёт, неоплаченный счёт больше не ждут. Предоплату уже взяли? Менеджер решает, сколько вернуть.', icon: 'circle-x', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: ORDERS, on: 'change', filter: all(when('mko_status', 'eq', 'lost')) }, title: 'Отказ: {{row.mko_name}}',
      steps: [
        selfRow('mff_self', ORDERS),
        condition('mff_trip', 'Мастер ждёт этот выезд?',
          branch('mff_fit', 'Да, монтаж', all(when('row.mko_who', 'filled'), when('row.mko_fit', 'gte', { ref: 'today' })), notify('mff_news', { kind: 'ref', ref: 'row.mko_who' }, 'Монтаж отменили: {{row.mko_name}}, {{row.mko_fit}}'), record('mff_free', 'update', ORDERS, 'source', { mko_fit: CLEAR })),
          branch('mff_measure', 'Да, замер', all(when('row.mko_who', 'filled'), when('row.mko_measure', 'gte', { ref: 'today' })), notify('mff_tell', { kind: 'ref', ref: 'row.mko_who' }, 'Замер отменили: {{row.mko_name}}, {{row.mko_measure}}'), record('mff_empty', 'update', ORDERS, 'source', { mko_measure: CLEAR })),
          branch('mff_none', 'Нет', null)),
        ...dropPay('mff', { order: 'step.mff_self.rowId', link: 'mko_pay', who: his, ask: 'решает, вернуть ли деньги клиенту: {{row.mko_name}}, заплатили {{data.mff_paid}}', comment: 'Возврат: {{row.mko_name}}' }),
      ],
    }),
  }, bases),
  made_warranty: process({
    group: 'support', gain: 'Обращение по гарантии не теряется в переписке: у него есть мастер, день и фото.',
    name: 'Гарантия', about: 'Клиент пожаловался на готовый заказ: видно, действует ли гарантия, мастер едет в назначенный день и прикладывает фото. Счёт обращений остаётся в заказе.', icon: 'shield', kind: 'support',
    def: def({
      title: 'Гарантия: {{data.mwr_order}}', form: [field('mwr_order', 'Заказ', 'link', { ...must, linkBaseId: ORDERS, where: all(when('mko_status', 'eq', 'done')) }), field('mwr_what', 'Что не так', 'long', must), field('mwr_photo', 'Фото', 'file')],
      steps: [
        { ...record('mwr_open', 'update', ORDERS, 'ref:data.mwr_order', { mko_status: val('fix') }), set: [{ fieldId: 'mko_status', value: val('fix') }, { fieldId: 'mko_fixes', op: 'add', value: val(1) }] },
        unless('mwr_alive', 'Обращение закрыли', all(when('mko_status', 'ne', 'fix')), [
        ...arrange('mwr', {
          base: ORDERS, of: 'data.mwr_order', who: 'mko_gwho', at: 'mko_gat', desk: starter, client: 'data.mwr_order.mko_client', due: workdays(1), action: 'договаривается о выезде по гарантии: {{data.mwr_order}}, {{data.mwr_order.mko_phone}}. {{data.mwr_what}}. Гарантия до {{data.mwr_order.mko_warranty}}',
          go: 'Договорились о выезде', when: 'Когда приедем', set: {}, lost: () => ({ mko_status: val('done') }), silent: 'Клиент просил приехать по гарантии и не отвечает: {{data.mwr_order}}, {{data.mwr_order.mko_phone}}', news: 'Вам выезд по гарантии {{data.mwr_at}}: {{data.mwr_order}}, {{data.mwr_order.mko_place}}',
          remind: 'Здравствуйте! Напоминаем: приедем {{data.mwr_order.mko_gat}}, {{data.mwr_order.mko_place}}. Если планы изменились, ответьте на это сообщение.', call: 'напоминает клиенту о выезде: {{data.mwr_order.mko_gat}}, {{data.mwr_order.mko_place}}, {{data.mwr_order.mko_phone}}',
        }),
        task('mwr_do', someone('data.mwr_order.mko_gwho', 'master'), 'исправляет: {{data.mwr_what}}. {{data.mwr_order}}, {{data.mwr_order.mko_place}}, {{data.mwr_order.mko_phone}}, {{data.mwr_order.mko_gat}}', workdays(1), [
          field('mwr_done', 'Как прошло', 'list', { ...must, options: [choice('ok', 'Исправлено', 'green'), choice('move', 'Нужно приехать ещё раз', 'gold')] }), field('mwr_proof', 'Фото после исправления', 'file', onlyFor('mwr_done', 'ok')),
          field('mwr_sum', 'Взяли с клиента', 'money', { showWhen: all(when('mwr_done', 'eq', 'ok')), hint: 'Пусто, если всё по гарантии' }),
        ], { late: 'lead', due: { ref: 'data.mwr_late' }, view: ['data.mwr_order', 'data.mwr_what', 'data.mwr_photo'] }),
        condition('mwr_fixed', 'Исправлено?', branch('mwr_once', 'Нет', all(when('data.mwr_done', 'eq', 'move')), ...anew('mwr', 'move', { base: ORDERS, at: 'mko_gat', of: 'data.mwr_order' })), branch('mwr_close', 'Да', null)),
        condition('mwr_paid', 'Клиент заплатил?', branch('mwr_paid_yes', 'Да', all(when('data.mwr_sum', 'gt', 0)), cash('mwr_cash', { what: { expr: 'текст("Ремонт после гарантии: "; {data.mwr_order.mko_name})' }, client: 'data.mwr_order.mko_client', sum: 'data.mwr_sum' })), branch('mwr_paid_no', 'Нет', null)),
        notify('mwr_news', starter, 'Исправили: {{data.mwr_order}}'), record('mwr_card', 'update', ORDERS, 'ref:data.mwr_order', { mko_status: val('done') }),
        ], { baseId: ORDERS, target: 'ref:data.mwr_order', then: [end('mwr_over', 'Обращение закрыли', 'ok')] }),
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes(), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start = (...ids: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ids.map((x) => `processes.${x}`) });
const rows = (id: string, title: string, view: 'table' | 'board' | 'calendar', by: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId: ORDERS, view, field: by, columns, filter });

export const customMade: Builtin = {
  id: 'custom_made', icon: 'package', name: 'Мебель, кухни, окна и двери на заказ',
  about: 'Заказ идёт по прямой: замер, расчёт, предоплата, изготовление, монтаж, остаток. Ни один расчёт не остаётся без звонка, а цех получает только размеры, которые подтвердил клиент. Гарантия и обращения по ней остаются в заказе.',
  group: 'craft', words: 'мебельщик шкаф купе гардероб столешница остекление балкон потолок натяжной жалюзи шторы лестница перила вывеска памятник ворота забор ателье пошив типография цех производство столярка сварка изготовление',
  fits: ['Кухни и шкафы на заказ', 'Окна и балконы', 'Двери и перегородки', 'Натяжные потолки', 'Жалюзи и шторы', 'Лестницы, ворота, навесы', 'Вывески', 'Ателье и пошив'],
  lacks: 'Чертежей, раскроя и расчёта цены по размерам здесь нет: расчёт прикладывают файлом. Учёт материалов добавит шаблон «Склад». Деньги, которые мастер взял на монтаже, сразу считаются доходом: передал ли он их вам, проверяете вы. Согласие по ссылке не заменяет подпись там, где её требует закон вашей страны.', later: ['telegram', 'mail', 'site'],
  parts() {
    const v = views({
      reports: [
        ...seen(['owner', 'manager'], 'debts'), ...seen(['owner'], 'paid'),
        { name: 'Почему не заказали изделие', about: 'Причины отказа за последние 90 дней: дорого, долго или выбрали других', roles: ['owner', 'manager'], config: report('base', ORDERS, { view: 'shares', period: period('days90'), filter: only(is('mko_status', 'eq', 'lost')), groups: [by('mko_why')], measures: [amount('n', 'Заказов', undefined, 'down')] }) },
        { name: 'Замеры и монтажи по мастерам', about: 'Сколько заказов сдал каждый, на какую сумму и по скольким потом обратились', roles: ['owner'], config: report('base', ORDERS, { view: 'table', period: period('year'), filter: only(is('mko_status', 'in', ['done', 'fix'])), groups: [by('mko_who')], limit: 30, measures: [amount('n', 'Заказов'), calc('sum', 'На сумму', 'sum', 'mko_sum'), calc('fixes', 'Обращений по гарантии', 'sum', 'mko_fixes', undefined, 'down')] }) },
      ],
      sections: [
        {
          name: 'Заказы на изготовление', icon: 'package', roles: ['manager'],
          blocks: [
            tasks, start('made_new', 'made_warranty'), rows('board', 'Заказы', 'board', 'mko_status', ['mko_name', 'mko_client', 'mko_sum', 'mko_until']), weekly(rows('measures', 'Замеры', 'calendar', 'mko_measure', ['mko_name', 'mko_place', 'mko_who'])), weekly(rows('fits', 'Монтажи', 'calendar', 'mko_fit', ['mko_name', 'mko_place', 'mko_who'])), rows('repairs', 'Выезды по гарантии', 'calendar', 'mko_gat', ['mko_name', 'mko_place', 'mko_gwho']), owe,
          ],
        },
        { name: 'Мои замеры и монтажи', icon: 'map-pin', roles: ['master'], blocks: [tasks, weekly(rows('fits', 'Монтажи', 'calendar', 'mko_fit', ['mko_name', 'mko_place', 'mko_phone'])), weekly(rows('measures', 'Замеры', 'calendar', 'mko_measure', ['mko_name', 'mko_place', 'mko_phone']))] },
        { name: 'Цех сейчас', icon: 'wrench', roles: ['shopfloor'], blocks: [tasks, rows('work', 'Что изготовить', 'table', null, ['mko_name', 'mko_size', 'mko_until'], only(is('mko_status', 'eq', 'make'))), rows('dates', 'Сроки', 'calendar', 'mko_until', ['mko_name', 'mko_status'], only(is('mko_status', 'in', ['make', 'ready', 'fit'])))] },
        {
          name: 'Изделия в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            show('income', 'third', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] })),
            show('new', 'third', 'Новых заказов за месяц', report('base', ORDERS, { view: 'number', compare: 'prev', period: period('month'), measures: [amount('n', 'Заказов')] })),
            show('left', 'third', 'Осталось получить', report('base', ORDERS, { view: 'number', period: period('all'), filter: only(is('mko_status', 'in', ['pay', 'check', 'make', 'ready', 'fit', 'done'])), measures: [calc('sum', 'Осталось', 'sum', 'mko_left')] })),
            rows('late', 'Опаздываем', 'table', null, ['mko_name', 'mko_client', 'mko_until', 'mko_status', 'mko_manager'], only(is('mko_status', 'in', ['pay', 'check', 'make', 'ready', 'fit']), is('mko_until', 'lt', { ref: 'today' }))), rows('board', 'Все заказы', 'board', 'mko_status', ['mko_name', 'mko_client', 'mko_sum', 'mko_until']), tasks,
            text('begin', '# С чего начать\n- **Люди.** Роль «Мастер» получает тот, кто ездит на замер и монтаж, роль «Цех» тот, кто изготавливает.\n- **Ссылка.** Адрес формы для заявок лежит в процессе «Заявка на изделие», его можно поставить в профиль и на сайт.\n- **Гарантия.** Обычно она 12 месяцев. Другой срок впишите, когда оформляете заказ.\n- **Деньги.** Пришла оплата? Менеджер ставит «Оплачено» в списке «Кто ещё не заплатил», и доход запишется сам, а оплаченный заказ пойдёт дальше.'),
          ],
        },
      ],
    });
    /** Мастеру нужны адрес, размеры и сколько получить на месте, цеху только размеры и срок. */
    const prices = ['mko_client', 'mko_sum', 'mko_offer', 'mko_contract', 'mko_prepay', 'mko_paid', 'mko_why'];
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service', 'refunds') }, kinds: kinds('sales', 'jobs', 'support', 'payments'), inbox: INBOX, processes: flows(),
      roles: { ...roles('manager', 'owner'), master: { ...ROLES.master, about: 'Ездит на замеры и монтаж' }, shopfloor: { name: 'Цех', color: 'violet', about: 'Изготавливает заказы по подтверждённым размерам', hireable: true } },
      bases: {
        ...CORE.bases, clients: clientBase(bases.clients, 'Кто заказывает и как с ним связаться'), payments: paymentBase(bases.payments),
        made_orders: { ...base('Заказы на изготовление', 'package', 'Каждый заказ от замера до гарантии', orders), views: { ...board('mko_status'), sroki: { name: 'Сроки', type: 'calendar', config: { sort: [], columns: [], dateField: 'mko_until' } }, montazh: { name: 'Монтажи', type: 'calendar', config: { sort: [], columns: [], dateField: 'mko_fit' } } } },
      },
      rights: {
        manager: { ...v.rights('manager'), inbox: 'all', kinds: { sales: run('all'), jobs: run('all'), support: run('all'), payments: run('own') }, bases: { clients: work, made_orders: work, payments: { ...work, readonly: ['pm_booked'] } } },
        master: { ...v.rights('master'), bases: { made_orders: { ...look, view: 'own', hidden: [...prices, 'mko_left'] } } },
        shopfloor: { ...v.rights('shopfloor'), bases: { made_orders: { ...look, hidden: [...prices, 'mko_left', 'mko_phone', 'mko_place', 'mko_fixes'] } } },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'reports', 'personal', 'payroll_prepare', 'payroll_approve'], kinds: { sales: lead, jobs: lead, support: lead, payments: lead },
          bases: { clients: keep, made_orders: keep, payments: keep, staff: look },
        },
      },
    };
  },
};
