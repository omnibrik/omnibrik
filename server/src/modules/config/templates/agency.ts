// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Агентство, студия, разработка: заявка, смета и согласие клиента, оплата частями, задачи, работа сверх договорённости, сдача.
// Базы «Клиенты» и «Проекты» и процесс «Задача по проекту» вышли в версии 1.3.0: их адреса, поля и варианты списков прежние.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, FormField, Operand, ProcessDef, Ref, Step } from '@crm/shared/process';
import { by, calc, count, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, approval, branch, choice, type CLEAR, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { callOff, moneyRecipes } from '../recipes/money.ts';
import { bill, onlyFor, REFUSED, someone } from '../recipes/orders.ts';
import { aboutUs, aboutUsSet, byRole, calling, callMe, newOne, whoIs } from '../recipes/pipeline.ts';
import { leadBase, LEADS, leads } from '../recipes/sales.ts';
import { count as compute, hiddenFrom, onDate, tell, unless, withClient } from '../recipes/steps.ts';
import { firstPay, howToPay, price, reply, right, split, terms } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, PAYMENTS, payments, roles, ROLES, seen } from './common.ts';
import { base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';

export const PROJECTS = 'bases.projects';
const agClients = clients(client.contact, field('ag_state', 'На каком этапе', 'list', { options: [choice('talks', 'Переговоры', 'gold'), choice('works', 'Работаем', 'green'), choice('past', 'Завершили', 'slate')] }), client.from, client.last, client.agree);
/** Проекты общие с процессом «Запуск проекта» из каталога. */
export const agProjects: FieldDef[] = [
  field('ap_name', 'Проект', 'text', must), field('ap_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('ap_manager', 'Ведёт', 'user'), field('ap_budget', 'Бюджет', 'money'), field('ap_until', 'Сдать до', 'date'),
  field('ap_status', 'Статус', 'list', { options: [choice('plan', 'Готовим', 'slate'), choice('work', 'В работе', 'blue'), choice('review', 'На согласовании', 'gold'), choice('done', 'Сдан', 'green'), choice('cancel', 'Отменён', 'red')] }),
  field('ap_files', 'Файлы', 'file'),
];
export const projectBase = (list: FieldDef[] = agProjects) => ({ ...base('Проекты', 'briefcase', 'Что делаем, для кого и к какому сроку', list), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'ap_status' } }, sroki: { name: 'Сроки', type: 'calendar', config: { sort: [], columns: [], dateField: 'ap_until' } } } });
const projects: FieldDef[] = [
  ...agProjects, field('apx_ask', 'О чём договорились', 'long', { hint: 'Что входит в проект. Всё остальное это доп. работа' }), field('apx_offer', 'Смета и договор', 'file'),
  field('apx_extra', 'Доп. работы на сумму', 'money', { hint: 'Складывает процесс «Работа сверх договорённости». Сами не меняйте' }), field('apx_total', 'Всего по проекту', 'formula', { resultType: 'money', expr: '{ap_budget} + {apx_extra}' }),
  field('apx_paid', 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: 'agp_project', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field('apx_left', 'Осталось получить', 'formula', { resultType: 'money', expr: '{apx_total} - {apx_paid}' }),
  field('apx_gave', 'Вернули клиенту', 'money', { showWhen: all(when('ap_status', 'eq', 'cancel')), hint: 'Ставит процесс «Проект отменён»' }),
];
/** Цена доп. работы попадёт в «Оплаты», где её видят все, кому они открыты. Поэтому здесь её прячут только от специалиста. */
const PRICE = hiddenFrom('maker', 'manager', 'owner');
const MONEY = ['ap_budget', 'apx_offer', 'apx_extra', 'apx_total', 'apx_paid', 'apx_left', 'apx_gave'];
const requests: FieldDef[] = [...leads, field('agl_client', 'Карточка клиента', 'link', { linkBaseId: CLIENTS }), field('agl_sum', 'Сколько стоит', 'money'), field('agl_offer', 'Смета', 'file')];
const bases: Record<string, FieldDef[]> = { clients: agClients, projects, leads: requests, payments: payments(field('agp_project', 'Проект', 'link', { linkBaseId: PROJECTS })) };

const project = field('project', 'Проект', 'link', { ...must, linkBaseId: PROJECTS });
/** В работе: сданный и отменённый проект больше не предлагают. */
const open = all(when('ap_status', 'ne', 'done'), when('ap_status', 'ne', 'cancel'));
const his = (at: Ref): Executor => someone(at, 'manager');

/** Обращение уже в «Заявках», клиент известен: смета, согласие, проект и платежи. Одинаково у заявки по ссылке и у звонка. */
const CARD = 'step:agm_card';
const mine: Executor = { kind: 'ref', ref: 'step.agm_card.@owner', otherwise: byRole('manager') };
const estimate: Step[] = [
  task('agm_make', mine, 'готовит смету: {{step.agm_card.ld_name}}. {{step.agm_card.ld_want}} {{data.agm_note}} {{data.agm_wish}}', workdays(2), [
    field('agm_what', 'Название проекта', 'text', { ...must, hint: 'Так он будет называться в задачах и счетах' }), field('agm_text', 'Что сделаем', 'long', { ...must, hint: 'Этот текст прочитает клиент. Чего здесь нет, то доп. работа' }),
    ...price('agm', 'Сколько стоит'), field('agm_till', 'Когда сдадим', 'date', must), field('agm_file', 'Смета или договор', 'file'),
  ], { late: 'lead' }),
  right('agm', 'agm_make'), howToPay('agm'),
  record('agm_offer', 'update', LEADS, CARD, { ld_status: val('talk'), agl_sum: ref('data.agm_sum'), agl_offer: ref('data.agm_file') }),
  ...terms('agm', {
    who: mine, client: 'step.agm_card.agl_client', files: ['data.agm_file'], redo: 'agm_make',
    text: 'Здравствуйте! Подготовили предложение «{{data.agm_what}}». {{data.agm_text}}\n\n{{data.agm_pay}}, всего {{data.agm_sum}}. Сдадим до {{data.agm_till}}. Посмотрите и напишите, что решили.',
    page: '«{{data.agm_what}}»: {{data.agm_text}}. {{data.agm_pay}}, всего {{data.agm_sum}}. Сдадим до {{data.agm_till}}. Согласны?',
    ask: 'узнаёт ответ по смете: {{data.agm_what}}, {{step.agm_card.ld_name}}. {{data.agm_how}} Ссылка, где клиент ответит сам, лежит в этой заявке', news: 'Клиент ответил по смете «{{data.agm_what}}»: {{data.agm_said}}',
    no: [record('agm_lost', 'update', LEADS, CARD, { ld_status: val('lost'), ld_why: { expr: 'текст({data.agm_why})' } })],
    yes: [
      record('agm_open', 'create', PROJECTS, 'source', {
        ap_name: ref('data.agm_what'), ap_client: ref('step.agm_card.agl_client'), ap_manager: ref('step.agm_make.@by'), ap_budget: ref('data.agm_sum'), ap_until: ref('data.agm_till'), ap_status: val('work'), apx_ask: ref('data.agm_text'), apx_offer: ref('data.agm_file'),
      }),
      ...split('agm', { what: 'data.agm_what', client: 'step.agm_card.agl_client', more: { agp_project: ref('step.agm_open.rowId') } }),
      record('agm_state', 'update', CLIENTS, 'ref:step.agm_card.agl_client', { ag_state: val('works') }), record('agm_won', 'update', LEADS, CARD, { ld_status: val('won') }),
      notify('agm_go', mine, 'Клиент согласен, проект открыт: {{data.agm_what}}. Раздайте первые задачи, платежи уже в «Оплатах»'),
      ...firstPay('agm', { client: 'step.agm_card.agl_client', who: mine, says: { client: 'Здравствуйте! Спасибо, начинаем работу. Первый платёж: {{data.agm_start}}, оплатить нужно до {{data.agm_by}}. Вопросы? Просто ответьте на это сообщение.', who: 'говорит клиенту о первом платеже {{data.agm_start}} до {{data.agm_by}}: {{data.agm_what}}' } }),
    ],
  }),
];
/** Клиент из формы: найден по телефону или заведён, а его карточка записана в заявку. */
const attach = (more: Record<string, Operand | typeof CLEAR> = {}): Step[] => withClient('agm', { ...newOne('agm'), byMail: !more.cl_from }, (row, n) => [
  record(`agm_link${n}`, 'update', LEADS, CARD, { agl_client: ref(row) }), ...(n === 2 ? [record('agm_talks', 'update', CLIENTS, `ref:${row}`, { ag_state: val('talks'), ...more })] : []),
]);
const lost = (why: { value?: unknown; ref?: string; expr?: string }) => ({ ld_status: val('lost'), ld_why: why.ref ? { expr: `текст({${why.ref}})` } : val('Не отвечают') });
/** Поле счёта нужно, только когда готовый платёж не выбрали. */
const NEWPAY = { showWhen: all(when('adb_pay', 'empty')), requiredWhen: all(when('adb_pay', 'empty')) };
const extraWhat = (id: string): FormField[] => [field(`${id}_project`, 'Проект', 'link', { ...must, linkBaseId: PROJECTS, where: open }), field(`${id}_what`, 'Что ещё нужно сделать', 'text', must), field(`${id}_about`, 'Подробности', 'long'), field(`${id}_files`, 'Файлы', 'file')];
/** Сдача сдвинулась вместе с новой работой. */
const shift = (n: 1 | 2): Step => condition(`adx_shift${n}`, 'Сдача сдвигается?',
  branch(`adx_shift${n}_yes`, 'Да', all(when('data.adx_days', 'gt', 0), when('data.adx_project.ap_until', 'filled')), record(`adx_move${n}`, 'update', PROJECTS, 'ref:data.adx_project', { ap_until: { expr: 'плюсдней({data.adx_project.ap_until}; {data.adx_days})' } })), branch(`adx_shift${n}_no`, 'Нет', null));

const projectTask: ProcessDef = def({
  title: '{{data.project}}: {{data.tk_what}}', form: [project, field('tk_who', 'Кому', 'user', must), field('tk_what', 'Что сделать', 'text', must), field('tk_about', 'Подробности', 'long'), field('tk_files', 'Файлы', 'file')],
  steps: [unless('tk_live', 'Проект отменили', all(when('ap_status', 'eq', 'cancel')), [
    task('tk_do', { kind: 'ref', ref: 'data.tk_who' }, 'делает: {{data.tk_what}}', workdays(3), [field('tk_result', 'Что сделано', 'long', must), field('tk_done', 'Файлы с результатом', 'file')], { late: 'lead' }),
    approval('tk_accept', starter, 'принимает результат', workdays(1), 'tk_do'),
    notify('tk_tell', { kind: 'ref', ref: 'data.tk_who' }, 'Работа принята: {{data.tk_what}}'),
  ], { baseId: PROJECTS, target: 'ref:data.project', then: [notify('tk_drop', { kind: 'ref', ref: 'data.tk_who' }, 'Делать больше не нужно, проект отменили: {{data.project}}, {{data.tk_what}}'), end('tk_off', 'Проект отменили', 'ok')] })],
});

const flows = () => ({
  project_lead: process({
    group: null, name: 'Заявка на проект', about: 'Клиент оставляет заявку по ссылке. На звонок даётся рабочий час, на смету два дня. Клиент согласен: проект открыт, а предоплата и платежи по месяцам уже в «Оплатах».', icon: 'inbox', kind: 'sales',
    def: def({
      start: { kind: 'link' }, title: 'Заявка на проект: {{data.agm_name}}', form: [...callMe('agm'), field('agw_want', 'Что нужно сделать', 'long', must), field('agw_brief', 'Файл с описанием', 'file'), ...aboutUs('agw')],
      steps: [
        { ...record('agm_card', 'create', LEADS, 'source', { ld_name: ref('data.agm_name'), ld_phone: ref('data.agm_phone'), ld_email: ref('data.agm_email'), ld_want: ref('data.agw_want'), ld_status: val('new') }), owner: byRole('manager') },
        ...calling('agw', {
          base: LEADS, card: 'step:agm_card', who: { kind: 'ref', ref: 'step.agm_card.@owner', otherwise: byRole('manager') }, action: 'звонит по заявке и узнаёт, что нужно: {{data.agm_name}}, {{data.agm_phone}}. {{data.agw_want}}',
          talk: { label: 'Поговорили, готовлю смету', form: [field('agw_more', 'Что важно учесть', 'long')], set: { ld_status: val('talk'), ld_want: { expr: 'текст({data.agw_want}; " "; {data.agw_more})' } } }, lost: { options: REFUSED, silent: 'quiet', set: (why) => lost(why) },
        }),
        ...attach(aboutUsSet('agw')), ...estimate,
      ],
    }),
  }, bases),
  project_new: process({
    group: null, name: 'Новый проект', about: 'Клиент позвонил или вернулся: впишите, что нужно, а дальше смета, согласие и платежи пойдут сами. Клиента с тем же телефоном второй раз в базе не будет.', icon: 'briefcase', kind: 'sales',
    def: def({
      title: 'Новый проект: {{data.agn_want}}', form: [...whoIs('agm'), field('agn_want', 'Что нужно сделать', 'text', must)],
      steps: [
        record('agm_card', 'create', LEADS, 'source', { ld_name: { expr: 'если(пусто({data.agm_name}); {data.agm_client.cl_name}; {data.agm_name})' }, ld_phone: { expr: 'если(пусто({data.agm_phone}); {data.agm_client.cl_phone}; {data.agm_phone})' }, ld_email: { expr: 'если(пусто({data.agm_email}); {data.agm_client.cl_email}; {data.agm_email})' }, ld_want: ref('data.agn_want'), ld_status: val('talk') }),
        condition('agn_who', 'Клиент уже выбран?', branch('agn_chosen', 'Да', all(when('data.agm_client', 'filled')), record('agn_his', 'update', LEADS, 'step:agm_card', { agl_client: ref('data.agm_client') })), branch('agn_fresh', 'Нет', null, ...attach())),
        ...estimate,
      ],
    }),
  }, bases),
  project_task: process({
    group: 'tasks', name: 'Задача по проекту', about: 'Менеджер поручает работу специалисту и принимает результат или возвращает на доработку. Проект отменили, и задача снимается сама.', icon: 'clipboard-check', kind: 'projects', def: projectTask,
  }, bases),
  project_extra: process({
    group: 'sales', gain: 'Просьбы «ещё чуть-чуть» больше не делают бесплатно и по доброте: у каждой есть цена и согласие клиента.',
    name: 'Работа сверх договорённости', about: 'Клиент попросил то, чего не было в смете. Менеджер решает, платно это или нет, клиент соглашается, и только потом работу начинают. Счёт и новый срок появляются сами, а цену специалист не видит.', icon: 'flag', kind: 'projects',
    def: def({
      title: 'Доп. работа: {{data.adx_what}}, {{data.adx_project}}', form: extraWhat('adx'),
      steps: [
        task('adx_price', his('data.adx_project.ap_manager'), 'решает, как делаем доп. работу: {{data.adx_what}}, {{data.adx_project}}. {{data.adx_wish}}', workdays(1), [
          field('adx_kind', 'Как делаем', 'list', { ...must, options: [choice('paid', 'За отдельную плату', 'green'), choice('free', 'Входит в договорённость', 'blue'), choice('no', 'Не делаем', 'slate')] }),
          field('adx_sum', 'Сколько стоит', 'money', { ...onlyFor('adx_kind', 'paid'), ...PRICE }), field('adx_days', 'На сколько дней сдвинется сдача', 'number', { default: val(0), showWhen: all(when('adx_kind', 'in', ['paid', 'free'])) }),
        ], { late: 'lead' }),
        condition('adx_how', 'Как делаем?',
          branch('adx_off', 'Не делаем', all(when('data.adx_kind', 'eq', 'no')), notify('adx_stop', starter, 'Не делаем: {{data.adx_what}}, {{data.adx_project}}'), end('adx_none', 'Решили не делать', 'ok')),
          branch('adx_gift', 'Входит в договорённость', all(when('data.adx_kind', 'eq', 'free')), shift(1), notify('adx_start', starter, 'Делаем без доплаты: {{data.adx_what}}, {{data.adx_project}}')),
          branch('adx_paid', 'За отдельную плату', null, ...terms('adx', {
            who: his('data.adx_project.ap_manager'), client: 'data.adx_project.ap_client', files: ['data.adx_files'], redo: 'adx_price',
            text: 'Здравствуйте! По проекту «{{data.adx_project}}» нужна дополнительная работа: {{data.adx_what}}. {{data.adx_about}}\n\nСтоимость {{data.adx_sum}}. Без вашего согласия не начинаем. Согласны?', page: 'Дополнительная работа по проекту «{{data.adx_project}}»: {{data.adx_what}}. Стоимость {{data.adx_sum}}. Согласны?',
            ask: 'узнаёт, согласен ли клиент на доп. работу: {{data.adx_what}}, {{data.adx_project}}. {{data.adx_how}} Ссылка, где он ответит сам, лежит в этой заявке', news: 'Клиент ответил про доп. работу «{{data.adx_what}}»: {{data.adx_said}}',
            no: [notify('adx_refused', starter, 'Не делаем, клиент не согласен: {{data.adx_what}}, {{data.adx_project}}')],
            yes: [
              { id: 'adx_add', kind: 'record', op: 'update', baseId: PROJECTS, target: 'ref:data.adx_project', filter: all(), set: [{ fieldId: 'apx_extra', op: 'add', value: ref('data.adx_sum') }] }, shift(2),
              bill('adx_bill', { what: { expr: 'текст({data.adx_project.ap_name}; ": "; {data.adx_what})' }, client: 'data.adx_project.ap_client', sum: 'data.adx_sum', days: 5, more: { agp_project: ref('data.adx_project') } }),
              notify('adx_go', starter, 'Клиент согласен, можно начинать: {{data.adx_what}}, {{data.adx_project}}'),
            ],
          }))),
      ],
    }),
  }, bases),
  project_due: process({
    group: 'tasks', gain: 'Клиент узнаёт о задержке от вас и заранее, а не в день сдачи.',
    name: 'Скоро сдавать проект', about: 'За три дня до срока менеджер отвечает: успеваем, готово или срок сдвигается. О новом сроке сразу узнаёт клиент.', icon: 'clock', kind: 'projects',
    def: onDate('add', {
      base: PROJECTS, field: 'ap_until', shift: { n: 3, unit: 'day', dir: 'before' }, open: [when('ap_status', 'in', ['plan', 'work'])], title: 'Скоро сдавать: {{row.ap_name}}', who: his('row.ap_manager'), ask: 'проверяет, успеваем ли: {{row.ap_name}}, сдать до {{row.ap_until}}', question: ['Что с проектом', 'Что с проектом?'],
      next: {
        id: 'later', label: 'Срок сдвигается', color: 'gold', day: 'Новый срок',
        // Новый срок записан раньше, чем о нём сообщат: проект не останется со старым, пока менеджер звонит.
        steps: [record('add_move', 'update', PROJECTS, 'source', { ap_until: ref('data.add_day') }), tell('add_say', 'row.ap_client', 'Здравствуйте! Проект «{{row.ap_name}}» сдадим позже, чем планировали: {{data.add_day}}. Простите за задержку. Если этот день не подходит, ответьте на это сообщение.', task('add_call', his('row.ap_manager'), 'сообщает клиенту новый срок {{data.add_day}}: {{row.ap_name}}', workdays(1)))],
      },
      gone: [when('ap_status', 'in', ['review', 'done', 'cancel'])],
      ends: [{ id: 'fine', label: 'Успеваем', color: 'blue' }, { id: 'ready', label: 'Готово, показываем клиенту', color: 'green', set: { ap_status: val('review') } }],
    }),
  }, bases),
  project_close: process({
    group: 'tasks', gain: 'Проект не зависнет на «почти готово»: клиент принял или написал, что поправить, а остаток суммы не забыли.',
    name: 'Сдача проекта', about: 'Поставили «На согласовании»: клиент смотрит результат и отвечает. Есть замечания, проект возвращается в работу. Принял, и остаток, на который ещё не было счёта, сам попадает в «Оплаты».', icon: 'badge-check', kind: 'projects',
    def: def({
      start: { kind: 'row', baseId: PROJECTS, on: 'change', filter: all(when('ap_status', 'eq', 'review')) }, title: 'Сдача проекта: {{row.ap_name}}',
      steps: [
        unless('adc_live', 'Показывать уже нечего', all(when('ap_status', 'ne', 'review')), [...reply('adc', {
          who: his('row.ap_manager'), client: 'row.ap_client', files: ['row.ap_files'], text: 'Здравствуйте! Проект «{{row.ap_name}}» готов. Посмотрите, пожалуйста, и напишите, всё ли хорошо или что поправить.', page: 'Проект «{{row.ap_name}}» готов. Принимаете работу?',
          ask: 'показывает результат клиенту и узнаёт ответ: {{row.ap_name}}. {{data.adc_how}} Ссылка, где он ответит сам, лежит в этой заявке', news: 'Клиент посмотрел «{{row.ap_name}}»: {{data.adc_said}}',
          options: [choice('yes', 'Принимаю', 'green'), { ...choice('fix', 'Есть замечания', 'red'), form: [field('adc_wish', 'Что поправить', 'long', must)] }],
        })], { then: [end('adc_gone', 'Проект вернули в работу или отменили', 'ok')] }),
        condition('adc_ok', 'Клиент принял работу?',
          branch('adc_no', 'Нет', all(when('data.adc_said', 'eq', 'fix')), record('adc_back', 'update', PROJECTS, 'source', { ap_status: val('work') }),
            task('adc_fix', his('row.ap_manager'), 'раздаёт правки по проекту: {{row.ap_name}}. {{data.adc_wish}}', workdays(1), [], { late: 'lead' }), end('adc_again', 'Исправляем замечания', 'ok')),
          branch('adc_yes', 'Да', null, record('adc_done', 'update', PROJECTS, 'source', { ap_status: val('done') }))),
        condition('adc_known', 'Клиент указан?', branch('adc_has', 'Да', all(when('row.ap_client', 'filled')), record('adc_last', 'update', CLIENTS, 'ref:row.ap_client', { cl_last: ref('today') })), branch('adc_none', 'Нет', null)),
        { id: 'adc_billed_step', kind: 'total', baseId: PAYMENTS, filter: all(when('agp_project', 'has', { ref: 'step.adc_done.rowId' }), when('pm_status', 'ne', 'cancel')), op: 'sum', of: 'pm_sum', field: field('adc_billed', 'Уже выставлено', 'money') },
        compute('adc_rest', 'Ещё не выставлено', 'money', '{row.apx_total} - {data.adc_billed}'),
        condition('adc_money', 'Остались деньги без счёта?',
          branch('adc_owe', 'Да', all(when('data.adc_rest', 'gt', 0)), bill('adc_bill', { what: { expr: 'текст({row.ap_name}; ": последний платёж")' }, client: 'row.ap_client', sum: 'data.adc_rest', days: 5, more: { agp_project: ref('step.adc_done.rowId') } }), notify('adc_tell', his('row.ap_manager'), 'Проект «{{row.ap_name}}» принят. Последний платёж {{data.adc_rest}} уже в «Оплатах», попросите клиента оплатить')),
          branch('adc_even', 'Нет', null)),
      ],
    }),
  }, bases),
  project_off: process({
    group: null, name: 'Проект отменён', about: 'Поставили «Отменён», и неоплаченные счета закрываются сами: просить деньги за отменённый проект никто не будет. Клиент уже платил? Менеджер решает, сколько вернуть.', icon: 'circle-x', kind: 'payments',
    def: def({
      start: { kind: 'row', baseId: PROJECTS, on: 'change', filter: all(when('ap_status', 'eq', 'cancel')) }, title: 'Проект отменён: {{row.ap_name}}',
      steps: [record('adf_mark', 'update', PROJECTS, 'source', { ap_status: val('cancel') }), ...callOff('adf', { bills: when('agp_project', 'has', { ref: 'step.adf_mark.rowId' }), base: PROJECTS, gave: 'apx_gave', who: his('row.ap_manager'), pays: role('owner'), says: { ask: 'решает, сколько вернуть клиенту: {{row.ap_name}}. Отменено, а у нас его {{data.adf_left}}. {{data.adf_note}}', give: 'возвращает клиенту {{data.adf_sum}}: {{row.ap_name}}', paid: 'Возврат: {{row.ap_name}}' } })],
    }),
  }, bases),
  project_bill: process({
    group: null, name: 'Счёт по проекту', about: 'Выберите платёж, который уже стоит в плане, приложите счёт, и клиент его получит. Второй раз те же деньги не попросят. Платежа в плане нет? Впишите новый.', icon: 'receipt', kind: 'payments',
    def: def({
      title: 'Счёт: {{data.adb_project}}', form: [
        field('adb_project', 'Проект', 'link', { ...must, linkBaseId: PROJECTS, where: all(when('ap_status', 'ne', 'cancel')) }), field('adb_pay', 'Какой платёж', 'link', { linkBaseId: PAYMENTS, where: all(when('agp_project', 'has', { ref: 'data.adb_project' }), when('pm_status', 'in', ['wait', 'late'])), hint: 'Платежи по смете уже в списке. Нужного нет? Оставьте пустым и впишите новый' }),
        field('adb_for', 'За что', 'text', NEWPAY), field('adb_sum', 'Сумма', 'money', NEWPAY), field('adb_until', 'Оплатить до', 'date', { ...NEWPAY, default: { expr: 'плюсдней(сегодня(); 5)' } }), field('adb_file', 'Счёт⟨документ⟩', 'file'),
      ],
      steps: [
        condition('adb_plan', 'Платёж уже в плане?',
          branch('adb_plan_yes', 'Да', all(when('data.adb_pay', 'filled')),
            condition('adb_has', 'Файл приложили?', branch('adb_has_yes', 'Да', all(when('data.adb_file', 'filled')), record('adb_put', 'update', PAYMENTS, 'ref:data.adb_pay', { pm_file: ref('data.adb_file') })), branch('adb_has_no', 'Нет', null)),
            { ...tell('adb_tell', 'data.adb_project.ap_client', 'Здравствуйте! Счёт: {{data.adb_pay.pm_what}}, {{data.adb_pay.pm_sum}}. Оплатить можно до {{data.adb_pay.pm_until}}. Вопросы? Просто ответьте на это сообщение.', task('adb_give', starter, 'отправляет счёт клиенту: {{data.adb_pay.pm_what}}, {{data.adb_pay.pm_sum}}', workdays(1))), files: ['data.adb_file'] } as Step, end('adb_sent', 'Счёт отправили', 'ok')),
          branch('adb_plan_no', 'Нет', null)),
        { id: 'adb_was_step', kind: 'total', baseId: PAYMENTS, filter: all(when('agp_project', 'has', { ref: 'data.adb_project' }), when('pm_status', 'ne', 'cancel')), op: 'sum', of: 'pm_sum', field: field('adb_was', 'Уже выставлено', 'money') },
        { id: 'adb_over_step', kind: 'calc', field: field('adb_over', 'Сверх суммы проекта', 'money'), expr: 'если({data.adb_project.apx_total} > 0; {data.adb_was} + {data.adb_sum} - {data.adb_project.apx_total}; 0)' },
        condition('adb_much', 'Выходит больше, чем стоит проект?', branch('adb_much_yes', 'Да', all(when('data.adb_over', 'gt', 0)), end('adb_stop', 'Со всеми счетами вышло бы больше, чем «Всего по проекту». Выберите платёж из плана, а новую работу оформите через «Работу сверх договорённости»')), branch('adb_much_no', 'Нет', null)),
        bill('adb_bill', { what: { expr: 'текст({data.adb_project.ap_name}; ": "; {data.adb_for})' }, client: 'data.adb_project.ap_client', sum: 'data.adb_sum', until: 'data.adb_until', more: { agp_project: ref('data.adb_project'), pm_file: ref('data.adb_file') } }),
        { ...tell('adb_say', 'data.adb_project.ap_client', 'Здравствуйте! Счёт по проекту «{{data.adb_project}}»: {{data.adb_for}}, {{data.adb_sum}}. Оплатить можно до {{data.adb_until}}. Вопросы? Просто ответьте на это сообщение.', task('adb_send', starter, 'отправляет счёт клиенту: {{data.adb_project}}, {{data.adb_for}}', workdays(1))), files: ['data.adb_file'] } as Step,
      ],
    }),
  }, bases),
  ...tuned(moneyRecipes({ category: 'categories.projects', carry: ['agp_project'] }), bases, 'payment_in', 'payment_remind', 'payment_late', 'payment_some', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start = (...ids: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ids.map((x) => `processes.${x}`) });
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const alive = only(is('ap_status', 'ne', 'done'), is('ap_status', 'ne', 'cancel'));

export const agency: Builtin = {
  id: 'agency', icon: 'briefcase', name: 'Агентство, студия, разработка: проекты',
  about: 'От заявки до сдачи: смета и согласие клиента, платежи по частям, задачи специалистам, доплата за работу сверх договорённости. Видно, какой проект опаздывает и кто сколько ещё должен.',
  group: 'service', words: 'маркетинг реклама смм сайт программа айти it дизайн интерьер архитектор видео продакшен консалтинг студия брендинг разработчики',
  fits: ['Маркетинг и реклама', 'Разработка сайтов и программ', 'Дизайн-студия', 'Архитектор и дизайн интерьера', 'Видео и продакшен', 'Консалтинг'],
  lacks: 'Часы по задачам здесь не считаются, а процент менеджерам сам не начисляется: правило вы включаете в разделе «Мотивация». Клиенту, который платит каждый месяц, подойдёт «Бухгалтерия и обслуживание по договору», а бланк договора и счёта добавит шаблон «Заказы и документы».', later: ['mail', 'telegram', 'site'], was: ['roles.head'],
  parts() {
    const v = views({
      reports: [
        {
          name: 'Проекты по менеджерам', about: 'Сколько проектов ведёт каждый и на какую сумму', roles: ['manager', 'owner'],
          config: report('base', PROJECTS, { view: 'table', period: period('all'), groups: [by('ap_manager'), by('ap_status')], limit: 50, measures: [count('n', 'Проектов'), calc('sum', 'Бюджет', 'sum', 'ap_budget')] }),
        },
        { name: 'Доплаты по проектам', about: 'Сколько вы заработали на работе сверх договорённости и сколько клиент ещё должен по каждому проекту', roles: ['owner'], config: report('base', PROJECTS, { view: 'table', period: period('year'), filter: only(is('ap_status', 'ne', 'cancel')), groups: [by('ap_name')], limit: 50, measures: [calc('extra', 'Доп. работы', 'sum', 'apx_extra'), calc('left', 'Осталось получить', 'sum', 'apx_left')] }) },
        { name: 'Почему не начали проект', about: 'Причины, по которым клиенты отказались за последние 90 дней', roles: ['manager', 'owner'], config: report('base', LEADS, { view: 'shares', period: period('days90'), filter: only(is('ld_status', 'eq', 'lost')), groups: [by('ld_why')], measures: [count('n', 'Заявок', undefined, 'down')] }) },
        ...seen(['owner'], 'paid', 'debts'),
      ],
      sections: [
        {
          name: 'Проекты и клиенты', icon: 'briefcase', roles: ['manager'],
          blocks: [
            tasks, start('project_new', 'project_task', 'project_extra', 'project_bill'), rows('board', 'Проекты по статусам', PROJECTS, 'board', 'ap_status', ['ap_name', 'ap_client', 'ap_until'], alive), rows('leads', 'Ждут сметы или ответа', LEADS, 'table', null, ['ld_name', 'ld_want', 'ld_status', 'agl_sum'], only(is('ld_status', 'in', ['new', 'talk']))),
            rows('owe', 'Кто ещё не заплатил', PAYMENTS, 'table', null, ['pm_client', 'pm_what', 'pm_sum', 'pm_until', 'pm_status'], only(is('pm_status', 'in', ['wait', 'late']))),
          ],
        },
        { name: 'Моя работа по проектам', icon: 'clipboard-check', roles: ['maker'], blocks: [tasks, start('project_extra'), rows('dates', 'Когда сдавать', PROJECTS, 'calendar', 'ap_until', ['ap_name', 'ap_manager'], alive)] },
        {
          name: 'Проекты в цифрах', icon: 'target', roles: ['owner'],
          blocks: [
            show('income', 'third', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] })),
            show('left', 'third', 'Осталось получить по проектам', report('base', PROJECTS, { view: 'number', period: period('all'), filter: only(is('ap_status', 'ne', 'cancel')), measures: [calc('sum', 'Осталось', 'sum', 'apx_left')] })), show('busy', 'third', 'Проектов в работе', report('base', PROJECTS, { view: 'number', period: period('all'), filter: alive, measures: [count('n', 'Проектов')] })),
            rows('late', 'Опаздывают', PROJECTS, 'table', null, ['ap_name', 'ap_client', 'ap_manager', 'ap_until', 'ap_status'], { match: 'all', items: [alive, when('ap_until', 'lt', { ref: 'today' })] }), tasks,
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, projects: { name: 'Оплата проектов', kind: 'income' }, ...categories('contractors', 'refunds') },
      roles: { manager: { ...ROLES.manager, about: 'Ведёт клиентов и проекты, ставит и принимает задачи' }, ...roles('maker', 'owner') },
      bases: {
        ...CORE.bases, clients: clientBase(agClients, 'Для кого работаем и на каком этапе договорённости'), projects: projectBase(projects), leads: leadBase(requests), payments: paymentBase(bases.payments),
      },
      inbox: INBOX, processes: flows(), kinds: { projects: { name: 'Проекты', icon: 'briefcase', color: 'blue', about: 'Задачи по проектам и счета клиентам' }, ...kinds('sales', 'payments') },
      rights: {
        manager: { ...v.rights('manager'), inbox: 'all', bases: { clients: work, projects: work, leads: work, payments: { ...work, readonly: ['pm_booked'] } }, kinds: { projects: run('all'), sales: run('all'), payments: run('all') } },
        maker: { ...v.rights('maker'), bases: { projects: { ...look, hidden: MONEY }, clients: nameOnly }, kinds: { projects: run('own') } },
        owner: {
          ...v.rights('owner', true), caps: ['finance_view', 'finance_operate', 'payroll_prepare', 'finance_settings', 'finance_close', 'payroll_approve', 'reports'],
          bases: { clients: keep, projects: keep, leads: keep, payments: keep, staff: look }, kinds: { projects: lead, sales: lead, payments: lead },
        },
      },
    };
  },
};
