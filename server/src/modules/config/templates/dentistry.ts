// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Стоматология. Запись общая, своё здесь одно: план лечения по этапам. Пациента с готовым планом не теряют: пока он думает, пока платит частями и пока следующий этап не назначен.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, FormField, Step } from '@crm/shared/process';
import { by, calc, count, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { seenBy, visitClient, visitRecipes, type VisitOptions } from '../recipes/visits.ts';
import {
  categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, nameOnly, paymentBase, payments, REPORTS, roles, seen, service, serviceBase, services, visit, visitBase, VISITS, visits, visitTime,
} from './common.ts';
import { BOSS, day, earned, except, income, jobs, missed, month, owe, start, tasks } from './front.ts';
import { base, CORE, keep, lead, look, own, process, role, run, views, work, type Builtin } from './kit.ts';

const PLANS = 'bases.treatment_plans';
const STAGES = 'bases.treatment_stages';
const patients = clients(client.health, client.born, client.parent, client.from, ...visitClient);
const list = services(service.open, service.who, service.share, service.again);
const book = visits(
  visitTime({ by: 'vi_master', roles: ['roles.doctor'], serviceWho: ['sv_who'], hours: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '20:00' }, { days: [6], from: '09:00', to: '15:00' }] }),
  field('tp_visit', 'Этап лечения', 'link', { linkBaseId: STAGES, hint: 'По нему видно, что этап сделан' }), visit.sum, visit.earned, visit.done, visit.files,
);
const worry = [choice('price', 'Цена', 'red'), choice('fear', 'Страх', 'violet'), choice('time', 'Нет времени', 'gold'), choice('family', 'Советуется с близкими', 'blue'), choice('other', 'Сравнивает клиники', 'teal')];
const plans: FieldDef[] = [
  field('tp_name', 'Что лечим', 'text', { ...must, hint: 'Например, имплант и коронка внизу слева' }), field('tp_client', 'Пациент', 'link', { linkBaseId: CLIENTS }), field('tp_doctor', 'Врач', 'user', { owner: true, people: { roles: ['roles.doctor'] } }),
  field('tp_status', 'Статус', 'list', {
    initial: { value: 'draft' },
    options: [choice('draft', 'Составляем', 'slate'), choice('offer', 'Предложен', 'gold'), choice('think', 'Думает', 'orange'), choice('go', 'Лечится', 'blue'), choice('done', 'Завершён', 'green'), choice('stop', 'Прервал лечение', 'red'), choice('no', 'Отказался', 'brown')],
  }),
  field('tp_sum', 'Стоимость', 'rollup', { linkBaseId: STAGES, via: 'ts_plan', op: 'sum', of: 'ts_sum', where: all(when('ts_status', 'in', ['ahead', 'done'])), hint: 'Складывается из этапов' }),
  field('tp_left', 'Этапов впереди', 'rollup', { linkBaseId: STAGES, via: 'ts_plan', op: 'count', where: all(when('ts_status', 'eq', 'ahead')) }),
  field('tp_next', 'Когда проверить', 'date', { hint: 'В этот день система посмотрит, записан ли пациент на следующий этап' }), field('tp_why', 'Что смущает', 'list', { options: worry }),
];
const stages: FieldDef[] = [
  field('ts_name', 'Этап', 'text', must), field('ts_plan', 'План', 'link', { linkBaseId: PLANS }), field('ts_client', 'Пациент', 'link', { linkBaseId: CLIENTS }), field('ts_no', 'По порядку', 'number'), field('ts_zone', 'Зуб или зона', 'text'), field('ts_sum', 'Стоимость', 'money'),
  field('ts_paid', 'Уже заплатили', 'rollup', { linkBaseId: VISITS, via: 'tp_visit', op: 'sum', of: 'vi_sum', where: all(when('vi_status', 'eq', 'came')), hint: 'Складывается из приёмов по этому этапу' }),
  field('ts_status', 'Статус', 'list', { initial: { value: 'ahead' }, options: [choice('ahead', 'Впереди', 'gold'), choice('done', 'Сделан', 'green'), choice('cancel', 'Отменён', 'slate')] }),
];
const money = payments();
const bases: Record<string, FieldDef[]> = { clients: patients, price_list: list, visits: book, payments: money, treatment_plans: plans, treatment_stages: stages };

const doctor = (from: string): Executor => ({ kind: 'ref', ref: from, otherwise: { kind: 'role', roleId: 'roles.doctor', team: 'any' } });
const inDays = (n: number) => ({ expr: `плюсдней(сегодня(); ${n})` });
const chosen = (id: string, ...values: string[]) => all(when(id, 'in', values));
/** Поле видно и обязательно только при этих ответах. */
const asked = (id: string, ...values: string[]) => ({ showWhen: chosen(id, ...values), requiredWhen: chosen(id, ...values) });
/** Отметка в плане, по которому идёт заявка. */
const plan = (id: string, set: Parameters<typeof record>[4]) => record(id, 'update', PLANS, 'step:tk_card', set);

/** Врач после приёма: что сделано, закончен ли этап, когда показаться снова и нужен ли план. */
const afterVisit: Step[] = [
  task('tq_said', doctor('row.vi_master'), 'записывает, что сделано на приёме: {{row.vi_at}}', workdays(1), [
    field('tq_done', 'Что сделано', 'long', { ...must, personal: true, ...seenBy('doctor') }), field('tq_files', 'Снимки и файлы', 'file', { personal: true, ...seenBy('doctor') }),
    field('tq_more', 'Этап плана ещё не закончен', 'bool', { hint: 'Отметьте, если нужен ещё один приём по этому же этапу' }),
    field('tq_next', 'Когда показаться снова', 'date', { default: { expr: 'плюсдней(сегодня(); если(пусто({row.vi_service.sv_again}); 180; {row.vi_service.sv_again}))' }, hint: 'В этот день пациента позовут на осмотр' }),
    field('tq_plan', 'Нужен план лечения', 'bool', { hint: 'Следующей задачей вы впишете этапы' }), field('tq_what', 'Что лечим', 'text', { showWhen: all(when('tq_plan', 'eq', true)), requiredWhen: all(when('tq_plan', 'eq', true)), hint: 'Например, имплант и коронка внизу слева' }),
  ], { late: 'lead' }),
  record('tq_save', 'update', VISITS, 'source', { vi_done: ref('data.tq_done'), vi_files: ref('data.tq_files') }),
  condition('tq_stage', 'Это был этап плана?', branch('tq_yes', 'Да', all(when('row.tp_visit', 'filled')),
    condition('tq_ready', 'Этап закончен?', branch('tq_ok', 'Да', all(when('data.tq_more', 'eq', false)), record('tq_mark', 'update', STAGES, 'ref:row.tp_visit', { ts_status: val('done') })), branch('tq_still', 'Нет', null)),
    record('tq_check', 'update', PLANS, 'ref:row.tp_visit.ts_plan', { tp_next: inDays(2) }),
    condition('tq_all', 'Все этапы сделаны?', branch('tq_over', 'Да', all(when('step.tq_check.tp_left', 'eq', 0)), record('tq_end', 'update', PLANS, 'step:tq_check', { tp_status: val('done'), tp_next: CLEAR })), branch('tq_go', 'Нет', null))),
  branch('tq_no', 'Нет', null)),
  condition('tq_known', 'Пациент указан?', branch('tq_has', 'Да', all(when('row.vi_client', 'filled')),
    record('tq_again', 'update', CLIENTS, 'ref:row.vi_client', { cl_next: ref('data.tq_next'), cl_why: val('Профилактический осмотр') }),
    condition('tq_need', 'Нужен план лечения?',
      branch('tq_make', 'Да', all(when('data.tq_plan', 'eq', true)), { id: 'tq_run', kind: 'subprocess', processId: 'processes.dental_plan', wait: false, inputs: [{ fieldId: 'tk_client', value: ref('row.vi_client') }, { fieldId: 'tk_doctor', value: ref('row.vi_master') }, { fieldId: 'tk_name', value: ref('data.tq_what') }] }),
      branch('tq_none', 'Нет', null))), branch('tq_who', 'Нет', null)),
];

/** Пять этапов в одной форме: следующий появляется, когда назван предыдущий. */
const FIVE = [1, 2, 3, 4, 5];
const NAMES = ['Этап 1', 'Этап 2', 'Этап 3', 'Этап 4', 'Этап 5'];
const PRICES = ['Стоимость этапа 1', 'Стоимость этапа 2', 'Стоимость этапа 3', 'Стоимость этапа 4', 'Стоимость этапа 5'];
const ZONES = ['Зуб или зона 1', 'Зуб или зона 2', 'Зуб или зона 3', 'Зуб или зона 4', 'Зуб или зона 5'];
const stageForm: FormField[] = FIVE.flatMap((n) => {
  const [before, here] = [all(when(`tk_what${n - 1}`, 'filled')), all(when(`tk_what${n}`, 'filled'))];
  return [
    field(`tk_what${n}`, NAMES[n - 1], 'text', n === 1 ? { ...must, hint: 'Например, удаление или лечение каналов' } : { showWhen: before, ...(n === 5 ? { hint: 'Этапов больше? Остальные добавьте в базе «Этапы лечения»' } : {}) }),
    field(`tk_zone${n}`, ZONES[n - 1], 'text', { showWhen: here }), field(`tk_sum${n}`, PRICES[n - 1], 'money', { showWhen: here, requiredWhen: here }),
  ];
});
const addStage = (n: number): Step => record(`tk_add${n}`, 'create', STAGES, 'source', {
  ts_name: ref(`data.tk_what${n}`), ts_plan: ref('step.tk_card.rowId'), ts_client: ref('data.tk_client'), ts_no: val(n), ts_zone: ref(`data.tk_zone${n}`), ts_sum: ref(`data.tk_sum${n}`), ts_status: val('ahead'),
});

const parts = all(when('tk_said', 'eq', 'yes'), when('tk_pay', 'eq', 'parts'));
/** График оплаты: те же три вопроса после согласия и когда суммы не сошлись. */
const schedule = (some: Partial<FormField>, strict: Partial<FormField>): FormField[] => [
  field('tk_first', 'Заплатил сразу', 'money', { ...some, hint: 'Пусто, если ещё ничего' }), field('tk_count', 'На сколько платежей разбить остаток', 'number', { ...strict, default: val(3), hint: 'По одному в месяц, до 24' }), field('tk_from', 'Когда первый из них', 'date', strict),
];
const visiting: VisitOptions = {
  quiet: true, family: true, again: false, lost: true, sum: true, from: true, rule: 'Если не смогу прийти, предупрежу не позже чем за сутки', recall: 'Здравствуйте! Ждём вас в клинике снова. Ответьте на это сообщение, и мы подберём удобное время.',
  askDesk: {
    form: [field('bk_stage', 'Этап лечения', 'link', { linkBaseId: STAGES, showWhen: all(when('bd_client', 'filled')), where: all(when('ts_status', 'eq', 'ahead'), when('ts_client', 'has', { ref: 'data.bd_client' })), hint: 'Если пациент идёт по плану' })], set: { tp_visit: 'bk_stage' },
  },
  close: { came: afterVisit, what: val('Приём врача'), paid: [choice('plan', 'По графику оплаты', 'blue')], priced: ['plan'], price: { expr: 'если(пусто({row.tp_visit.ts_sum}); {row.vi_service.sv_price}; макс({row.tp_visit.ts_sum} - {row.tp_visit.ts_paid}; 0))' },
    priceHint: 'У этапа плана здесь стоит то, что за него ещё не заплатили. Ноль? Значит, этап уже оплачен' },
};
const visitFlows = () => {
  const shared = visitRecipes(visiting);
  return { ...shared, visit_close: { ...shared.visit_close, about: 'Ресепшен отмечает приход и оплату, врач пишет, что сделал и когда показаться снова. Этап плана закрывается сам, а если нужно лечение, тут же начинается новый план.' } };
};
const flows = () => ({
  ...tuned(visitFlows(), bases, 'visit_link', 'visit_desk', 'visit_remind', 'visit_close', 'visit_cancel', 'visit_again', 'visit_share'),
  ...tuned(moneyRecipes({ asks: 'desk' }), bases, 'payment_in', 'payment_late', 'payment_fix', 'payment_parts'),
  dental_plan: process({
    group: 'visits', gain: 'Самая дорогая потеря клиники: план составили, пациент ушёл подумать, и никто не перезвонил. Здесь о нём помнит система.',
    name: 'План лечения', about: 'Врач вписывает этапы и стоимость, ресепшен узнаёт решение. Думает? Напомнят в названный день. Согласен платить частями? Платежи разложатся по месяцам.', icon: 'list-checks', kind: 'visits',
    def: def({
      title: 'План лечения № {{req.no}}',
      form: [
        field('tk_client', 'Пациент', 'link', { ...must, linkBaseId: CLIENTS }), field('tk_name', 'Что лечим', 'text', { ...must, hint: 'Например, имплант и коронка внизу слева' }),
        field('tk_doctor', 'Врач', 'user', { ...must, people: { roles: ['roles.doctor'] }, default: ref('me') }),
      ],
      steps: [
        record('tk_card', 'create', PLANS, 'source', { tp_name: ref('data.tk_name'), tp_client: ref('data.tk_client'), tp_doctor: ref('data.tk_doctor'), tp_status: val('draft') }),
        task('tk_list', doctor('data.tk_doctor'), 'составляет план лечения по этапам', workdays(2), stageForm, { late: 'lead' }), addStage(1),
        ...FIVE.slice(1).map((n) => condition(`tk_more${n}`, 'Есть ещё этап?', branch(`tk_yes${n}`, 'Да', all(when(`data.tk_what${n}`, 'filled')), addStage(n)), branch(`tk_not${n}`, 'Нет', null))),
        plan('tk_offer', { tp_status: val('offer') }),
        task('tk_talk', role('desk'), 'рассказывает о плане лечения на {{step.tk_card.tp_sum}} и узнаёт решение', workdays(1), [
          field('tk_said', 'Что решил пациент', 'list', { ...must, options: [choice('yes', 'Согласен', 'green'), choice('think', 'Думает', 'gold'), choice('no', 'Отказался', 'red')] }),
          field('tk_day', 'Когда связаться снова', 'date', asked('tk_said', 'think')), field('tk_why', 'Что смущает', 'list', { ...asked('tk_said', 'think', 'no'), options: worry }),
          field('tk_pay', 'Как будет платить', 'list', { ...asked('tk_said', 'yes'), options: [choice('visit', 'В день каждого приёма', 'green'), choice('parts', 'Частями по месяцам', 'blue')] }),
          ...schedule({ showWhen: parts }, { showWhen: parts, requiredWhen: parts }),
        ], { late: 'lead' }),
        condition('tk_what', 'Что решил пациент?',
          branch('tk_yes', 'Согласен', all(when('data.tk_said', 'eq', 'yes')),
            condition('tk_split', 'Платит частями?', branch('tk_parts', 'Да', all(when('data.tk_pay', 'eq', 'parts')),
              condition('tk_fits', 'Суммы сходятся?', branch('tk_wrong', 'Нет', any(when('data.tk_first', 'gte', { ref: 'step.tk_card.tp_sum' }), when('data.tk_count', 'lt', 1), when('data.tk_count', 'gt', 24)),
                task('tk_fix', role('desk'), 'исправляет график оплаты: первый взнос должен быть меньше {{step.tk_card.tp_sum}}, а платежей от 1 до 24', workdays(1), schedule({}, must)), back('tk_retry', 'tk_fits')), branch('tk_right', 'Да', null)),
              { id: 'tk_plan', kind: 'subprocess', processId: 'processes.payment_parts', wait: false, inputs: [
                { fieldId: 'pp_client', value: ref('data.tk_client') }, { fieldId: 'pp_what', value: { expr: 'текст("Лечение по плану № "; {req.no})' } }, { fieldId: 'pp_total', value: ref('step.tk_card.tp_sum') },
                { fieldId: 'pp_first', value: ref('data.tk_first') }, { fieldId: 'pp_count', value: ref('data.tk_count') }, { fieldId: 'pp_day', value: ref('data.tk_from') },
              ] }), branch('tk_whole', 'Нет', null)),
            plan('tk_go', { tp_status: val('go'), tp_next: inDays(3), tp_why: CLEAR })),
          branch('tk_think', 'Думает', all(when('data.tk_said', 'eq', 'think')),
            plan('tk_later', { tp_status: val('think'), tp_why: ref('data.tk_why') }), { id: 'tk_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.tk_day', filter: all() }, back('tk_again', 'tk_talk')),
          branch('tk_no', 'Отказался', null,
            plan('tk_lost', { tp_status: val('no'), tp_why: ref('data.tk_why') }), { ...record('tk_drop', 'update', STAGES, 'filter', { ts_status: val('cancel') }), filter: all(when('ts_plan', 'has', { ref: 'step.tk_card.rowId' }), when('ts_status', 'eq', 'ahead')) },
            end('tk_end', 'Пациент отказался'))),
      ],
    }),
  }, bases),
  dental_next: process({
    group: 'visits', gain: 'Перестало болеть, и пациент пропал? Система заметит, что следующий этап не назначен, и напомнит записать.',
    name: 'Лечение остановилось', about: 'Пациент согласился на план, а на следующий этап не записан: ресепшен получает задачу. Так до последнего этапа. Записан? Никого не тревожат.', icon: 'clock', kind: 'visits',
    def: def({
      start: { kind: 'date', baseId: PLANS, field: 'tp_next', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('tp_status', 'eq', 'go')) }, title: 'Следующий этап лечения',
      steps: [
        condition('tx_over', 'Все этапы сделаны?', branch('tx_done', 'Да', all(when('row.tp_left', 'eq', 0)), record('tx_close', 'update', PLANS, 'source', { tp_status: val('done') }), end('tx_end', 'План завершён', 'ok')), branch('tx_left', 'Нет', null)),
        condition('tx_booked', 'Пациент уже записан?', branch('tx_sure', 'Да', all(when('row.tp_client.cl_booked', 'gt', 0)), record('tx_week', 'update', PLANS, 'source', { tp_next: inDays(7) }), end('tx_fine', 'Пациент уже записан', 'ok')), branch('tx_not', 'Нет', null)),
        task('tx_call', role('desk'), 'записывает пациента на следующий этап лечения', workdays(1), [
          field('tx_said', 'Чем закончилось', 'list', { ...must, options: [choice('yes', 'Записали', 'green'), choice('later', 'Просит позже', 'gold'), choice('stop', 'Прервал лечение', 'red')], hint: 'Записывайте кнопкой «Записать клиента» и выберите там этап' }),
          field('tx_day', 'Когда напомнить', 'date', asked('tx_said', 'later')), field('tx_why', 'Почему', 'list', { ...asked('tx_said', 'stop'), options: worry }),
        ], { late: 'lead' }),
        condition('tx_what', 'Чем закончилось?',
          branch('tx_yes', 'Записали', all(when('data.tx_said', 'eq', 'yes')), record('tx_later', 'update', PLANS, 'source', { tp_next: inDays(7) })),
          branch('tx_wait', 'Просит позже', all(when('data.tx_said', 'eq', 'later')), record('tx_move', 'update', PLANS, 'source', { tp_next: { expr: 'если({data.tx_day} > сегодня(); {data.tx_day}; плюсдней(сегодня(); 1))' } })),
          branch('tx_stop', 'Прервал лечение', null, record('tx_lost', 'update', PLANS, 'source', { tp_status: val('stop'), tp_why: ref('data.tx_why'), tp_next: CLEAR }), notify('tx_tell', doctor('row.tp_doctor'), 'Пациент прервал лечение по вашему плану. Подробности в базе «Планы лечения»'))),
      ],
    }),
  }, bases),
});

const board = (title: string): Block => ({ id: 'plans', kind: 'base', width: 'full', title, baseId: PLANS, view: 'board', field: 'tp_status', columns: ['tp_name', 'tp_client', 'tp_sum', 'tp_left', 'tp_next'], filter: only(is('tp_status', 'in', ['draft', 'offer', 'think', 'go'])) });
export const dentistry: Builtin = {
  id: 'dentistry', icon: 'stethoscope', name: 'Стоматология',
  about: 'Пациенты записываются сами, врач составляет план по этапам, оплату можно разделить по месяцам. Система звонит тем, кто думает, следит, чтобы лечение не остановилось, и зовёт на осмотр через полгода.',
  group: 'health', words: 'зубной зубы дантист стоматолог ортодонт хирург брекеты протезы коронка кариес прикус',
  fits: ['Стоматологический кабинет', 'Имплантация и протезирование', 'Ортодонтия и брекеты', 'Детская стоматология'],
  lacks: 'Не заменяет обязательную медицинскую карту, согласия и отчёты, которые требует ваша страна. Зубной карты с рисунком нет: зуб пишут словами. Кассы и расчётов со страховыми тоже нет.', later: ['telegram', 'mail', 'site'],
  visits: { who: 'doctor', whose: 'К врачу', options: visiting, bases },
  examples: {
    price_list: [
      { sv_name: 'Первая консультация', sv_minutes: 30, sv_open: true, sv_about: 'Осмотр и план: что делать и в каком порядке' }, { sv_name: 'Острая боль', sv_minutes: 45, sv_open: true }, { sv_name: 'Профилактический осмотр', sv_minutes: 30, sv_open: true, sv_again: 180 },
      { sv_name: 'Гигиена', sv_minutes: 60, sv_open: true, sv_again: 180 }, { sv_name: 'Осмотр ребёнка', sv_minutes: 30, sv_open: true, sv_again: 90 }, { sv_name: 'Лечение кариеса', sv_minutes: 60 }, { sv_name: 'Лечение каналов', sv_minutes: 90 },
      { sv_name: 'Удаление', sv_minutes: 45 }, { sv_name: 'Имплант', sv_minutes: 90 }, { sv_name: 'Коронка', sv_minutes: 60 }, { sv_name: 'Брекеты: установка', sv_minutes: 120 }, { sv_name: 'Брекеты: коррекция', sv_minutes: 30, sv_again: 30 },
    ],
  },
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'masters', 'paid', 'debts', 'visits', 'services', 'from'),
        {
          name: 'Планы лечения по статусам', about: 'Сколько планов предложили за 90 дней, на какую сумму, сколько пациентов лечится и сколько отказалось', roles: ['owner'],
          config: report('base', PLANS, { view: 'table', period: period('days90'), groups: [by('tp_status')], measures: [count('n', 'Планов'), calc('sum', 'На сумму', 'sum', 'tp_sum')] }),
        },
        {
          name: 'Почему откладывают лечение', about: 'Что смущает тех, кто думает, отказался или прервал лечение', roles: ['owner'],
          config: report('base', PLANS, { view: 'shares', period: period('days90'), groups: [by('tp_why')], filter: only(is('tp_why', 'filled')), measures: [count('n', 'Пациентов')] }),
        },
      ],
      sections: [
        { name: 'Приём пациентов', icon: 'calendar', roles: ['desk', 'owner'], blocks: [tasks, start('Начать', 'visit_desk', 'payment_parts'), day('Кто сегодня придёт', 'tp_visit'), board('Планы лечения'), owe] },
        { name: 'Мои пациенты', icon: 'stethoscope', roles: ['doctor'], blocks: [day('Кто ко мне придёт', 'tp_visit'), start('Начать', 'dental_plan', 'visit_desk'), tasks, board('Планы лечения'), month('mine', 'Принято за месяц'), earned] },
        {
          name: 'Дела стоматологии', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            text('begin', '# С чего начать\n- **Врачи.** Добавьте их на странице «Сотрудники» с ролью «Врач»: пока их нет, записаться не к кому. Принимаете сами? Дайте эту роль и себе.\n- **Услуги.** Впишите цены и укажите, какой врач что делает: пациенту предложат только этих врачей.\n- **Процент врачу.** Впишите его у услуги в поле «Исполнителю, %»: он начислится сам, когда отмечено, что клиент пришёл. Пусто: ничего не начисляется.\n- **Часы.** Записаться можно по будням с 9:00 до 20:00 и в субботу до 15:00. Поменять: база «Записи», поле «Время».\n- **Ссылка для пациентов.** Откройте процесс «Запись по ссылке», шаг «Старт», и поставьте ссылку на сайт и на карты.\n\nВсё готово? Администратор может убрать этот блок.', 'half'), tasks,
            income, month('came', 'Приёмов за месяц', { measures: [count('n', 'Приёмов')] }), missed,
            show('plans', 'half', 'Планы лечения', report('base', PLANS, { view: 'table', period: period('days90'), groups: [by('tp_status')], measures: [count('n', 'Планов'), calc('sum', 'На сумму', 'sum', 'tp_sum')] })), show('masters', 'half', 'Кто сколько принял', REPORTS.masters.config),
            show('debts', 'half', 'Кто должен', REPORTS.debts.config), jobs(),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, kinds: kinds('visits', 'payments'), roles: roles('desk', 'doctor', 'owner'), inbox: INBOX, processes: flows(),
      bases: {
        ...CORE.bases, clients: clientBase(patients, 'Ваши пациенты: как связаться, на что аллергия, когда были и когда позвать на осмотр'), price_list: serviceBase(list, 'Что делаете, сколько это длится и стоит и кто из врачей это умеет'),
        visits: visitBase(book, 'Кто, когда, на что и к какому врачу записан'), payments: paymentBase(money),
        treatment_plans: { ...base('Планы лечения', 'list-checks', 'Что решили лечить, сколько это стоит и на чём остановились', plans), views: { doska: { name: 'Доска', type: 'board', config: { sort: [], columns: [], boardField: 'tp_status' } } } },
        treatment_stages: base('Этапы лечения', 'list-checks', 'Что сделать по каждому плану: зуб, стоимость и сделано ли', stages),
      },
      rights: {
        // Что написал врач, аллергии и снимки ресепшен не видит: это личные данные, а права на них у него нет.
        desk: {
          ...v.rights('desk'), inbox: 'all',
          bases: { clients: work, price_list: { ...look, hidden: ['sv_share'] }, visits: { ...work, hidden: ['vi_earned'], readonly: ['vi_closed'] }, payments: { ...work, readonly: ['pm_booked'] }, treatment_plans: work, treatment_stages: { ...work, readonly: ['ts_sum'] } }, kinds: { visits: run('own'), payments: run('all') },
        },
        doctor: {
          ...v.rights('doctor'), caps: ['personal'],
          bases: {
            clients: { ...nameOnly, edit: 'all', readonly: except(patients, 'cl_health', 'cl_born', 'cl_phone', 'cl_email') }, price_list: look, visits: { ...own, create: false, readonly: except(book, 'vi_status', 'vi_done', 'vi_files', 'vi_note') },
            treatment_plans: work, treatment_stages: work,
          }, kinds: { visits: run('own') },
        },
        // Управляющему хватает планов и денег. Он же врач? Дайте ему обе роли.
        owner: {
          ...v.rights('owner'), inbox: 'all', caps: BOSS,
          bases: { clients: { ...keep, hidden: ['cl_health'] }, price_list: keep, visits: { ...keep, hidden: ['vi_done', 'vi_files'] }, payments: keep, treatment_plans: keep, treatment_stages: keep, staff: work }, kinds: { visits: lead, payments: lead },
        },
      },
    };
  },
};
