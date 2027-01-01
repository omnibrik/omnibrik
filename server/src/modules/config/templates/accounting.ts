// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Бухгалтерия и любое обслуживание по договору: регулярные работы открываются сами, документы собирают напоминания, счёт за месяц выставляется один раз.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, FormField, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, approval, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { bill, count, onlyFor, untilDay } from '../recipes/orders.ts';
import { byRole, newOne, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, howMany, onDate, tell, withClient } from '../recipes/steps.ts';
import { nextMonth, say, terms } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, ROLES, roles, seen } from './common.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const RULES = 'bases.regular_works';
const WORKS = 'bases.service_works';
const LEFT = [choice('price', 'Дорого', 'gold'), choice('mistake', 'Была ошибка', 'red'), choice('slow', 'Долго отвечали', 'pink'), choice('own', 'Взял своего сотрудника', 'violet'), choice('closed', 'Закрылся', 'slate')];
const served = clients(
  client.contact, client.from, client.agree,
  field('svc_state', 'Обслуживание', 'list', { options: [choice('talk', 'Договариваемся', 'gold'), choice('on', 'На обслуживании', 'green'), choice('pause', 'Пауза', 'blue'), choice('off', 'Ушёл', 'slate')], hint: 'Поставьте «На обслуживании», и система попросит вписать регулярные работы' }),
  field('svc_what', 'Что входит в плату', 'long', { hint: 'Всё остальное делаем за доплату' }), field('svc_fee', 'Плата в месяц', 'money'), field('svc_bill', 'Следующий счёт', 'date', { hint: 'В этот день счёт появится сам, а дата сдвинется на месяц. Счёт вышел с ошибкой? Отмените его в «Оплатах», верните сюда прежний день, и он выставится снова' }),
  field('svc_from', 'День счёта считаем от', 'date', { hint: 'Ставит система, чтобы 31 число не стало 28-м' }), field('svc_until', 'Договор до', 'date'), field('svc_access', 'Доступы клиента', 'secret', { hint: 'Пароли и ключи. Видит только тот, кто ведёт клиента, каждое открытие записывается' }),
  field('svc_why', 'Почему ушёл', 'list', { options: LEFT, showWhen: all(when('svc_state', 'eq', 'off')) }),
);
const rules: FieldDef[] = [
  field('rwk_name', 'Регулярная работа', 'text', { ...must, hint: 'Например, зарплата, отчёт за месяц, проверка копий' }), field('rwk_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('rwk_next', 'Следующий срок', 'date', { ...must, hint: 'Сдвигается сам. Сроки своей страны вы вписываете сами' }),
  field('rwk_months', 'Повторять раз в, месяцев', 'number', { initial: { value: 1 }, hint: '1 каждый месяц, 3 раз в квартал, 12 раз в год' }), field('rwk_days', 'Начинать за, дней', 'number', { initial: { value: 7 } }),
  field('rwk_start', 'Когда начинать', 'formula', { resultType: 'date', expr: 'плюсдней({rwk_next}; 0 - {rwk_days})' }), field('rwk_docs', 'Что нужно от клиента', 'long', { hint: 'Документы или ответы. Пусто, если ничего не нужно' }), field('rwk_check', 'Проверяет управляющий', 'bool'),
  field('rwk_on', 'Действует', 'bool', { initial: { value: true } }), field('rwk_from', 'Срок считаем от', 'date', { hint: 'Ставит система, чтобы 31 число не стало 28-м' }),
];
const works: FieldDef[] = [
  field('swk_name', 'Работа', 'text', must), field('swk_client', 'Клиент', 'link', { linkBaseId: CLIENTS }),
  field('swk_kind', 'Вид работы', 'list', { initial: { value: 'ask' }, options: [choice('plan', 'Регулярная', 'blue'), choice('ask', 'По просьбе клиента', 'teal'), choice('extra', 'Сверх договора', 'orange')] }),
  field('swk_status', 'Статус', 'list', {
    initial: { value: 'plan' }, options: [choice('ask', 'Вопрос клиента', 'violet'), choice('plan', 'Начинаем', 'slate'), choice('docs', 'Ждём документы', 'gold'), choice('do', 'Делаем', 'blue'), choice('check', 'Проверка', 'orange'), choice('done', 'Сдано', 'green'), choice('off', 'Не нужно', 'brown')],
  }),
  field('swk_until', 'Срок', 'date'), field('swk_who', 'Кто делает', 'user', { owner: true, initial: { ref: 'me' } }), field('swk_about', 'Подробности', 'long'), field('swk_need', 'Что нужно от клиента', 'long'), field('swk_docs', 'Документы клиента', 'file', { personal: true }),
  field('swk_check', 'Проверяет управляющий', 'bool'), field('swk_sum', 'Доплата', 'money', { showWhen: all(when('swk_kind', 'eq', 'extra')) }), field('swk_billed', 'Вошло в счёт', 'bool', { hint: 'Ставит процесс «Счёт за месяц», когда доплата попала в счёт. Сами её не меняйте' }), field('swk_month', 'В счёте за', 'date', { hint: 'Ставит тот же процесс. Счёт отменят, и работа войдёт в новый' }),
  field('swk_result', 'Результат', 'file', { personal: true }), field('swk_note', 'Что сделали', 'long'), field('swk_done', 'Когда сдали', 'date'),
];
const bases: Record<string, FieldDef[]> = { clients: served, regular_works: rules, service_works: works, payments: payments(field('svc_month', 'За какой месяц', 'date', { hint: 'Ставит процесс «Счёт за месяц»: по этой дате второй такой же счёт не появится' })) };

/** Клиента ведёт один специалист. Ушёл или ещё не назначен: берёт любой свободный. */
const his: Executor = { kind: 'ref', ref: 'row.@owner', otherwise: byRole('maker') };
const doer: Executor = { kind: 'ref', ref: 'row.swk_who', otherwise: byRole('maker') };
const step = (id: string, status: string, more: Parameters<typeof record>[4] = {}): Step => record(id, 'update', WORKS, 'source', { swk_status: val(status), ...more });

// ——— Вопрос клиента и работа сверх договора: карточка одна и та же, поэтому и шаги одни ———
const QUESTION = 'step:svq_card';
const answers: Executor = { kind: 'ref', ref: 'step.svq_card.swk_who', otherwise: byRole('maker') };
const what = (more: Partial<FormField> = {}): FormField[] => [field('svq_title', 'Что сделать', 'text', { ...must, ...more }), field('svq_until', 'К какому дню', 'date', { ...must, ...more }), field('svq_sum', 'Доплата', 'money', { ...must, ...more })];
const extra: Step[] = [
  condition('svq_look', 'Клиент просил изменить условия?',
    branch('svq_look_yes', 'Да', all(when('data.svq_wish', 'filled')), task('svq_price', answers, 'меняет условия: {{data.svq_title}}. Клиент просит: {{data.svq_wish}}', workdays(1), what().map((f) => ({ ...f, default: ref(`data.${f.id}`) })), { late: 'lead' })), branch('svq_look_no', 'Нет', null)),
  record('svq_offer', 'update', WORKS, QUESTION, { swk_name: ref('data.svq_title'), swk_until: ref('data.svq_until'), swk_sum: ref('data.svq_sum'), swk_kind: val('extra') }),
  ...terms('svq', {
    who: answers, client: 'step.svq_card.swk_client', redo: 'svq_look',
    text: 'Здравствуйте! Эта работа не входит в ежемесячную плату: {{data.svq_title}}. Сделаем до {{data.svq_until}}, доплата {{data.svq_sum}}, она войдёт в счёт за месяц. Согласны?', page: '{{data.svq_title}}. Сделаем до {{data.svq_until}}. Это не входит в ежемесячную плату, доплата {{data.svq_sum}}. Согласны?',
    ask: 'узнаёт, согласен ли клиент на доплату: {{data.svq_title}}. {{data.svq_how}} Ссылка, где клиент ответит сам, лежит в этой заявке', news: 'Клиент ответил про доплату «{{data.svq_title}}»: {{data.svq_said}}',
    yes: [record('svq_go', 'update', WORKS, QUESTION, { swk_status: val('plan') })], no: [record('svq_refused', 'update', WORKS, QUESTION, { swk_status: val('off') })],
  }),
];

/** Клиент взят на обслуживание и отдан тому, кто его ведёт. */
const serve = (row: string, n: 1 | 2 | 3): Step => ({
  ...record(`svn_open${n}`, 'update', CLIENTS, `ref:${row}`, { svc_state: val('on'), svc_what: ref('data.svn_what'), svc_fee: ref('data.svn_fee'), svc_bill: ref('data.svn_bill'), svc_until: ref('data.svn_until') }), owner: { kind: 'ref', ref: 'data.svn_who', otherwise: starter },
} as Step);

const flows = () => ({
  service_new: process({
    group: null, name: 'Клиент на обслуживание', about: 'Договорились о ежемесячной плате: впишите её, день первого счёта и того, кто ведёт клиента. Дальше счета и работы появляются сами.', icon: 'handshake', kind: 'clients',
    def: def({
      title: 'Клиент на обслуживание: {{data.svn_name}}{{data.svn_client}}',
      form: [
        ...whoIs('svn'), field('svn_who', 'Кто ведёт клиента', 'user', must), field('svn_what', 'Что входит в плату', 'long', { hint: 'Всё остальное делаем за доплату' }), field('svn_fee', 'Плата в месяц', 'money', must),
        field('svn_bill', 'Первый счёт', 'date', { ...must, default: ref('today') }), field('svn_until', 'Договор до', 'date', { hint: 'Пусто, если срока нет' }),
      ],
      steps: [
        condition('svn_right', 'Договор ещё действует?', branch('svn_past', 'Нет', all(when('data.svn_until', 'lt', { ref: 'today' })), end('svn_over', 'Этот договор уже закончился. Впишите новый последний день или оставьте поле пустым')), branch('svn_lives', 'Да', null)),
        condition('svn_picked', 'Клиент уже выбран?',
          branch('svn_chosen', 'Да', all(when('data.svn_client', 'filled')), serve('data.svn_client', 3)),
          branch('svn_fresh', 'Нет', null, ...withClient('svn', newOne('svn'), (row, n) => [serve(row, n)]))),
      ],
    }),
  }, bases),
  service_start: process({
    group: null, name: 'Подключить клиента', about: 'Клиент стал «На обслуживании»: специалист по очереди вписывает, что и к какому дню делать каждый месяц. Через месяц управляющий спросит клиента, всё ли устраивает. Вернулся после паузы? Работы уже на месте, и заново их не просят.', icon: 'rocket', kind: 'clients',
    def: def({
      start: { kind: 'row', baseId: CLIENTS, on: 'change', filter: all(when('svc_state', 'eq', 'on')) }, title: 'Подключаем: {{row.cl_name}}',
      steps: [
        record('sva_open', 'update', CLIENTS, 'source', { svc_why: CLEAR }),
        howMany('sva_had', 'Регулярных работ уже есть', RULES, all(when('rwk_client', 'has', { ref: 'step.sva_open.rowId' }), when('rwk_on', 'eq', true))),
        condition('sva_back', 'Работы уже вписаны?', branch('sva_back_yes', 'Да', all(when('data.sva_had', 'gt', 0)), end('sva_known', 'Клиент снова с нами, его работы на месте', 'ok')), branch('sva_back_no', 'Нет', null)),
        task('sva_add', his, 'вписывает регулярные работы для клиента {{row.cl_name}}. Уже добавлено: {{data.sva_count}}', workdays(2), [
          field('sva_said', 'Что дальше', 'list', { ...must, options: [choice('add', 'Добавить работу', 'blue'), choice('done', 'Больше добавлять нечего', 'green')] }),
          field('sva_work', 'Регулярная работа', 'text', { ...onlyFor('sva_said', 'add'), hint: 'Например, зарплата, отчёт за месяц, проверка копий' }), field('sva_next', 'Ближайший срок', 'date', onlyFor('sva_said', 'add')),
          field('sva_months', 'Повторять раз в, месяцев', 'number', { ...onlyFor('sva_said', 'add'), default: val(1), hint: '1 каждый месяц, 3 раз в квартал, 12 раз в год' }), field('sva_days', 'Начинать за, дней', 'number', { ...onlyFor('sva_said', 'add'), default: val(7) }),
          field('sva_docs', 'Что нужно от клиента', 'long', { showWhen: all(when('sva_said', 'eq', 'add')), hint: 'Документы или ответы. Пусто, если ничего не нужно' }), field('sva_check', 'Проверяет управляющий', 'bool', { showWhen: all(when('sva_said', 'eq', 'add')) }),
        ], { late: 'lead' }),
        condition('sva_what', 'Добавить работу?',
          branch('sva_yes', 'Да', all(when('data.sva_said', 'eq', 'add')),
            { ...record('sva_rule', 'create', RULES, 'source', { rwk_name: ref('data.sva_work'), rwk_client: ref('step.sva_open.rowId'), rwk_next: ref('data.sva_next'), rwk_months: ref('data.sva_months'), rwk_days: ref('data.sva_days'), rwk_docs: ref('data.sva_docs'), rwk_check: ref('data.sva_check'), rwk_on: val(true) }), owner: his } as Step,
            count('sva_count', 'Сколько работ добавлено', 'number', { expr: '{data.sva_count} + 1' }), back('sva_again', 'sva_add')),
          branch('sva_no', 'Нет', null)),
        { id: 'sva_month', kind: 'wait', mode: 'time', due: { n: 30, unit: 'day' }, until: null, filter: all() },
        condition('sva_still', 'Клиент ещё с нами?', branch('sva_gone', 'Нет', all(when('row.svc_state', 'ne', 'on')), end('sva_stop', 'Клиент больше не на обслуживании', 'ok')), branch('sva_here', 'Да', null)),
        task('sva_call', role('owner'), 'звонит клиенту через месяц после начала и спрашивает, всё ли устраивает: {{row.cl_name}}', workdays(3), [field('sva_heard', 'Что сказал клиент', 'long')]),
      ],
    }),
  }, bases),
  service_plan: process({
    group: 'tasks', gain: 'Ни одна работа по договору не забыта: она сама появляется у специалиста за несколько дней до срока, каждый месяц, квартал или год.',
    name: 'Пора начинать регулярную работу', about: 'За несколько дней до срока работа сама появляется у того, кто ведёт клиента, а срок в списке сдвигается на следующий. Клиент на паузе: новых работ не будет.', icon: 'repeat', kind: 'jobs',
    def: def({
      start: { kind: 'date', baseId: RULES, field: 'rwk_start', shift: { n: 0, unit: 'day', dir: 'after' }, time: '08:00', missed: true, filter: all(when('rwk_on', 'eq', true)) }, title: 'Пора начинать: {{row.rwk_name}}, {{row.rwk_client}}',
      steps: [
        ...nextMonth('svp', { date: 'row.rwk_next', from: 'row.rwk_from', months: 'row.rwk_months', past: true }),
        // Срок сдвигается раньше, чем появится работа: второй раз за один месяц она не откроется.
        { ...record('svp_move', 'update', RULES, 'source', { rwk_next: ref('data.svp_next'), rwk_from: ref('data.svp_from') }), owner: { kind: 'ref', ref: 'row.rwk_client.@owner', otherwise: byRole('maker') } } as Step,
        condition('svp_live', 'Клиент на обслуживании?', branch('svp_off', 'Нет', all(when('row.rwk_client.svc_state', 'ne', 'on')), end('svp_stop', 'Клиент сейчас не на обслуживании', 'ok')), branch('svp_on', 'Да', null)),
        { ...record('svp_work', 'create', WORKS, 'source', {
          swk_name: { expr: 'текст({row.rwk_name}; ", "; месяц({data.svp_at}))' }, swk_client: ref('row.rwk_client'), swk_kind: val('plan'), swk_status: val('plan'), swk_until: ref('data.svp_at'), swk_need: ref('row.rwk_docs'), swk_check: ref('row.rwk_check'),
        }), owner: { kind: 'ref', ref: 'row.rwk_client.@owner', otherwise: byRole('maker') } } as Step,
      ],
    }),
  }, bases),
  service_work: process({
    group: 'tasks', gain: 'Документы собирают напоминания, а не вы: клиент получает точный список, а специалист видит, где горит срок.',
    name: 'Собрать документы и сдать', about: 'Клиенту уходит список, что прислать, и напоминания, пока не хватает хоть чего-то. Потом специалист делает работу к сроку, управляющий проверяет важное, а клиент получает результат.', icon: 'clipboard-check', kind: 'jobs',
    def: def({
      start: { kind: 'row', baseId: WORKS, on: 'change', filter: all(when('swk_status', 'eq', 'plan')) }, title: '{{row.swk_name}}: {{row.swk_client}}',
      steps: [
        condition('svw_need', 'Что-то нужно от клиента?',
          branch('svw_need_yes', 'Да', all(when('row.swk_need', 'filled')),
            step('svw_docs', 'docs'),
            say('svw', 'row.swk_client', 'Здравствуйте! Чтобы сделать «{{row.swk_name}}» к {{row.swk_until}}, нам нужно от вас: {{row.swk_need}}. Пришлите, пожалуйста, ответом на это сообщение. Чего-то нет или непонятно? Напишите, поможем.'),
            task('svw_ask', role('helper'), 'собирает у клиента документы: {{row.swk_client}}, {{row.swk_name}} к {{row.swk_until}}. Нужно: {{row.swk_need}}. {{data.svw_how}}', workdays(3), [
              field('svw_said', 'Всё пришло?', 'list', { ...must, options: [choice('all', 'Всё есть', 'green'), choice('part', 'Ещё ждём', 'gold')] }), field('svw_files', 'Что прислали', 'file', { personal: true }),
              field('svw_miss', 'Чего не хватает', 'long', { ...onlyFor('svw_said', 'part'), default: ref('row.swk_need') }), field('svw_day', 'Когда напомнить', 'date', { ...onlyFor('svw_said', 'part'), default: { expr: 'плюсдней(сегодня(); 2)' } }),
            ], { late: 'lead' }),
            condition('svw_got', 'Всё пришло?',
              branch('svw_part', 'Нет', all(when('data.svw_said', 'eq', 'part')),
                step('svw_left', 'docs', { swk_need: ref('data.svw_miss'), swk_docs: ref('data.svw_files') }),
                count('svw_edge', 'За два дня до срока', 'date', { expr: 'плюсдней({row.swk_until}; -2)' }),
                condition('svw_risk', 'Срок уже близко?', branch('svw_risk_yes', 'Да', all(when('data.svw_day', 'gte', { ref: 'data.svw_edge' })), notify('svw_warn', doer, 'Срок под угрозой: {{row.swk_name}}, {{row.swk_client}}. Клиент не прислал: {{row.swk_need}}'), notify('svw_boss', role('owner'), 'Срок под угрозой: {{row.swk_name}}, {{row.swk_client}}. Клиент не прислал: {{row.swk_need}}')), branch('svw_risk_no', 'Нет', null)),
                untilDay('svw_wait', 'data.svw_day'),
                condition('svw_alive', 'Работа ещё нужна?', branch('svw_off', 'Нет', any(when('row.swk_status', 'eq', 'off'), when('row.swk_status', 'eq', 'done')), end('svw_cancel', 'Работа больше не нужна', 'ok')), branch('svw_on', 'Да', null, back('svw_more', 'svw_say')))),
              branch('svw_full', 'Да', null, record('svw_save', 'update', WORKS, 'source', { swk_need: CLEAR, swk_docs: ref('data.svw_files') })))),
          branch('svw_need_no', 'Нет', null)),
        step('svw_doing', 'do'),
        { ...task('svw_do', doer, 'делает: {{row.swk_name}}, {{row.swk_client}}, срок {{row.swk_until}}. {{row.swk_about}}', workdays(3), [
          field('svw_state', 'Что с работой', 'list', { ...must, options: [choice('ready', 'Готово', 'green'), choice('need', 'Не хватает документов', 'gold'), choice('off', 'Больше не нужно', 'slate')] }), field('svw_note', 'Что сделали', 'long', { ...onlyFor('svw_state', 'ready'), hint: 'Этот текст прочитает клиент' }),
          field('svw_file', 'Результат', 'file', { personal: true, showWhen: all(when('svw_state', 'eq', 'ready')) }), field('svw_docs_more', 'Чего не хватает', 'long', onlyFor('svw_state', 'need')),
        ], { late: 'lead' }), due: { ref: 'row.swk_until' } } as Step,
        condition('svw_end', 'Что с работой?',
          branch('svw_need_more', 'Не хватает документов', all(when('data.svw_state', 'eq', 'need')), record('svw_need_set', 'update', WORKS, 'source', { swk_need: ref('data.svw_docs_more') }), back('svw_collect', 'svw_need')),
          branch('svw_drop', 'Больше не нужно', all(when('data.svw_state', 'eq', 'off')), step('svw_dropped', 'off'), end('svw_dropped_end', 'Работа больше не нужна', 'ok')),
          branch('svw_ready', 'Готово', null)),
        condition('svw_check', 'Проверяет управляющий?', branch('svw_check_yes', 'Да', all(when('row.swk_check', 'eq', true)), step('svw_checking', 'check'), approval('svw_ok', role('owner'), 'проверяет перед сдачей: {{row.swk_name}}, {{row.swk_client}}', workdays(1), 'svw_doing')), branch('svw_check_no', 'Нет', null)),
        step('svw_done', 'done', { swk_done: ref('today'), swk_note: ref('data.svw_note'), swk_result: ref('data.svw_file') }),
        { ...tell('svw_tell', 'row.swk_client', 'Здравствуйте! Готово: {{row.swk_name}}. {{data.svw_note}} От вас больше ничего не нужно.', task('svw_send', role('helper'), 'отправляет результат клиенту: {{row.swk_client}}, {{row.swk_name}}. {{data.svw_note}}', workdays(1))), files: ['data.svw_file'] } as Step,
      ],
    }),
  }, bases),
  service_ask: process({
    group: 'support', gain: 'Просьбы клиентов не теряются в личных чатах, а лишняя работа оплачивается.',
    name: 'Вопрос или просьба клиента', about: 'Клиент пишет по ссылке, и вопрос попадает тому, кто его ведёт: на ответ один рабочий день. Просит то, что не входит в договор? Клиент сначала соглашается с доплатой.', icon: 'message-circle', kind: 'support',
    def: def({
      start: { kind: 'link' }, title: 'Вопрос: {{data.svq_name}}', form: [field('svq_name', 'Как вас зовут или название компании', 'text', must), field('svq_phone', 'Телефон', 'phone', { ...must, hint: 'Тот, по которому мы с вами связываемся' }), field('svq_ask', 'Что случилось или что нужно', 'long', must), field('svq_file', 'Файл', 'file')],
      steps: [
        { id: 'svq_who', kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', filter: all(when('cl_phone', 'eq', { ref: 'data.svq_phone' })), set: [] },
        { ...record('svq_card', 'create', WORKS, 'source', { swk_name: { expr: 'текст("Вопрос: "; {data.svq_name})' }, swk_about: ref('data.svq_ask'), swk_docs: ref('data.svq_file'), swk_status: val('ask'), swk_kind: val('ask') }), owner: { kind: 'ref', ref: 'step.svq_who.@owner', otherwise: byRole('maker') } } as Step,
        ...withClient('svq', { name: 'data.svq_name', phone: 'data.svq_phone' }, (row, n) => [
          // Клиента отдаём тому, кто отвечает: иначе карточку и телефон он не откроет.
          record(`svq_link${n}`, 'update', WORKS, QUESTION, { swk_client: ref(row) }), { ...record(`svq_his${n}`, 'update', CLIENTS, `ref:${row}`, {}), owner: answers } as Step,
        ]),
        task('svq_do', answers, 'отвечает клиенту: {{data.svq_name}}, {{data.svq_phone}}. {{data.svq_ask}}', { n: 8, unit: 'hour', work: true }, [
          field('svq_kind', 'Что с вопросом', 'list', { ...must, options: [choice('answer', 'Ответ готов', 'green'), choice('work', 'Сделаем, это входит в плату', 'blue'), choice('extra', 'Сделаем за доплату', 'orange')] }), field('svq_answer', 'Ответ', 'long', { ...onlyFor('svq_kind', 'answer'), hint: 'Этот текст получит клиент' }),
          ...what().map(({ required: _, ...f }): FormField => { const rule = all(when('svq_kind', f.id === 'svq_sum' ? 'eq' : 'in', f.id === 'svq_sum' ? 'extra' : ['work', 'extra'])); return { ...f, showWhen: rule, requiredWhen: rule }; }),
        ], { late: 'lead' }),
        condition('svq_way', 'Что с вопросом?',
          branch('svq_way1', 'Ответ готов', all(when('data.svq_kind', 'eq', 'answer')),
            tell('svq_reply', 'step.svq_card.swk_client', '{{data.svq_answer}}\n\nЕсли вопрос остался, просто ответьте на это сообщение.', task('svq_ring', answers, 'отвечает клиенту сам: {{data.svq_name}}, {{data.svq_phone}}. {{data.svq_answer}}', workdays(1))),
            record('svq_done', 'update', WORKS, QUESTION, { swk_status: val('done'), swk_note: ref('data.svq_answer'), swk_done: ref('today') })),
          branch('svq_way2', 'Сделаем, это входит в плату', all(when('data.svq_kind', 'eq', 'work')), record('svq_work', 'update', WORKS, QUESTION, { swk_name: ref('data.svq_title'), swk_until: ref('data.svq_until'), swk_status: val('plan') })),
          branch('svq_way3', 'Сделаем за доплату', null, ...extra)),
      ],
    }),
  }, bases),
  service_extra: process({
    group: null, name: 'Работа за доплату', about: 'Клиент попросил по телефону то, что не входит в плату. Впишите цену: сначала согласие клиента, потом работа, а доплата сама войдёт в счёт за месяц.', icon: 'flag', kind: 'sales',
    def: def({
      title: 'За доплату: {{data.svq_title}}, {{data.svq_client}}', form: [field('svq_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), ...what(), field('svq_ask', 'Подробности', 'long')],
      steps: [
        { ...record('svq_card', 'create', WORKS, 'source', { swk_name: ref('data.svq_title'), swk_client: ref('data.svq_client'), swk_about: ref('data.svq_ask'), swk_status: val('ask'), swk_kind: val('extra') }), owner: { kind: 'ref', ref: 'data.svq_client.@owner', otherwise: starter } } as Step,
        ...extra,
      ],
    }),
  }, bases),
  service_bill: process({
    group: 'money', gain: 'Счета уходят в свой день, а работа за доплату попадает в счёт ровно один раз.',
    name: 'Счёт за месяц', about: 'В день счёта система складывает плату за месяц и сданные работы за доплату, которых ещё не было ни в одном счёте. Счёт появляется в «Оплатах», клиент получает сообщение, дата сдвигается на месяц.', icon: 'receipt', kind: 'payments',
    def: def({
      start: { kind: 'date', baseId: CLIENTS, field: 'svc_bill', shift: { n: 0, unit: 'day', dir: 'after' }, time: '09:00', missed: true, filter: all(when('svc_state', 'in', ['on', 'pause'])) }, title: 'Счёт за месяц: {{row.cl_name}}',
      steps: [
        ...nextMonth('svb', { date: 'row.svc_bill', from: 'row.svc_from', past: true }), record('svb_move', 'update', CLIENTS, 'source', { svc_bill: ref('data.svb_next'), svc_from: ref('data.svb_from') }),
        condition('svb_pause', 'Обслуживание на паузе?', branch('svb_pause_yes', 'Да', all(when('row.svc_state', 'eq', 'pause')), end('svb_rest', 'Пауза, счёта нет', 'ok')), branch('svb_pause_no', 'Нет', null)),
        howMany('svb_same', 'Счетов за этот месяц', PAYMENTS, all(when('pm_client', 'has', { ref: 'step.svb_move.rowId' }), when('svc_month', 'eq', { ref: 'data.svb_at' }), when('pm_status', 'ne', 'cancel'))),
        condition('svb_twice', 'Такой счёт уже есть?', branch('svb_twice_yes', 'Да', all(when('data.svb_same', 'gt', 0)), notify('svb_known', role('owner'), 'Второй счёт за {{data.svb_at}} не выставлен, он уже есть: {{row.cl_name}}'), end('svb_stop', 'Счёт за этот месяц уже есть', 'ok')), branch('svb_twice_no', 'Нет', null)),
        {
          id: 'svb_each', kind: 'each', title: 'Работы за доплату', baseId: WORKS, order: 'old', limit: 200, sum: 'step.svb_each.swk_sum',
          filter: all(when('swk_client', 'has', { ref: 'step.svb_move.rowId' }), when('swk_kind', 'eq', 'extra'), when('swk_status', 'eq', 'done'), when('swk_billed', 'eq', false), when('swk_sum', 'gt', 0)),
          branches: [branch('svb_one', 'Каждая работа', null, record('svb_mark', 'update', WORKS, 'step:svb_each', { swk_billed: val(true), swk_month: ref('data.svb_at') }))],
        } as Step,
        count('svb_extra', 'Доплаты', 'money', { expr: '{step.svb_each.@sum} + 0' }), count('svb_total', 'Всего к оплате', 'money', { expr: '{row.svc_fee} + {data.svb_extra}' }),
        condition('svb_some', 'Есть за что платить?', branch('svb_none', 'Нет', all(when('data.svb_total', 'lte', 0)), end('svb_zero', 'В этом месяце платить не за что', 'ok')), branch('svb_yes', 'Да', null)),
        bill('svb_card', { what: { expr: 'текст("Обслуживание, "; месяц({data.svb_at}); если({data.svb_extra} > 0; " и работы за доплату"; ""))' }, client: 'step.svb_move.rowId', sum: 'data.svb_total', days: 5, more: { svc_month: ref('data.svb_at') } }),
        tell('svb_say', null, 'Здравствуйте! Счёт за обслуживание: {{data.svb_total}}, из них работы за доплату: {{data.svb_extra}}. Оплатить нужно до {{step.svb_card.pm_until}}. Есть вопросы? Ответьте на это сообщение.', task('svb_send', role('helper'), 'отправляет клиенту счёт за месяц: {{row.cl_name}}, {{data.svb_total}} до {{step.svb_card.pm_until}}', workdays(1))),
      ],
    }),
  }, bases),
  service_undo: process({
    group: null, name: 'Счёт за месяц отменили', about: 'Работы за доплату, которые вошли в отменённый счёт, снова ждут: они попадут в следующий, и эти деньги не потеряются.', icon: 'rotate-ccw', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: PAYMENTS, on: 'change', filter: all(when('pm_status', 'eq', 'cancel'), when('svc_month', 'filled'), when('pm_client', 'filled')) }, title: 'Счёт отменили: {{row.pm_what}}',
      steps: [
        // Счёт оплатили частями и отменили только остаток: работы в нём уже оплачены.
        howMany('svu_paid', 'Оплачено по этому счёту', PAYMENTS, all(when('pm_client', 'has', { ref: 'row.pm_client' }), when('svc_month', 'eq', { ref: 'row.svc_month' }), when('pm_status', 'ne', 'cancel'))),
        condition('svu_all', 'Отменили весь счёт?', branch('svu_part', 'Нет', all(when('data.svu_paid', 'gt', 0))), branch('svu_whole', 'Да', null,
          { ...record('svu_free', 'update', WORKS, 'filter', { swk_billed: val(false), swk_month: CLEAR }), filter: all(when('swk_client', 'has', { ref: 'row.pm_client' }), when('swk_billed', 'eq', true), when('swk_month', 'eq', { ref: 'row.svc_month' })) } as Step)),
      ],
    }),
  }, bases),
  service_end: process({
    group: 'papers', gain: 'Цена растёт вместе с объёмом работы, а договор не заканчивается внезапно.',
    name: 'Продлить обслуживание', about: 'Заранее, до конца договора, управляющий решает: продлить, поднять плату или попрощаться. Клиент уходит: причина записана, новых работ и счетов не будет.', icon: 'bell', kind: 'clients',
    asks: { days: { name: 'За сколько дней до конца договора решать', at: 'start.shift.n', max: 180 } },
    def: onDate('sve', {
      base: CLIENTS, field: 'svc_until', shift: { n: 30, unit: 'day', dir: 'before' }, open: [when('svc_state', 'in', ['on', 'pause'])], title: 'Договор заканчивается: {{row.cl_name}}', who: role('owner'), ask: 'продлевает договор: {{row.cl_name}}, действует до {{row.svc_until}}, плата в месяц {{row.svc_fee}}', due: workdays(5), question: ['Что решили', 'Что решили?'],
      next: { id: 'next', label: 'Продлили', color: 'green', day: 'Договор до', form: [field('sve_fee', 'Плата в месяц', 'money', { ...must, default: ref('row.svc_fee'), hint: 'Работы стало больше? Самое время поднять цену' })], set: { svc_fee: ref('data.sve_fee') } },
      ends: [{ id: 'off', label: 'Клиент уходит', color: 'red', form: [field('sve_why', 'Почему уходит', 'list', { ...must, options: LEFT })], set: { svc_state: val('off'), svc_why: ref('data.sve_why') } }],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: 'helper', carry: ['svc_month'] }), bases, 'payment_in', 'payment_remind', 'payment_late', 'payment_some', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start = (...ids: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ids.map((x) => `processes.${x}`) });
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const alive = is('swk_status', 'in', ['ask', 'plan', 'docs', 'do', 'check']);
const paying = only(is('svc_state', 'eq', 'on'));

export const accounting: Builtin = {
  id: 'accounting', icon: 'repeat', name: 'Бухгалтерия и обслуживание по договору',
  about: 'Для всех, кому клиенты платят каждый месяц. Работы открываются сами за несколько дней до срока, документы у клиента просит система, счёт за месяц выставляется в свой день, а работа за доплату не остаётся бесплатной.',
  group: 'service', words: 'бухгалтер бухгалтерские аутсорсинг абонентское обслуживание сопровождение ежемесячно айти поддержка сисадмин системный администратор кадровый учёт охрана ведение соцсетей',
  fits: ['Бухгалтер на стороне', 'ИТ-поддержка компаний', 'Кадры и зарплата на обслуживании', 'Ведение соцсетей и рекламы помесячно', 'Обслуживание техники и зданий', 'Охрана по договору'],
  lacks: 'Сроков отчётов и налогов вашей страны система не знает: вы вписываете их один раз, дальше она напоминает. Отчёты она не сдаёт и с бухгалтерскими программами не обменивается.', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Работы по специалистам', about: 'Сколько работ каждый сдал за 30 дней, сколько из них за доплату и на какую сумму', roles: ['owner'], config: report('base', WORKS, { view: 'rating', compare: 'prev', period: period('days30', 'swk_done'), filter: only(is('swk_status', 'eq', 'done')), groups: [by('swk_who')], measures: [amount('n', 'Сдано работ'), amount('extra', 'За доплату', only(is('swk_kind', 'eq', 'extra'))), calc('sum', 'На сумму', 'sum', 'swk_sum')] }) },
        { name: 'Сколько платят каждый месяц', about: 'Ежемесячная плата по клиентам на обслуживании: на что вы можете рассчитывать', roles: ['owner'], config: report('base', CLIENTS, { view: 'table', period: period('all'), filter: paying, groups: [by('cl_name')], limit: 50, measures: [calc('fee', 'Плата в месяц', 'sum', 'svc_fee')] }) },
        { name: 'Кто просит сверх договора', about: 'Работы за доплату по клиентам за год: кому пора поднять ежемесячную плату', roles: ['owner'], config: report('base', WORKS, { view: 'table', period: period('year', 'swk_done'), filter: only(is('swk_kind', 'eq', 'extra'), is('swk_status', 'eq', 'done')), groups: [by('swk_client')], limit: 30, measures: [amount('n', 'Работ'), calc('sum', 'На сумму', 'sum', 'swk_sum')] }) },
        { name: 'Почему уходят с обслуживания', about: 'Причины, по которым клиенты ушли, за всё время', roles: ['owner'], config: report('base', CLIENTS, { view: 'shares', period: period('all'), filter: only(is('svc_state', 'eq', 'off')), groups: [by('svc_why')], measures: [amount('n', 'Клиентов', undefined, 'down')] }) },
        ...seen(['owner'], 'paid', 'debts'),
      ],
      sections: [
        {
          name: 'Мои работы и сроки', icon: 'clipboard-check', roles: ['maker'],
          blocks: [tasks, start('service_extra'), rows('board', 'Работы по статусам', WORKS, 'board', 'swk_status', ['swk_name', 'swk_client', 'swk_until'], only(alive)), rows('rules', 'Что делаем регулярно', RULES, 'table', null, ['rwk_name', 'rwk_client', 'rwk_next', 'rwk_months', 'rwk_docs'], only(is('rwk_on', 'eq', true)))],
        },
        {
          name: 'Документы и счета клиентов', icon: 'folder-open', roles: ['helper'],
          blocks: [
            tasks, { id: 'late', kind: 'base', width: 'half', title: 'Не заплатили вовремя', baseId: PAYMENTS, view: 'table', field: null, columns: ['pm_client', 'pm_sum', 'pm_until'], filter: only(is('pm_status', 'eq', 'late')) },
            rows('docs', 'Ждём документы от клиентов', WORKS, 'table', null, ['swk_client', 'swk_name', 'swk_need', 'swk_until'], only(is('swk_status', 'eq', 'docs'))), rows('wait', 'Ждём оплату', PAYMENTS, 'table', null, ['pm_client', 'pm_what', 'pm_sum', 'pm_until'], only(is('pm_status', 'eq', 'wait'))),
          ],
        },
        {
          name: 'Обслуживание сегодня', icon: 'target', roles: ['owner'],
          blocks: [
            show('fee', 'third', 'Платят каждый месяц', report('base', CLIENTS, { view: 'number', period: period('all'), filter: paying, measures: [calc('sum', 'Плата в месяц', 'sum', 'svc_fee')] })),
            show('income', 'third', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] })),
            show('count', 'third', 'Клиентов на обслуживании', report('base', CLIENTS, { view: 'number', period: period('all'), filter: paying, measures: [amount('n', 'Клиентов')] })), tasks, start('service_new', 'service_extra'),
            rows('burn', 'Сдать за неделю и что опоздало', WORKS, 'table', null, ['swk_name', 'swk_client', 'swk_who', 'swk_until', 'swk_status'], { match: 'all', items: [alive, any(is('swk_until', 'soon', 7), when('swk_until', 'lt', { ref: 'today' }))] }), rows('people', 'Клиенты', CLIENTS, 'table', null, ['cl_name', 'svc_state', '@owner', 'svc_fee', 'svc_bill', 'svc_until'], only(is('svc_state', 'in', ['talk', 'on', 'pause']))),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('clients', 'jobs', 'support', 'sales', 'payments'),
      roles: { maker: { ...ROLES.maker, about: 'Ведёт своих клиентов: делает работу к сроку и отвечает на вопросы' }, helper: { ...ROLES.helper, about: 'Собирает документы у клиентов, отправляет счета и напоминает об оплате' }, ...roles('owner') },
      bases: {
        ...CORE.bases, clients: clientBase(served, 'Кого обслуживаете, сколько он платит в месяц и до какого дня договор'), regular_works: { ...base('Регулярные работы', 'repeat', 'Что и к какому дню делать каждый месяц, квартал или год', rules), views: calendar('rwk_next') },
        service_works: { ...base('Работы по договорам', 'clipboard-check', 'Что сейчас в работе, чего не хватает и к какому дню сдать', works), views: { ...board('swk_status'), ...calendar('swk_until') } }, payments: paymentBase(bases.payments),
      },
      inbox: INBOX, processes: flows(),
      rights: {
        // Специалист видит только своих клиентов, их доступы и вопросы. Сколько клиент платит фирме, ему не видно.
        maker: { ...v.rights('maker'), inbox: 'own', caps: ['personal'], bases: { clients: { ...own, create: false, reveal: 'own', hidden: ['svc_fee', 'svc_bill', 'svc_from'] }, regular_works: own, service_works: { ...own, readonly: ['swk_billed', 'swk_month'] } }, kinds: { jobs: run('own'), support: run('own'), sales: run('own'), clients: run('own') } },
        helper: { ...v.rights('helper'), inbox: 'all', bases: { clients: { ...work, hidden: ['svc_access', 'svc_fee'] }, regular_works: look, service_works: { ...work, readonly: ['swk_billed', 'swk_month'], hidden: ['swk_docs', 'swk_result'] }, payments: { ...work, readonly: ['pm_booked'] } }, kinds: { jobs: run('own'), support: run('own'), payments: run('own') } },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports', 'personal'],
          bases: { clients: keep, regular_works: keep, service_works: keep, payments: keep, staff: look }, kinds: { clients: lead, jobs: lead, support: lead, sales: lead, payments: lead },
        },
      },
    };
  },
};
